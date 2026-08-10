import { describe, expect, it } from "vitest";
import { DedupKey } from "./dedup-key.ts";
import { InvalidValueError } from "./value-object.ts";

describe("DedupKey.derive", () => {
  it("guid があれば優先", () => {
    expect(DedupKey.derive("g1", "hash").value).toBe("g1");
  });

  it("guid が無ければハッシュ", () => {
    expect(DedupKey.derive(null, "hash").value).toBe("hash");
  });
});

describe("DedupKey.from", () => {
  it("前後の空白は落とす", () => {
    expect(DedupKey.from("  g1  ").value).toBe("g1");
  });

  it("空文字は拒否する", () => {
    expect(() => DedupKey.from("   ")).toThrow(InvalidValueError);
  });

  it("guid は URL 丸ごとが入るので長い値も通す", () => {
    const long = `https://example.com/${"a".repeat(400)}`;
    expect(DedupKey.from(long).value).toBe(long);
  });

  it("500文字を超えたら拒否する", () => {
    expect(() => DedupKey.from("a".repeat(501))).toThrow(InvalidValueError);
  });
});

describe("不変条件の違反", () => {
  it("どの値オブジェクトでも InvalidValueError に揃う", () => {
    // ZodError をそのまま外へ出さない。zod は domain の実装都合であって
    // 呼び出し側が知るべきことではない
    expect(() => DedupKey.from("")).toThrow(
      expect.objectContaining({
        name: "InvalidValueError",
        kind: "DedupKey",
        reasons: ["空にできません"],
      }),
    );
  });

  it("違反理由がメッセージに載る", () => {
    expect(() => DedupKey.from("a".repeat(501))).toThrow(/500文字以内であること/);
  });
});
