import { describe, expect, it } from "vitest";
import { FeedUrl } from "./feed-url.ts";
import { InvalidValueError } from "./value-object.ts";

describe("FeedUrl.from", () => {
  it("https を受け付ける", () => {
    expect(FeedUrl.from("https://example.com/feed.xml").value).toBe("https://example.com/feed.xml");
  });

  it("http も受け付ける", () => {
    expect(FeedUrl.from("http://example.com/rss").value).toBe("http://example.com/rss");
  });

  it("前後の空白は落とす", () => {
    // フォームからの貼り付けで混入する
    expect(FeedUrl.from("  https://example.com/feed.xml  ").value).toBe(
      "https://example.com/feed.xml",
    );
  });

  it("クエリや末尾スラッシュは正規化しない", () => {
    // 購読先はユーザーが指定したものを尊重する。
    // 記事の重複判定に使う normalizeUrl とは目的が違う
    const url = "https://example.com/feed.xml?format=rss";
    expect(FeedUrl.from(url).value).toBe(url);
  });
});

describe("受け付けないもの", () => {
  it("http(s) 以外のスキームは拒否する", () => {
    // fetch とリンクの href に流れるため、入口で塞ぐ
    for (const bad of [
      "javascript:alert(1)",
      "file:///etc/passwd",
      "data:text/xml,<rss/>",
      "ftp://example.com/feed.xml",
    ]) {
      expect(() => FeedUrl.from(bad), bad).toThrow(InvalidValueError);
    }
  });

  it("URL の体裁でないものは拒否する", () => {
    for (const bad of ["", "   ", "example.com/feed.xml", "https://", "ただの文字列"]) {
      expect(() => FeedUrl.from(bad), bad).toThrow(InvalidValueError);
    }
  });

  it("違反したのが FeedUrl だと分かる", () => {
    expect(() => FeedUrl.from("nope")).toThrow(expect.objectContaining({ kind: "FeedUrl" }));
  });
});
