/**
 * RSS/Atom パーサ（htmlparser2 / xmlMode）
 *
 *   npm i htmlparser2
 *
 * 設計方針:
 *  - ツリーを作らない。SAX スタイルのイベント処理
 *  - 既知の記事が N 件連続したら例外を投げて中断する
 *  - CDATA と実体参照の解釈は htmlparser2 に任せる
 *
 * htmlparser2 に決めた理由:
 *  手書き版より全サイズで速く（825KB で 1.49ms 対 2.43ms）、
 *  打ち切りも効き、CDATA の扱いを自前で持たなくて済むため。
 */

import { Parser } from "htmlparser2";
import { DedupKey } from "../domain/value-object/dedup-key.ts";
import { fnv1a64, localName, normalizeUrl } from "./feed-utils.ts";

export interface FeedItem {
  /** 記事の同一性。決め方は DedupKey が持つ */
  dedupKey: DedupKey;
  guid: string | null;
  url: string;
  title: string;
  bodyHtml: string | null;
  publishedAt: string | null;
}

export interface ParseResult {
  items: FeedItem[];
  /** 既知記事に当たって中断したか */
  stoppedEarly: boolean;
  /** 走査した item/entry の数 */
  scanned: number;
  /** URL が取れず捨てた要素の数 */
  skipped: number;
  /** entry を見つけた場合 true */
  isAtom: boolean;
}

export interface ParseOptions {
  /** 既知キーが何件連続したら止めるか。1件で止めないのはバックフィル対策。 */
  stopAfterKnown?: number;
  /** 1回のパースで取り込む上限（初回インポートの分割用） */
  maxItems?: number;
  /** 暴走防止の走査上限 */
  maxScan?: number;
}

/** 中断用のセンチネル。write() の外で捕まえる。 */
const ABORT = Symbol("abort-parse");

/** フィードのルート要素（ローカル名）。rdf は RSS 1.0 の rdf:RDF */
const FEED_ROOTS = new Set(["rss", "feed", "rdf"]);

/** 本文候補の優先度。大きいほど優先。 */
const BODY_PRIORITY: Record<string, number> = {
  encoded: 3, // content:encoded (RSS)
  content: 2, // content (Atom)
  description: 1, // description (RSS)
  summary: 0, // summary (Atom / RSS)
};

/** 日付候補の優先度。 */
const DATE_PRIORITY: Record<string, number> = {
  pubdate: 3, // pubDate (RSS)
  published: 3, // published (Atom)
  updated: 1, // updated (Atom)
  date: 1, // dc:date
};

interface Draft {
  title: string | null;
  guid: string | null;
  link: string | null;
  /** Atom の rel="alternate" で取れたリンク。RSS の <link> より優先しない */
  altLink: string | null;
  body: string | null;
  bodyRank: number;
  date: string | null;
  dateRank: number;
}

function emptyDraft(): Draft {
  return {
    title: null,
    guid: null,
    link: null,
    altLink: null,
    body: null,
    bodyRank: -1,
    date: null,
    dateRank: -1,
  };
}

/**
 * フィードを解析する。ルート要素がフィードのものでなければ例外を投げる。
 * HTML や空の応答を「記事0件の成功」にすると、配信が止まっても気付けない。
 */
