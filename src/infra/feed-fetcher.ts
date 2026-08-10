/**
 * HTTP 取得とパースの実装。
 *
 * HTTP・文字コード判定・パーサをここに閉じ込め、
 * 上の層には domain/ports.ts の FetchedFeed だけを見せる。
 */

import type { Feed } from "../domain/feed.ts";
import type { FeedFetcher, FetchedFeed, NewArticle } from "../domain/ports.ts";
import { Instant } from "../domain/value-object/instant.ts";
import { decodeFeedBytes } from "../lib/decode-feed.ts";
import { parseFeed } from "../lib/feed-parser.ts";
import { stripTags } from "../lib/feed-utils.ts";

const USER_AGENT = "mcp-rss-reader/0.1";

/**
 * 1ティックで取り込む新規記事の上限。
 *
 * 無料プランの CPU time は1起動 10ms。記事1件あたり stripTags に
 * 約0.05ms かかるため、上限を設けないと大きなフィードの初回取得で
 * 予算を使い切り、ティックごと落ちて永久に再試行になる。50件で約2.5ms。
 *
 * 上限を超えた古い記事は取り込まれない（次ティックには持ち越さない）。
 * 既知記事3件連続での打ち切りが先に効くため、続きには到達できないので、
 * 「初回は新しい方から50件、以降は新着を追う」という挙動になる。
 * 未読を追うリーダーとしてはこれで足りる。全件アーカイブが要るなら
 * 取り込み済み位置を feeds に持たせる必要がある。
 */
const MAX_NEW_ITEMS_PER_TICK = 50;

/** 計測値は小数2桁で十分。ログが読みにくくなるのを避ける */
const ms = (from: number, to: number) => Number((to - from).toFixed(2));

export function createFeedFetcher(): FeedFetcher {
  return {
    async fetch(feed: Feed, knownKeys: Set<string>): Promise<FetchedFeed> {
      let res: Response;
      try {
        const headers: Record<string, string> = {
          "user-agent": USER_AGENT,
          accept: "application/rss+xml, application/atom+xml, application/xml, text/xml, */*",
        };
        // 変更が無ければ本文を受け取らずに済む。デコードとパースも省ける
        if (feed.etag) headers["if-none-match"] = feed.etag;
        if (feed.lastModified) headers["if-modified-since"] = feed.lastModified;

        res = await fetch(feed.url, { headers, redirect: "follow" });
      } catch (e) {
        return { kind: "networkError", message: e instanceof Error ? e.message : String(e) };
      }

      if (res.status === 304) return { kind: "notModified" };
      if (!res.ok) return { kind: "httpError", status: res.status };

      try {
        // 本文の受信待ちは CPU time に含まれない。デコードと混ぜると
        // 「CPU が予算内か」を数字で判断できなくなるので、ここで区切る
        const t0 = performance.now();
        const buffer = await res.arrayBuffer();
        const t1 = performance.now();

        const decoded = decodeFeedBytes(buffer, res.headers.get("content-type"));
        const t2 = performance.now();

        const parsed = parseFeed(decoded.text, knownKeys, {
          maxItems: MAX_NEW_ITEMS_PER_TICK,
        });
        const t3 = performance.now();

        // stripTags はここで走る。件数ぶん効くので計測から外さない
        const articles: NewArticle[] = parsed.items.map((it) => ({
          feedId: feed.id,
          dedupKey: it.dedupKey,
          url: it.url,
          title: it.title,
          bodyHtml: it.bodyHtml,
          bodyText: it.bodyHtml === null ? null : stripTags(it.bodyHtml),
          // 配信側の生文字列（RFC 822 など）をここで ISO に寄せる。
          // 生のまま保存すると SQL で並び替えられない
          publishedAt: Instant.parseNullable(it.publishedAt),
        }));
        const t4 = performance.now();

        return {
          kind: "updated",
          etag: res.headers.get("etag"),
          lastModified: res.headers.get("last-modified"),
          articles,
          diagnostics: {
            bytes: decoded.text.length,
            encoding: decoded.encoding,
            encodingFellBack: decoded.fellBack,
            scanned: parsed.scanned,
            skipped: parsed.skipped,
            stoppedEarly: parsed.stoppedEarly,
            isAtom: parsed.isAtom,
            fetchMs: ms(t0, t1),
            decodeMs: ms(t1, t2),
            parseMs: ms(t2, t3),
            stripMs: ms(t3, t4),
            cpuMs: ms(t1, t4),
          },
        };
      } catch (e) {
        return { kind: "parseError", message: e instanceof Error ? e.message : String(e) };
      }
    },
  };
}
