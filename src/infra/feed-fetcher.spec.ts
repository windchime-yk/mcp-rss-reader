/**
 * フィードの HTTP 取得のテスト
 *
 * 文字コードの判定とパースの細部はそれぞれのテストが持つ。
 * ここでは、それらをつなぐ部分と、結果の翻訳を確かめる。
 * content-type の渡し忘れのような間違いは例外にならず、文字化けや
 * 取り込みすぎとして現れるので、つないだ状態で見ないと気付けない。
 */

import { afterEach, describe, expect, it, vi } from "vitest";
import type { Feed } from "../domain/feed.ts";
import type { FetchedFeed } from "../domain/ports.ts";
import { FeedId } from "../domain/value-object/feed-id.ts";
import { Instant } from "../domain/value-object/instant.ts";
import { createFeedFetcher } from "./feed-fetcher.ts";

const NOW = new Date("2026-08-08T12:00:00.000Z");
const FEED_URL = "https://example.com/feed.xml";
const FEED_ID = FeedId.from("01KZJJ4F00FEED000000000001");

function feed(over: Partial<Feed> = {}): Feed {
  return {
    id: FEED_ID,
    url: FEED_URL,
    title: "ブログ",
    etag: null,
    lastModified: null,
    enabled: true,
    consecutiveFailures: 0,
    lastSuccessAt: null,
    lastError: null,
    disabledAt: null,
    nextFetchAt: Instant.from(NOW),
    ...over,
  };
}

/**
 * fetch を差し替え、送られたリクエストを記録する。
 * 本物の Request を組み立てるので、不正な指定は実際と同じく例外になる。
 */
function stubFetch(respond: () => Response | Promise<Response>): Request[] {
  const requests: Request[] = [];
  vi.stubGlobal("fetch", async (url: string, init?: RequestInit) => {
    requests.push(new Request(url, init));
    return respond();
  });
  return requests;
}

const rss = (items: string) =>
  `<rss version="2.0"><channel><title>ブログ</title>${items}</channel></rss>`;

/** 連番の item を並べる。guid は g0, g1, ... */
const entries = (n: number) =>
  Array.from(
    { length: n },
    (_, i) =>
      `<item><title>記事${i}</title><link>https://example.com/${i}</link><guid>g${i}</guid></item>`,
  ).join("");

function updated(r: FetchedFeed): Extract<FetchedFeed, { kind: "updated" }> {
  if (r.kind !== "updated") throw new Error(`updated にならなかった: ${JSON.stringify(r)}`);
  return r;
}

async function fetchItems(items: string, knownKeys = new Set<string>()) {
  stubFetch(() => new Response(rss(items)));
  return updated(await createFeedFetcher().fetch(feed(), knownKeys));
}

afterEach(() => {
  vi.unstubAllGlobals();
});

describe("リクエスト", () => {
  const BASE_HEADERS = {
    "user-agent": "mcp-rss-reader/0.1",
    accept: "application/rss+xml, application/atom+xml, application/xml, text/xml, */*",
  };

  async function sent(over: Partial<Feed>) {
    const requests = stubFetch(() => new Response(null, { status: 304 }));
    await createFeedFetcher().fetch(feed(over), new Set());
    expect(requests).toHaveLength(1);
    return requests[0]!;
  }

  it("前回の etag / lastModified が無ければ、条件付きのヘッダを送らない", async () => {
    const req = await sent({});
    expect(req.url).toBe(FEED_URL);
    expect(Object.fromEntries(req.headers)).toEqual(BASE_HEADERS);
  });

  it("etag があれば if-none-match だけを足す", async () => {
    const req = await sent({ etag: '"abc"' });
    expect(Object.fromEntries(req.headers)).toEqual({ ...BASE_HEADERS, "if-none-match": '"abc"' });
  });

  it("lastModified があれば if-modified-since だけを足す", async () => {
    const lastModified = "Sat, 08 Aug 2026 12:00:00 GMT";
    const req = await sent({ lastModified });
    expect(Object.fromEntries(req.headers)).toEqual({
      ...BASE_HEADERS,
      "if-modified-since": lastModified,
    });
  });
});

describe("結果の翻訳", () => {
  const run = () => createFeedFetcher().fetch(feed(), new Set());

  it("304 は notModified", async () => {
    stubFetch(() => new Response(null, { status: 304 }));
    expect(await run()).toEqual({ kind: "notModified" });
  });

  it.each([404, 410, 500, 503])("%i は httpError とステータス", async (status) => {
    // 本文がフィードとして読めても、成功扱いにしない
    stubFetch(() => new Response(rss(entries(1)), { status }));
    expect(await run()).toEqual({ kind: "httpError", status });
  });

  it.each([
    ["Error", new TypeError("fetch failed"), "fetch failed"],
    ["Error 以外", "切断された", "切断された"],
  ])("接続の失敗は networkError（%s）", async (_, thrown, message) => {
    stubFetch(() => Promise.reject(thrown));
    expect(await run()).toEqual({ kind: "networkError", message });
  });

  it.each([
    ["Error", new Error("途中で切れた"), "途中で切れた"],
    ["Error 以外", "途中で切れた", "途中で切れた"],
  ])("本文の処理中の例外は parseError（%s）", async (_, thrown, message) => {
    stubFetch(
      () =>
        new Response(
          new ReadableStream({
            start(controller) {
              controller.error(thrown);
            },
          }),
        ),
    );
    expect(await run()).toEqual({ kind: "parseError", message });
  });

  it.each([
    ["HTML", "<!doctype html><html><body><p>not found</p></body></html>"],
    ["空", ""],
    ["バイナリ", new Uint8Array([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 0x00, 0xff])],
  ])("200 でも、フィードでない応答は parseError（%s）", async (_, body) => {
    stubFetch(() => new Response(body));
    expect(await run()).toMatchObject({ kind: "parseError" });
  });

  it("記事が0件のフィードは updated", async () => {
    stubFetch(() => new Response(rss("")));
    expect(updated(await run()).articles).toEqual([]);
  });
});

