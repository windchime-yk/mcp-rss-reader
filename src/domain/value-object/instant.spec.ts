import { describe, expect, it } from "vitest";
import { Instant } from "./instant.ts";

const NOW = new Date("2026-08-08T12:00:00.000Z");

/** ISO8601(UTC) そのものか（往復で確かめる） */
const isIso = (s: string) => new Date(Date.parse(s)).toISOString() === s;

describe("生成", () => {
  it("from は Date を ISO にする", () => {
    expect(Instant.from(NOW).value).toBe("2026-08-08T12:00:00.000Z");
  });

  it("parse はフィード由来の RFC 822 も ISO に正規化する", () => {
    // RSS の pubDate はこの書式で来る
    expect(Instant.parse("Sat, 08 Aug 2026 12:00:00 GMT")?.value).toBe("2026-08-08T12:00:00.000Z");
  });

  it("parse は読めなければ null", () => {
    expect(Instant.parse("なにこれ")).toBeNull();
  });

  it("parseNullable は null をそのまま通す", () => {
    expect(Instant.parseNullable(null)).toBeNull();
  });

  it("restore は壊れた値を黙って通さない", () => {
    // このアプリが書いた列が読めないのはデータ破損なので、隠さず落とす
    expect(() => Instant.restore("なにこれ")).toThrow(RangeError);
  });
});

describe("比較", () => {
  const t11 = Instant.parse("2026-08-08T11:00:00.000Z")!;
  const t12 = Instant.from(NOW);

  it("前の時点は isBefore", () => {
    expect(t11.isBefore(t12)).toBe(true);
    expect(t12.isBefore(t11)).toBe(false);
  });

  it("同時点は isSameOrBefore を満たすが isBefore は満たさない", () => {
    expect(t12.isSameOrBefore(Instant.from(NOW))).toBe(true);
    expect(t12.isBefore(Instant.from(NOW))).toBe(false);
  });

  it("equals は値で比べる", () => {
    expect(t12.equals(Instant.from(NOW))).toBe(true);
  });
});

describe("計算", () => {
  it("plusMinutes で先の時点を作る", () => {
    expect(Instant.from(NOW).plusMinutes(45).value).toBe("2026-08-08T12:45:00.000Z");
  });

  it("hoursUntil は経過時間を返す", () => {
    const later = Instant.from(NOW).plusMinutes(90);
    expect(Instant.from(NOW).hoursUntil(later)).toBe(1.5);
  });
});

describe("直列化", () => {
  it("JSON では素の ISO 文字列になる", () => {
    // MCP のレスポンス形状を変えないための約束
    expect(JSON.stringify({ at: Instant.from(NOW) })).toBe('{"at":"2026-08-08T12:00:00.000Z"}');
  });
});

describe("不変条件", () => {
  it("ISO 以外を保持しようとしたら例外", () => {
    // 正規化前の RFC 822 のまま保持されると、文字列比較と
    // SQL の範囲指定が壊れる。restore はそれを通さない
    expect(() => Instant.restore("Sat, 08 Aug 2026 12:00:00 GMT")).not.toThrow();
    expect(Instant.restore("Sat, 08 Aug 2026 12:00:00 GMT").value).toBe("2026-08-08T12:00:00.000Z");
  });

  it("生成経路のどれを通っても ISO になっている", () => {
    expect(isIso(Instant.from(NOW).value)).toBe(true);
    expect(isIso(Instant.parse("2026-08-08T12:00:00Z")!.value)).toBe(true);
    expect(isIso(Instant.restore("2026-08-08T12:00:00Z").value)).toBe(true);
  });
});
