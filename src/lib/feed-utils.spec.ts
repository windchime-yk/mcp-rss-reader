/**
 * body_text 生成のテスト
 *
 * body_text は検索（LIKE）の対象列なので、
 * 「本文に見えている文字が body_text に入っていない」が直接バグになる。
 */

import { describe, expect, it } from "vitest";
import { stripTags } from "./feed-utils.ts";

describe("stripTags", () => {
  it("タグを落として本文だけ残す", () => {
    expect(stripTags("<div><p>外<span>内</span></p></div>")).toBe("外 内");
  });

  it("タグの境界で単語を繋げない", () => {
    expect(stripTags("<p>あいう</p><p>えお</p>")).toBe("あいう えお");
  });

  it("空白と改行を1つに畳む", () => {
    expect(stripTags("<p>行1</p>\n\n  <p>行2</p>")).toBe("行1 行2");
  });

  it("script の中身は本文に含めない", () => {
    expect(stripTags("<p>本文</p><script>var x = 1 < 2;</script><p>続き</p>")).toBe("本文 続き");
  });

  it("style の中身も含めない", () => {
    expect(stripTags("<style>.a{color:red}</style><p>本文</p>")).toBe("本文");
  });

  describe("実体参照", () => {
    it("基本的なものを解く", () => {
      expect(stripTags("<p>A &amp; B &lt;tag&gt; &quot;q&quot;</p>")).toBe('A & B <tag> "q"');
    });

    it("数値参照を解く", () => {
      expect(stripTags("<p>&#x3042;&#12356;</p>")).toBe("あい");
    });

    it("名前付き参照も解く", () => {
      // 手書きの対応表では解けず、生のまま body_text に入っていた。
      // 検索で「…」や「©」に引っかからない原因になる
      expect(stripTags("<p>&hellip; &mdash; &copy; &yen;</p>")).toBe("… — © ¥");
    });
  });

  describe("属性の扱い", () => {
    it("属性値は本文に混ぜない", () => {
      expect(stripTags('<a href="https://example.com/?a=1&amp;b=2">リンク</a>')).toBe("リンク");
    });

    it("属性値に '>' があっても壊れない", () => {
      // /<[^>]+>/ で剥がすと属性の断片が本文に漏れていた
      expect(stripTags('<a href="/x" title="x>y">リンク</a>')).toBe("リンク");
    });
  });

  it("閉じていないタグを本文に混ぜない", () => {
    expect(stripTags("<p>本文<unclosed")).toBe("本文");
  });

  it("空文字は空文字", () => {
    expect(stripTags("")).toBe("");
  });
});