describe("取り込み", () => {
  it("記事と診断情報を組み立てる", async () => {
    const xml = rss(
      `<item>
        <title>記事1</title><link>https://example.com/1</link><guid>g1</guid>
        <description><![CDATA[<p>一段落目</p><p>二段落目</p>]]></description>
        <pubDate>Sat, 08 Aug 2026 21:00:00 +0900</pubDate>
      </item>
      <item><title>URL が無い</title></item>`,
    );
    stubFetch(() => new Response(xml));
    const r = updated(await createFeedFetcher().fetch(feed(), new Set()));

    expect(r.articles).toHaveLength(1);
    const article = r.articles[0]!;
    expect(article.feedId.value).toBe(FEED_ID.value);
    expect(article.dedupKey.value).toBe("g1");
    expect(article.url).toBe("https://example.com/1");
    expect(article.title).toBe("記事1");
    expect(article.bodyHtml).toBe("<p>一段落目</p><p>二段落目</p>");
    expect(article.bodyText).toBe("一段落目 二段落目");
    expect(article.publishedAt?.value).toBe("2026-08-08T12:00:00.000Z");
    expect(r.diagnostics).toEqual({
      bytes: xml.length,
      encoding: "utf-8",
      encodingFellBack: false,
      scanned: 2,
      skipped: 1,
      stoppedEarly: false,
      isAtom: false,
    });
  });

  it("本文が無ければ bodyHtml も bodyText も null", async () => {
    const r = await fetchItems(entries(1));
    expect(r.articles[0]).toMatchObject({ bodyHtml: null, bodyText: null });
  });

  it.each([
    ["無い", ""],
    ["読めない", "<pubDate>きのう</pubDate>"],
  ])("配信日時が%sなら null", async (_, pubDate) => {
    const r = await fetchItems(
      `<item><title>記事</title><link>https://example.com/1</link>${pubDate}</item>`,
    );
    expect(r.articles).toHaveLength(1);
    expect(r.articles[0]?.publishedAt).toBeNull();
  });

  it("content-type の charset だけで指定された文字コードで読む", async () => {
    // 「日本語」の EUC-JP バイト列。XML 宣言が無いので、手掛かりはヘッダだけ
    const nihongo = [0xc6, 0xfc, 0xcb, 0xdc, 0xb8, 0xec];
    const ascii = new TextEncoder();
    const body = new Uint8Array([
      ...ascii.encode("<rss><channel><item><title>"),
      ...nihongo,
      ...ascii.encode("</title><link>https://example.com/1</link></item></channel></rss>"),
    ]);
    stubFetch(
      () => new Response(body, { headers: { "content-type": "text/xml; charset=euc-jp" } }),
    );
    const r = updated(await createFeedFetcher().fetch(feed(), new Set()));
    expect(r.articles.map((a) => a.title)).toEqual(["日本語"]);
    expect(r.diagnostics.encoding).toBe("euc-jp");
  });

  it("50件を超えるフィードでも、先頭から50件までしか取り込まない", async () => {
    const r = await fetchItems(entries(51));
    expect(r.articles).toHaveLength(50);
    expect(r.articles.at(-1)?.dedupKey.value).toBe("g49");
  });

  it("既知の記事は取り込まず、続いたら打ち切る", async () => {
    const r = await fetchItems(entries(5), new Set(["g1", "g2", "g3"]));
    expect(r.articles.map((a) => a.dedupKey.value)).toEqual(["g0"]);
    expect(r.diagnostics.stoppedEarly).toBe(true);
  });

  it("応答の etag / last-modified を載せる", async () => {
    const lastModified = "Sat, 08 Aug 2026 12:00:00 GMT";
    stubFetch(
      () => new Response(rss(""), { headers: { etag: '"new"', "last-modified": lastModified } }),
    );
    const r = updated(await createFeedFetcher().fetch(feed({ etag: '"old"' }), new Set()));
    expect(r).toMatchObject({ etag: '"new"', lastModified });
  });

  it("応答に etag / last-modified が無ければ、前回の値を引き継がず null", async () => {
    stubFetch(() => new Response(rss("")));
    const old = feed({ etag: '"old"', lastModified: "Fri, 07 Aug 2026 12:00:00 GMT" });
    const r = updated(await createFeedFetcher().fetch(old, new Set()));
    expect(r).toMatchObject({ etag: null, lastModified: null });
  });
});
