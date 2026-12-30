/**
 * フィードパーサのテスト
 *
 * 直下フィールドの確定条件（item/entry の1つ下だけを拾い、
 * 孫要素では確定しない）が壊れると、本文や日付が静かに欠ける。
 * ここが最も気付きにくいので押さえておく。
 */

import { describe, expect, it } from "vitest";
import { parseFeed } from "./feed-parser.ts";

const rss = (items: string) =>
  `<?xml version="1.0" encoding="UTF-8"?>
<rss version="2.0" xmlns:content="http://purl.org/rss/1.0/modules/content/">
<channel><title>ブログ</title>${items}</channel></rss>`;

const atom = (entry: string) =>
  `<?xml version="1.0" encoding="utf-8"?>
<feed xmlns="http://www.w3.org/2005/Atom"><title>ブログ</title>${entry}</feed>`;

/** 連番の item を並べる。guid は g0, g1, ... */
const entries = (n: number, offset = 0) =>
  Array.from(
    { length: n },
    (_, i) =>
      `<item><title>記事${i + offset}</title><link>https://example.com/${i + offset}</link><guid>g${i + offset}</guid></item>`,
  ).join("");

describe("RSS", () => {
  it("直下フィールドを拾う", () => {
    const r = parseFeed(
      rss(`<item>
        <title>記事1</title><link>https://example.com/1</link>
        <guid>g1</guid><description>要約</description>
        <pubDate>Sat, 08 Aug 2026 12:00:00 GMT</pubDate>
      </item>`),
      new Set(),
    );
    expect(r.items).toHaveLength(1);
    expect(r.items[0]).toMatchObject({
      title: "記事1",
      url: "https://example.com/1",
      guid: "g1",
      bodyHtml: "要約",
      publishedAt: "Sat, 08 Aug 2026 12:00:00 GMT",
    });
    expect(r.isAtom).toBe(false);
  });

  it("content:encoded を description より優先する", () => {
    const r = parseFeed(
      rss(`<item>
        <title>記事</title><link>https://example.com/1</link>
        <description>要約だけ</description>
        <content:encoded><![CDATA[<p>全文</p>]]></content:encoded>
      </item>`),
      new Set(),
    );
    expect(r.items[0]?.bodyHtml).toBe("<p>全文</p>");
  });

  it("孫要素のタグ名でフィールドを確定しない", () => {
    // <description> の中の <title> に引きずられて記事タイトルが
    // 上書きされてはいけない
    const r = parseFeed(
      rss(`<item>
        <title>正しいタイトル</title><link>https://example.com/1</link>
        <description><div><title>紛らわしい入れ子</title></div></description>
      </item>`),
      new Set(),
    );
    expect(r.items[0]?.title).toBe("正しいタイトル");
  });

  it("URL が取れない要素は捨てる", () => {
    const r = parseFeed(rss(`<item><title>リンクなし</title></item>`), new Set());
    expect(r.items).toHaveLength(0);
    expect(r.skipped).toBe(1);
    expect(r.scanned).toBe(1);
  });
});

describe("Atom", () => {
  it("entry を認識し rel=alternate の href を使う", () => {
    const r = parseFeed(
      atom(`<entry>
        <title>記事</title>
        <link rel="alternate" href="https://example.com/2"/>
        <id>urn:uuid:2</id><summary>要約</summary>
        <published>2026-08-08T12:00:00Z</published>
      </entry>`),
      new Set(),
    );
    expect(r.isAtom).toBe(true);
    expect(r.items[0]).toMatchObject({
      url: "https://example.com/2",
      guid: "urn:uuid:2",
      publishedAt: "2026-08-08T12:00:00Z",
    });
  });

  it("type=xhtml の本文は div の中身を生のまま取る", () => {
    const r = parseFeed(
      atom(`<entry>
        <title>記事</title><link rel="alternate" href="https://example.com/2"/>
        <id>urn:uuid:2</id>
        <content type="xhtml"><div xmlns="http://www.w3.org/1999/xhtml"><p>XHTML<em>本文</em></p></div></content>
      </entry>`),
      new Set(),
    );
    expect(r.items[0]?.bodyHtml).toBe("<p>XHTML<em>本文</em></p>");
  });
});

describe("既知記事での打ち切り", () => {
  const feed = rss(
    Array.from(
      { length: 10 },
      (_, i) =>
        `<item><title>記事${i}</title><link>https://example.com/${i}</link><guid>g${i}</guid></item>`,
    ).join(""),
  );

  it("既知が3件連続したら止める", () => {
    const known = new Set(["g0", "g1", "g2"]);
    const r = parseFeed(feed, known);
    expect(r.stoppedEarly).toBe(true);
    expect(r.items).toHaveLength(0);
    expect(r.scanned).toBe(3);
  });

  it("既知が途切れれば続行する（バックフィル対策）", () => {
    const known = new Set(["g0", "g2", "g4"]);
    const r = parseFeed(feed, known);
    expect(r.stoppedEarly).toBe(false);
    expect(r.items).toHaveLength(7);
  });

  it("全部未知なら全件返す", () => {
    const r = parseFeed(feed, new Set());
    expect(r.items).toHaveLength(10);
    expect(r.stoppedEarly).toBe(false);
  });

  it("maxItems で打ち切れる", () => {
    const r = parseFeed(feed, new Set(), { maxItems: 4 });
    expect(r.items).toHaveLength(4);
  });
});

