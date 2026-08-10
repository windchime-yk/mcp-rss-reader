import { describe, expect, it } from "vitest";
import { ArticleId } from "./article-id.ts";
import { DedupKey } from "./dedup-key.ts";
import { FeedId } from "./feed-id.ts";
import { InvalidValueError } from "./value-object.ts";

const ULID = "01KZJJ4F00FEED000000000001";

describe("FeedId.from", () => {
  it("前後の空白は落とす", () => {
    expect(FeedId.from(`  ${ULID}  `).value).toBe(ULID);
  });

  it("空文字は拒否する", () => {
    expect(() => FeedId.from("")).toThrow(InvalidValueError);
  });

  it("違反したのが FeedId だと分かる", () => {
    expect(() => FeedId.from("")).toThrow(expect.objectContaining({ kind: "FeedId" }));
  });
});

describe("ULID とそうでないものの線引き", () => {
  // ArticleId / FeedId は採番した識別子なので ULID の形に限る。
  // DedupKey は配信側の guid なので当てはまらない（別の基底に置いている）
  it("ULID でない ID は拒否する", () => {
    for (const bad of ["f1", "hoge", "01KZJJ4F00FEED00000000000", "01KZJJ4F00FEED0000000000012"]) {
      expect(() => FeedId.from(bad), bad).toThrow(InvalidValueError);
      expect(() => ArticleId.from(bad), bad).toThrow(InvalidValueError);
    }
  });

  it("Crockford Base32 に無い文字は拒否する（I / L / O / U）", () => {
    for (const ch of ["I", "L", "O", "U"]) {
      expect(() => FeedId.from(ULID.slice(0, 25) + ch), ch).toThrow(InvalidValueError);
    }
  });

  it("小文字は拒否する", () => {
    // 正規形でない ID は規則違反として弾く。黙って直すと
    // ID を書き換えている実装の存在に気付けない
    expect(() => FeedId.from(ULID.toLowerCase())).toThrow(InvalidValueError);
  });

  it("DedupKey は ULID でなくてよい", () => {
    // guid は任意文字列。URL 丸ごとも通す
    const url = `https://example.com/${"a".repeat(400)}`;
    expect(DedupKey.from(url).value).toBe(url);
    expect(DedupKey.from("tag:example,2026:1").value).toBe("tag:example,2026:1");
  });

  it("DedupKey は大小を区別する（揃えると別記事を同一視してしまう）", () => {
    expect(DedupKey.from("AbC").value).toBe("AbC");
  });
});

describe("2種の ULID は同じ不変条件を共有する", () => {
  // Identifier が1箇所で定義されていることの確認。
  // どちらか片方だけ条件が変わっていたらここで落ちる
  const factories = [
    ["ArticleId", (s: string) => ArticleId.from(s).value],
    ["FeedId", (s: string) => FeedId.from(s).value],
  ] as const;

  for (const [name, from] of factories) {
    it(`${name}: 26文字の ULID は通し、それ以外は拒否する`, () => {
      expect(from(ULID)).toBe(ULID);
      expect(() => from("")).toThrow(InvalidValueError);
      expect(() => from(ULID.slice(0, 25))).toThrow(InvalidValueError); // 短い
      expect(() => from(ULID + "0")).toThrow(InvalidValueError); // 長い
      expect(() => from("I".repeat(26))).toThrow(InvalidValueError); // 使えない文字
    });
  }
});
