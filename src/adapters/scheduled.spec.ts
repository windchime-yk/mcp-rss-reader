/**
 * Cron のログの出し分けのテスト
 *
 * 出しすぎると見るべき行が埋もれ、出さなすぎると黙って壊れる。
 */

import { describe, expect, it } from "vitest";
import type { RefreshReport } from "../app/refreshing.ts";
import type { FetchDiagnostics } from "../domain/ports.ts";
import { logLevelOf } from "./scheduled.ts";

function report(
  over: Partial<RefreshReport> = {},
  diagnostics: Partial<FetchDiagnostics> = {},
): RefreshReport {
  return {
    feedUrl: "https://example.com/feed.xml",
    outcome: "updated",
    newItems: 0,
    justDisabled: false,
    error: null,
    diagnostics: {
      bytes: 100,
      encoding: "utf-8",
      encodingFellBack: false,
      scanned: 3,
      skipped: 0,
      stoppedEarly: true,
      isAtom: false,
      ...diagnostics,
    },
    ...over,
  };
}

describe("logLevelOf", () => {
  it("変更なし（304）は残さない", () => {
    expect(logLevelOf(report({ outcome: "notModified", diagnostics: undefined }))).toBeNull();
  });

  it("新着ゼロの取得は残さない", () => {
    expect(logLevelOf(report())).toBeNull();
  });

  it("新着があれば info", () => {
    expect(logLevelOf(report({ newItems: 1 }))).toBe("info");
  });

  it("失敗は warn", () => {
    const failed = report({ outcome: "httpError", error: "HTTP 503", diagnostics: undefined });
    expect(logLevelOf(failed)).toBe("warn");
  });

  it("文字コードを読み替えたら、新着があっても warn", () => {
    expect(logLevelOf(report({ newItems: 1 }, { encodingFellBack: true }))).toBe("warn");
  });

  it("捨てた記事が1件でもあれば、新着があっても warn", () => {
    expect(logLevelOf(report({ newItems: 1 }, { skipped: 1 }))).toBe("warn");
  });
});
