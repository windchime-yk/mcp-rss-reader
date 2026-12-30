/**
 * Cron アダプタのテスト
 *
 * ログは、出しすぎると見るべき行が埋もれ、出さなすぎると黙って壊れる。
 * 取得そのものは app/refreshing.ts の責務なので、ここでは差し替える。
 */

import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { refreshDueFeeds, type RefreshReport } from "../app/refreshing.ts";
import type { FetchDiagnostics } from "../domain/ports.ts";
import { handleScheduled, logLevelOf } from "./scheduled.ts";

vi.mock("../app/refreshing.ts", () => ({ refreshDueFeeds: vi.fn() }));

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

/** 取得は差し替えるので、DB などのバインディングは要らない */
function fakeEnv(vars: { FEEDS_PER_TICK?: string } = {}): Env {
  const env: unknown = vars;
  // oxlint-disable-next-line no-unsafe-type-assertion
  return env as Env;
}

describe("handleScheduled", () => {
  const refresh = vi.mocked(refreshDueFeeds);

  beforeEach(() => {
    refresh.mockResolvedValue([]);
    for (const level of ["info", "warn", "error"] as const) {
      vi.spyOn(console, level).mockImplementation(() => {});
    }
  });

  afterEach(() => {
    vi.restoreAllMocks();
    refresh.mockReset();
  });

  it("処理する件数は FEEDS_PER_TICK で決まる", async () => {
    await handleScheduled(fakeEnv({ FEEDS_PER_TICK: "3" }));
    expect(refresh).toHaveBeenCalledWith(expect.anything(), 3);
  });

  it("FEEDS_PER_TICK が無ければ1件", async () => {
    await handleScheduled(fakeEnv());
    expect(refresh).toHaveBeenCalledWith(expect.anything(), 1);
  });

  it("新着のある結果だけを info に出し、新着ゼロは出さない", async () => {
    const found = report({ newItems: 2 });
    refresh.mockResolvedValue([report(), found]);
    await handleScheduled(fakeEnv());

    expect(vi.mocked(console.info).mock.calls).toEqual([[JSON.stringify(found)]]);
    expect(console.warn).not.toHaveBeenCalled();
  });

  it("失敗した結果は理由ごと warn に出す", async () => {
    const failed = report({ outcome: "httpError", error: "HTTP 503", diagnostics: undefined });
    refresh.mockResolvedValue([failed]);
    await handleScheduled(fakeEnv());

    expect(vi.mocked(console.warn).mock.calls).toEqual([[JSON.stringify(failed)]]);
    expect(console.info).not.toHaveBeenCalled();
  });

  it("無効化に至ったら、どのフィードかを warn に出す", async () => {
    refresh.mockResolvedValue([
      report({ outcome: "httpError", error: "HTTP 404", justDisabled: true }),
    ]);
    await handleScheduled(fakeEnv());

    expect(console.warn).toHaveBeenLastCalledWith(
      "フィードを無効化しました: https://example.com/feed.xml",
    );
  });

  // 投げ直さないと Cloudflare 側では成功と記録され、毎分落ちていても気付けない
  it("取得が例外で落ちたら、ログに残して投げ直す", async () => {
    const failure = new Error("D1 に書けない");
    refresh.mockRejectedValue(failure);

    await expect(handleScheduled(fakeEnv())).rejects.toBe(failure);
    expect(console.error).toHaveBeenCalledWith("取得に失敗しました:", failure.stack);
  });
});
