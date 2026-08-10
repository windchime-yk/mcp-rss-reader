/**
 * URL 正規化・ハッシュ・テキスト整形のユーティリティ。
 */

import { Parser } from "htmlparser2";

// ---------------------------------------------------------------- URL正規化

/**
 * 除去するクエリパラメータ。
 * denylist方式。「消しすぎ」は別記事を同一視して記事が消える方向の事故になるため、
 * 明確にトラッキング用途のものだけを並べる。
 * ref / ref_src などは意味を持つサイトがあるため入れない。
 */
const TRACKING_PARAMS = new Set([
  "fbclid",
  "gclid",
  "yclid",
  "igshid",
  "mc_cid",
  "mc_eid",
  "_hsenc",
  "_hsmi",
]);

export function normalizeUrl(raw: string): string {
  const trimmed = raw.trim();
  let u: URL;
  try {
    u = new URL(trimmed);
  } catch {
    return trimmed; // 相対URL等はそのまま
  }
  u.hash = "";
  if (u.protocol === "http:") u.protocol = "https:";
  u.hostname = u.hostname.toLowerCase();
  // ループ内で delete するため、生のイテレータではなくスナップショットを回す。
  // 直接回すと削除のたびに位置がずれ、消し漏らしが出る
  // oxlint-disable-next-line unicorn/no-useless-spread
  for (const k of [...u.searchParams.keys()]) {
    if (k.startsWith("utm_") || TRACKING_PARAMS.has(k)) u.searchParams.delete(k);
  }
  u.searchParams.sort();
  let s = u.toString();
  if (s.endsWith("?")) s = s.slice(0, -1);
  return s;
}

// ---------------------------------------------------------------- ハッシュ

/**
 * FNV-1a 64bit を16進16文字で返す。
 * crypto.subtle.digest を使わないのは async になるため。
 * dedup_key に暗号強度は不要で、個人規模では衝突は事実上起きない。
 */
export function fnv1a64(s: string): string {
  let h = 0xcbf29ce484222325n;
  const prime = 0x100000001b3n;
  const mask = 0xffffffffffffffffn;
  for (let i = 0; i < s.length; i++) {
    h ^= BigInt(s.charCodeAt(i));
    h = (h * prime) & mask;
  }
  return h.toString(16).padStart(16, "0");
}

// ---------------------------------------------------------------- テキスト

/** 中身をテキストとして扱わない要素。 */
const NON_TEXT_TAGS = new Set(["script", "style"]);

/**
 * HTML本文からタグを剥がして body_text を作る。
 *
 * 正規表現ではなく htmlparser2 に通している。手書きだと2点破綻するため:
 *  - 実体参照の対応表が有限になる。&hellip; や &copy; が生のまま残り、
 *    検索（body_text が対象）に引っかからない
 *  - /<[^>]+>/ は属性値の中の '>' で切れる。title="x>y" のような要素で
 *    属性の断片が本文に混入する
 *
 * タグの境界には空白を入れる。入れないと段落をまたいで単語が繋がる。
 */
export function stripTags(html: string): string {
  let out = "";
  let skipDepth = 0;

  const parser = new Parser(
    {
      onopentag(name) {
        if (NON_TEXT_TAGS.has(name)) skipDepth++;
        out += " ";
      },
      ontext(t) {
        if (skipDepth === 0) out += t;
      },
      onclosetag(name) {
        if (NON_TEXT_TAGS.has(name) && skipDepth > 0) skipDepth--;
        out += " ";
      },
    },
    { decodeEntities: true },
  );
  parser.write(html);
  parser.end();

  return out.replace(/\s+/g, " ").trim();
}

/** 名前空間プレフィックスを落として小文字化する（content:encoded -> encoded）。 */
export function localName(name: string): string {
  const i = name.indexOf(":");
  return (i === -1 ? name : name.slice(i + 1)).toLowerCase();
}
