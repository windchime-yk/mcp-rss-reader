import { describe, expect, it } from "vitest";
import { Limit } from "./limit.ts";

describe("Limit.from", () => {
  it("未指定は既定値", () => {
    expect(Limit.from(undefined).value).toBe(Limit.DEFAULT);
  });

  it("上限を超えたら丸める", () => {
    expect(Limit.from(10000).value).toBe(Limit.MAX);
  });

  it("下限を下回ったら1", () => {
    expect(Limit.from(0).value).toBe(1);
  });

  it("負数も1", () => {
    expect(Limit.from(-5).value).toBe(1);
  });

  it("小数は切り捨て", () => {
    expect(Limit.from(7.9).value).toBe(7);
  });

  it("NaNは既定値", () => {
    expect(Limit.from(NaN).value).toBe(Limit.DEFAULT);
  });
});

describe("reached", () => {
  it("件数が上限ちょうどなら打ち切りの疑い", () => {
    expect(Limit.from(5).reached(5)).toBe(true);
  });

  it("上限に満たなければ打ち切っていない", () => {
    expect(Limit.from(5).reached(4)).toBe(false);
  });
});

describe("直列化", () => {
  it("JSON では素の数値になる", () => {
    expect(JSON.stringify({ limit: Limit.from(7) })).toBe('{"limit":7}');
  });
});

describe("不変条件", () => {
  it("どんな入力でも 1〜MAX の整数に収まる", () => {
    // 丸め処理を壊すと基底の validate が例外を投げるので、
    // 不正な Limit が生き残ることはない
    const inputs = [undefined, null, NaN, Infinity, -Infinity, -1, 0, 0.4, 1, 7.9, 50, 51, 1e9];
    for (const raw of inputs) {
      const n = Limit.from(raw).value;
      expect(Number.isInteger(n)).toBe(true);
      expect(n).toBeGreaterThanOrEqual(1);
      expect(n).toBeLessThanOrEqual(Limit.MAX);
    }
  });
});