describe("走査数の上限", () => {
  it("URL の無い記事だけが続いても、既定の1,000件で止まる", () => {
    const r = parseFeed(rss("<item><title>リンクなし</title></item>".repeat(1001)), new Set());
    expect(r.scanned).toBe(1000);
    expect(r.skipped).toBe(1000);
  });

  it("取り込み済みの記事で上限に達しても止まる", () => {
    // 新着と交互に並ぶと、既知3件連続の打ち切りは効かない
    const known = new Set(["g1", "g3", "g5"]);
    const r = parseFeed(rss(entries(10)), known, { maxScan: 4 });
    expect(r.scanned).toBe(4);
    expect(r.items.map((item) => item.guid)).toEqual(["g0", "g2"]);
  });

  it("新着だけでも上限で止まる", () => {
    const r = parseFeed(rss(entries(10)), new Set(), { maxScan: 4 });
    expect(r.scanned).toBe(4);
    expect(r.items).toHaveLength(4);
  });
});

describe("上限を超える大きさのフィード（feed-fetcher の設定）", () => {
  const big = rss(entries(20));
  const MAX = 5;

  /** feed-fetcher.ts と同じ設定 */
  const tick = (known: Set<string>) => parseFeed(big, known, { maxItems: MAX });

  it("初回は新しい方から上限ぶんだけ取り込む", () => {
    const r = tick(new Set());
    expect(r.items).toHaveLength(MAX);
    expect(r.items[0]?.guid).toBe("g0");
    expect(r.items.at(-1)?.guid).toBe("g4");
  });

  it("上限を超えた古い記事は次ティックでも取り込まない", () => {
    // 既知3件連続の打ち切りが先に効くため、続きには到達しない。
    // 全件アーカイブが要るなら取り込み済み位置を持たせる必要がある
    const known = new Set(["g0", "g1", "g2", "g3", "g4"]);
    const r = tick(known);
    expect(r.items).toHaveLength(0);
    expect(r.stoppedEarly).toBe(true);
  });

  it("先頭に来た新着は上限に関係なく拾える", () => {
    const known = new Set(Array.from({ length: 5 }, (_, i) => `g${i}`));
    const withNew = rss(
      `<item><title>新着</title><link>https://example.com/new</link><guid>gnew</guid></item>` +
        entries(20),
    );
    const r = parseFeed(withNew, known, { maxItems: MAX });
    expect(r.items).toHaveLength(1);
    expect(r.items[0]?.guid).toBe("gnew");
  });

  it("既知キーの窓より深い記事を新規と誤認しない", () => {
    // recentDedupKeys は直近100件しか返さない。既定の打ち切りが
    // 先に効くので、窓の外の記事を毎ティック再処理してしまうことはない
    const window = new Set(Array.from({ length: 10 }, (_, i) => `g${i}`));
    const r = parseFeed(rss(entries(20)), window, { maxItems: MAX });
    expect(r.items).toHaveLength(0);
    expect(r.scanned).toBe(3);
  });
});

describe("dedup_key の導出（規則は DedupKey が持つ）", () => {
  it("guid があればそれを使う", () => {
    const r = parseFeed(
      rss(`<item><title>t</title><link>https://example.com/1</link><guid>g1</guid></item>`),
      new Set(),
    );
    expect(r.items[0]?.dedupKey.value).toBe("g1");
  });

  it("guid が無ければ正規化 link のハッシュを使う", () => {
    const r = parseFeed(
      rss(`<item><title>t</title><link>https://example.com/1?utm_source=x</link></item>`),
      new Set(),
    );
    const key = r.items[0]?.dedupKey.value ?? "";
    expect(key).not.toBe("");
    expect(key).toMatch(/^[0-9a-f]{16}$/); // FNV-1a 64bit の16進16文字
  });

  it("トラッキングパラメータ違いは同一記事とみなす", () => {
    const keyOf = (link: string) =>
      parseFeed(rss(`<item><title>t</title><link>${link}</link></item>`), new Set()).items[0]
        ?.dedupKey.value;
    expect(keyOf("https://example.com/1?utm_source=a")).toBe(keyOf("https://example.com/1"));
  });
});

describe("ルート要素の確認", () => {
  it.each([
    ["HTML", "<!doctype html><html><body><p>not found</p></body></html>"],
    ["item を含む HTML", "<html><item><link>https://example.com/1</link></item></html>"],
    ["フィードを内側に含む HTML", `<html><body>${rss(entries(1))}</body></html>`],
    ["空文字列", ""],
    ["タグの無いテキスト", "Service Unavailable"],
    ["バイナリ", "\u0089PNG\r\n\u001a\n\u0000\u0000\u0000\rIHDR\ufffd\ufffd"],
  ])("フィードでなければ例外にする（%s）", (_, body) => {
    expect(() => parseFeed(body, new Set())).toThrow("フィードではない応答");
  });

  it.each([
    ["RSS", rss("")],
    ["Atom", atom("")],
    [
      "RSS 1.0",
      `<rdf:RDF xmlns:rdf="http://www.w3.org/1999/02/22-rdf-syntax-ns#"><channel><title>ブログ</title></channel></rdf:RDF>`,
    ],
  ])("記事が0件でも、ルート要素があれば成功にする（%s）", (_, body) => {
    const r = parseFeed(body, new Set());
    expect(r.items).toHaveLength(0);
    expect(r.scanned).toBe(0);
  });

  it("RSS 1.0 の、channel の外に並ぶ item を拾う", () => {
    const r = parseFeed(
      `<rdf:RDF><channel><title>ブログ</title></channel>${entries(2)}</rdf:RDF>`,
      new Set(),
    );
    expect(r.items.map((item) => item.guid)).toEqual(["g0", "g1"]);
  });
});
