import { describe, expect, it } from "vitest";
import { ArticleId } from "./article-id.ts";
import { InvalidValueError } from "./value-object.ts";

const ULID = "01KZJJ4EVDY2EGFK5S2WMMY5WA";
const OTHER = "01KZJJ4EVDY2EGFK5S2WMMY5WB";

describe("ArticleId.from", () => {
  it("ULID を受け付ける", () => {
    expect(ArticleId.from(ULID).value).toBe(ULID);
  });

  it("前後の空白は落とす", () => {
    expect(ArticleId.from(`  ${ULID}  `).value).toBe(ULID);
  });

  it("空文字は拒否する", () => {
    expect(() => ArticleId.from("")).toThrow(InvalidValueError);
  });

  it("空白のみも拒否する", () => {
    expect(() => ArticleId.from("   ")).toThrow(InvalidValueError);
  });

  it("ULID の形でなければ拒否する", () => {
    // エージェントが guid や URL をそのまま渡してきても、
    // D1 まで行かずにここで落ちる
    expect(() => ArticleId.from("a1")).toThrow(InvalidValueError);
    expect(() => ArticleId.from("https://example.com/1")).toThrow(InvalidValueError);
  });

  it("違反したのが ArticleId だと分かる", () => {
    expect(() => ArticleId.from("")).toThrow(expect.objectContaining({ kind: "ArticleId" }));
  });

  it("違反理由がメッセージに載る", () => {
    expect(() => ArticleId.from("a1")).toThrow(/26文字の ULID であること/);
  });
});

describe("値としての振る舞い", () => {
  it("同じ値なら equals", () => {
    expect(ArticleId.from(ULID).equals(ArticleId.from(ULID))).toBe(true);
  });

  it("空白の差は落としてから比べるので同じ", () => {
    expect(ArticleId.from(`  ${ULID}  `).equals(ArticleId.from(ULID))).toBe(true);
  });

  it("違う値なら equals しない", () => {
    expect(ArticleId.from(ULID).equals(ArticleId.from(OTHER))).toBe(false);
  });

  it("JSON では素の文字列になる", () => {
    // MCP のレスポンス形状を変えないための約束
    expect(JSON.stringify({ id: ArticleId.from(ULID) })).toBe(`{"id":"${ULID}"}`);
  });
});

describe("generate", () => {
  it("採番した ID はそのまま ArticleId として成立する", () => {
    const id = ArticleId.generate();
    expect(id.value).toHaveLength(26);
    expect(() => ArticleId.from(id.value)).not.toThrow();
  });

  it("呼ぶたびに異なる ID になる", () => {
    const ids = new Set(Array.from({ length: 100 }, () => ArticleId.generate().value));
    expect(ids.size).toBe(100);
  });

  it("採番は正規形（大文字）なので正規化しても変わらない", () => {
    const id = ArticleId.generate();
    expect(ArticleId.from(id.value).value).toBe(id.value);
  });
});

describe("外から来た ID の扱い", () => {
  // ID はこのアプリが採番して渡した不透明な値。
  // 大小の揺れは呼び出し側が壊した証拠なので、直さずに弾く
  it("小文字は拒否する（黙って大文字に直さない）", () => {
    expect(() => ArticleId.from(ULID.toLowerCase())).toThrow(InvalidValueError);
  });

  it("拒否の理由が大小であることが分かる", () => {
    expect(() => ArticleId.from(ULID.toLowerCase())).toThrow(/uppercase/i);
  });

  it("一部だけ小文字でも拒否する", () => {
    expect(() => ArticleId.from(ULID.slice(0, 25) + "a")).toThrow(InvalidValueError);
  });

  it("空白は転送経路の混入なので落とす", () => {
    // 値の表記ではないので、これは変換してよい
    const id = ArticleId.generate().value;
    expect(ArticleId.from(`  ${id}\n`).value).toBe(id);
  });
});
