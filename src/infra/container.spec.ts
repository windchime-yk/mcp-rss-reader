/**
 * vars からの設定読み取りのテスト
 *
 * 設定ミスで取得が止まる／毎分叩きに行く、のどちらも避けたい。
 * 不正値は例外ではなく既定値に倒す方針をここで固定する。
 */

import { describe, expect, it } from "vitest";
import { DEFAULT_POLICY } from "../domain/feed.ts";
import { resolveFetchPolicy } from "./container.ts";

describe("resolveFetchPolicy", () => {
  it("指定があればその値を使う", () => {
    expect(resolveFetchPolicy("30").intervalMinutes).toBe(30);
  });

  it("未設定なら既定値", () => {
    expect(resolveFetchPolicy(undefined).intervalMinutes).toBe(DEFAULT_POLICY.intervalMinutes);
  });

  it("空文字は既定値", () => {
    expect(resolveFetchPolicy("").intervalMinutes).toBe(DEFAULT_POLICY.intervalMinutes);
  });

  it("数値でなければ既定値", () => {
    expect(resolveFetchPolicy("まいにち").intervalMinutes).toBe(DEFAULT_POLICY.intervalMinutes);
  });

  it("0 や負数は既定値（取得が止まる・毎分叩くのを防ぐ）", () => {
    expect(resolveFetchPolicy("0").intervalMinutes).toBe(DEFAULT_POLICY.intervalMinutes);
    expect(resolveFetchPolicy("-10").intervalMinutes).toBe(DEFAULT_POLICY.intervalMinutes);
  });

  it("小数は切り捨てる", () => {
    expect(resolveFetchPolicy("45.9").intervalMinutes).toBe(45);
  });

  it("間隔以外のポリシーは既定のまま", () => {
    const p = resolveFetchPolicy("10");
    expect(p).toEqual({ ...DEFAULT_POLICY, intervalMinutes: 10 });
  });
});
