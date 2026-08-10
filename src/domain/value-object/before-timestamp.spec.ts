import { describe, expect, it } from "vitest";
import { BeforeTimestamp } from "./before-timestamp.ts";

const NOW = new Date("2026-08-08T12:00:00.000Z");

describe("BeforeTimestamp.from", () => {
  it("未来は現在時刻に丸め、丸めたことを報告する", () => {
    const future = BeforeTimestamp.from("9999-12-31T00:00:00Z", NOW);
    expect(future.value.value).toBe(NOW.toISOString());
    expect(future.clamped).toBe(true);
  });

  it("過去はそのまま", () => {
    const past = BeforeTimestamp.from("2026-08-08T11:00:00.000Z", NOW);
    expect(past.value.value).toBe("2026-08-08T11:00:00.000Z");
    expect(past.clamped).toBe(false);
  });

  it("不正値も現在時刻に丸める", () => {
    const garbage = BeforeTimestamp.from("なにこれ", NOW);
    expect(garbage.value.value).toBe(NOW.toISOString());
    expect(garbage.clamped).toBe(true);
  });

  it("現在時刻ちょうどは丸めない", () => {
    const same = BeforeTimestamp.from(NOW.toISOString(), NOW);
    expect(same.clamped).toBe(false);
  });
});