export function parseFeed(
  xml: string,
  knownKeys: Set<string>,
  opts: ParseOptions = {},
): ParseResult {
  const stopAfterKnown = opts.stopAfterKnown ?? 3;
  const maxItems = opts.maxItems ?? Infinity;
  const maxScan = opts.maxScan ?? 1000;

  const items: FeedItem[] = [];
  let consecutiveKnown = 0;
  let scanned = 0;
  let skipped = 0;
  let stoppedEarly = false;
  let isAtom = false;

  // --- 状態
  let rootFound = false;
  let inItem = false;
  let itemTagLocal = ""; // "item" | "entry"
  let stack: string[] = []; // item 内のタグスタック（ローカル名）
  let buf = ""; // 直下フィールドのテキスト蓄積
  let draft = emptyDraft();

  // xhtml 本文の生ソース切り出し用
  let xhtmlStart = -1;
  let xhtmlActive = false;

  let parser: Parser;

  /** 直下フィールドを draft に反映する。 */
  function commitField(local: string, sourceEnd: number) {
    const text = buf.trim();

    if (local === "title") {
      if (draft.title === null && text) draft.title = text;
      return;
    }
    if (local === "guid" || local === "id") {
      if (draft.guid === null && text) draft.guid = text;
      return;
    }
    if (local === "link") {
      // href を持たない <link> は RSS 形式。テキストが URL
      if (draft.link === null && text) draft.link = text;
      return;
    }
    const bodyRank = BODY_PRIORITY[local];
    if (bodyRank !== undefined) {
      let value: string | null = null;
      if (xhtmlActive && xhtmlStart >= 0 && sourceEnd > xhtmlStart) {
        // type="xhtml" は生のマークアップ。元ソースから切り出す
        value = xml.slice(xhtmlStart, sourceEnd).trim();
        const inner = stripXhtmlWrapper(value);
        value = inner;
      } else if (text) {
        value = text;
      }
      if (value && bodyRank > draft.bodyRank) {
        draft.body = value;
        draft.bodyRank = bodyRank;
      }
      return;
    }
    const dateRank = DATE_PRIORITY[local];
    if (dateRank !== undefined && text && dateRank > draft.dateRank) {
      draft.date = text;
      draft.dateRank = dateRank;
    }
  }

  /** item を1件確定する。中断すべきときは ABORT を投げる。 */
  function finalizeItem() {
    scanned++;

    const rawUrl = draft.link ?? draft.altLink ?? draft.guid;
    if (!rawUrl) {
      skipped++;
      return;
    }
    const url = rawUrl.trim();
    // 「guid があればそれ、無ければ正規化 link のハッシュ」は記事の同一性の
    // 規則なのでドメインが持つ。ここは URL の正規化とハッシュ化までを担う
    const dedupKey = DedupKey.derive(draft.guid, fnv1a64(normalizeUrl(url)));

    if (knownKeys.has(dedupKey.value)) {
      consecutiveKnown++;
      if (consecutiveKnown >= stopAfterKnown) {
        stoppedEarly = true;
        throw ABORT;
      }
      return;
    }
    consecutiveKnown = 0;

    items.push({
      dedupKey,
      guid: draft.guid,
      url,
      title: draft.title ?? "(no title)",
      bodyHtml: draft.body,
      publishedAt: draft.date,
    });
  }

  parser = new Parser(
    {
      onopentag(name, attribs) {
        const local = localName(name);

        if (!rootFound) {
          // 最初の要素で決まる。フィードでなければ残りは読まない
          if (!FEED_ROOTS.has(local)) throw ABORT;
          rootFound = true;
          return;
        }

        if (!inItem) {
          if (local === "item" || local === "entry") {
            inItem = true;
            itemTagLocal = local;
            if (local === "entry") isAtom = true;
            stack = [];
            draft = emptyDraft();
            buf = "";
          }
          return;
        }

        stack.push(local);

        if (stack.length === 1) {
          buf = "";
          xhtmlActive = false;
          xhtmlStart = -1;

          // Atom の <link rel="alternate" href="..."/>
          if (local === "link" && attribs.href) {
            const rel = attribs.rel;
            if (rel === "alternate") {
              draft.altLink = attribs.href;
            } else if (rel === undefined && draft.altLink === null) {
              draft.altLink = attribs.href;
            }
          }

          // Atom の type="xhtml" は生マークアップ。元ソースから切り出す
          if (BODY_PRIORITY[local] !== undefined && attribs.type === "xhtml") {
            xhtmlActive = true;
            // endIndex は開始タグ末尾の '>' を指す
            xhtmlStart = parser.endIndex + 1;
          }
        }
      },

      ontext(t) {
        // 直下フィールドとその子孫のテキストを集める。
        // xhtml のときは切り出しを使うが、失敗時のフォールバックになる。
        if (inItem && stack.length >= 1) buf += t;
      },

      onclosetag(name) {
        if (!inItem) return;

        if (stack.length === 0) {
          // item / entry 自身の終了
          if (localName(name) === itemTagLocal) {
            inItem = false;
            finalizeItem();
            // 捨てた記事や取り込み済みの記事でも効くよう、確定処理の外で判定する
            if (items.length >= maxItems || scanned >= maxScan) throw ABORT;
          }
          return;
        }

        // 直下フィールド（item/entry の1つ下）を閉じたときだけ確定する
        const field = stack.length === 1 ? stack[0] : undefined;
        if (field !== undefined) {
          // startIndex は終了タグ '<' の位置
          commitField(field, parser.startIndex);
          buf = "";
          xhtmlActive = false;
          xhtmlStart = -1;
        }
        stack.pop();
      },
    },
    { xmlMode: true, decodeEntities: true, recognizeSelfClosing: true },
  );

  try {
    parser.write(xml);
    parser.end();
  } catch (e) {
    if (e !== ABORT) throw e;
    // 中断。parser.end() は呼ばない
  }

  if (!rootFound) {
    throw new Error("フィードではない応答（rss / feed / rdf:RDF が見つからない）");
  }

  return { items, stoppedEarly, scanned, skipped, isAtom };
}

/**
 * Atom の type="xhtml" は本文が <div xmlns="..."> で包まれる決まりなので剥がす。
 * 包まれていない場合はそのまま返す。
 */
function stripXhtmlWrapper(s: string): string {
  const t = s.trim();
  if (!t.startsWith("<div")) return t;
  const open = t.indexOf(">");
  const close = t.lastIndexOf("</div>");
  if (open === -1 || close === -1 || close <= open) return t;
  return t.slice(open + 1, close).trim();
}
