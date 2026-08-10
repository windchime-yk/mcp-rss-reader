/**
 * フィードのドメインのテスト
 *
 * 規則の密度が最も高い場所なので、重み・閾値・バックオフを個別に固定する。
 * nextFeedState も assessHealth も純粋関数なので、DB も fetch も要らない。
 */

import { describe, expect, it } from "vitest";
import { assessHealth, DEFAULT_POLICY, nextFeedState, type Feed } from "./feed.ts";
import { FeedId } from "./value-object/feed-id.ts";
import { Instant } from "./value-object/instant.ts";

const NOW = new Date("2026-08-08T12:00:00.000Z");
const MINUTE = 60_000;

/** NOW から n 分後の ISO 文字列。期待値の組み立て用 */
function afterMinutes(minutes: number): string {
  return new Date(NOW.getTime() + minutes * MINUTE).toISOString();
}

function feed(over: Partial<Feed> = {}): Feed {
  return {
    id: FeedId.from("01KZJJ4F00FEED000000000001"),
    url: "https://example.com/feed.xml",
    title: "テスト",
    etag: null,
    lastModified: null,
    enabled: true,
    consecutiveFailures: 0,
    lastSuccessAt: Instant.from(new Date("2026-08-08T11:30:00.000Z")),
    lastError: null,
    disabledAt: null,
    nextFetchAt: Instant.from(NOW),
    ...over,
  };
}

describe("nextFeedState", () => {
  describe("成功時", () => {
    it("失敗回数のリセットと etag の更新を行い、次回は通常間隔", () => {
      const r = nextFeedState(
        feed({ consecutiveFailures: 4 }),
        { kind: "updated", etag: 'W/"x"', lastModified: null },
        NOW,
      );
      expect(r.consecutiveFailures).toBe(0);
      expect(r.etag).toBe('W/"x"');
      expect(r.nextFetchAt.value).toBe(afterMinutes(45));
      expect(r.lastSuccessAt?.value).toBe(NOW.toISOString());
    });

    it("304 は失敗ではなく、etag を保持したまま通常間隔に戻る", () => {
      const r = nextFeedState(
        feed({ consecutiveFailures: 3, etag: 'W/"keep"' }),
        { kind: "notModified" },
        NOW,
      );
      expect(r.consecutiveFailures).toBe(0);
      expect(r.etag).toBe('W/"keep"');
      expect(r.nextFetchAt.value).toBe(afterMinutes(45));
    });
  });

  describe("失敗の重み", () => {
    it("404 は恒久的なので重みは3。ただし即座には無効化しない", () => {
      const r = nextFeedState(feed(), { kind: "httpError", status: 404 }, NOW);
      expect(r.consecutiveFailures).toBe(3);
      expect(r.enabled).toBe(true);
      expect(r.lastError).toBe("HTTP 404");
    });

    it("503 は一時的なので重みは1", () => {
      const r = nextFeedState(feed(), { kind: "httpError", status: 503 }, NOW);
      expect(r.consecutiveFailures).toBe(1);
    });

    it("パース失敗の重みは1で、説明が残る", () => {
      const r = nextFeedState(feed(), { kind: "parseError", message: "壊れたXML" }, NOW);
      expect(r.consecutiveFailures).toBe(1);
      expect(r.lastError).toBe("パースに失敗: 壊れたXML");
    });
  });

  describe("無効化", () => {
    it("閾値超過で無効化し、7日後に再試行する", () => {
      // 閾値10。404を4回で12に達する
      const r = nextFeedState(
        feed({ consecutiveFailures: 9 }),
        { kind: "httpError", status: 404 },
        NOW,
      );
      expect(r.enabled).toBe(false);
      expect(r.disabledAt?.value).toBe(NOW.toISOString());
      expect(r.justDisabled).toBe(true);
      expect(r.nextFetchAt.value).toBe(afterMinutes(7 * 24 * 60));
    });

    it("既に無効なら justDisabled は false で、最初に無効化した時刻を保持", () => {
      const already = feed({
        enabled: false,
        consecutiveFailures: 12,
        disabledAt: Instant.from(new Date("2026-08-01T00:00:00.000Z")),
      });
      const r = nextFeedState(already, { kind: "httpError", status: 404 }, NOW);
      expect(r.justDisabled).toBe(false);
      expect(r.disabledAt?.value).toBe("2026-08-01T00:00:00.000Z");
    });

    it("無効化後に成功したら復帰する", () => {
      const r = nextFeedState(
        feed({ enabled: false, consecutiveFailures: 12 }),
        { kind: "updated", etag: null, lastModified: null },
        NOW,
      );
      expect(r.enabled).toBe(true);
      expect(r.disabledAt).toBeNull();
      expect(r.consecutiveFailures).toBe(0);
    });
  });

  describe("バックオフ", () => {
    // 2^n × 30分、上限24時間
    it("1回目は60分後", () => {
      const r = nextFeedState(
        feed({ consecutiveFailures: 0 }),
        { kind: "networkError", message: "timeout" },
        NOW,
      );
      expect(r.nextFetchAt.value).toBe(afterMinutes(60));
    });

    it("5回目は16時間後（2^5×30分）", () => {
      const r = nextFeedState(
        feed({ consecutiveFailures: 4 }),
        { kind: "networkError", message: "timeout" },
        NOW,
      );
      expect(r.nextFetchAt.value).toBe(afterMinutes(16 * 60));
    });

    it("7回目は上限の24時間で頭打ち", () => {
      const r = nextFeedState(
        feed({ consecutiveFailures: 6 }),
        { kind: "networkError", message: "timeout" },
        NOW,
      );
      expect(r.nextFetchAt.value).toBe(afterMinutes(24 * 60));
    });
  });

  it("ポリシーを差し替えられる", () => {
    const custom = { ...DEFAULT_POLICY, intervalMinutes: 10, disableThreshold: 2 };
    const r = nextFeedState(
      feed({ consecutiveFailures: 1 }),
      { kind: "httpError", status: 500 },
      NOW,
      custom,
    );
    expect(r.enabled).toBe(false);
  });
});

describe("assessHealth", () => {
  it("全部正常なら ok", () => {
    const h = assessHealth([feed(), feed({ id: FeedId.from("01KZJJ4F00FEED000000000002") })], NOW);
    expect(h.status).toBe("ok");
    expect(h.hoursSinceLastSuccess).toBe(0.5);
  });

  it("無効フィードがあれば degraded", () => {
    const h = assessHealth(
      [
        feed(),
        feed({
          id: FeedId.from("01KZJJ4F00FEED000000000002"),
          enabled: false,
          consecutiveFailures: 12,
        }),
      ],
      NOW,
    );
    expect(h.status).toBe("degraded");
    expect(h.disabled).toHaveLength(1);
  });

  it("全部の最終成功が古ければ stale。停止の可能性を伝える", () => {
    const old = Instant.from(new Date("2026-08-07T00:00:00.000Z"));
    const h = assessHealth(
      [
        feed({ lastSuccessAt: old }),
        feed({ id: FeedId.from("01KZJJ4F00FEED000000000002"), lastSuccessAt: old }),
      ],
      NOW,
    );
    expect(h.status).toBe("stale");
    expect(h.note).toBeDefined();
  });

  it("一度も成功していなければ stale", () => {
    const h = assessHealth([feed({ lastSuccessAt: null })], NOW);
    expect(h.status).toBe("stale");
  });

  it("フィードが無ければ ok（stale ではない）", () => {
    const h = assessHealth([], NOW);
    expect(h.status).toBe("ok");
  });

  it("失敗中でも無効でなければ ok。failing には入る", () => {
    const h = assessHealth([feed({ consecutiveFailures: 2 })], NOW);
    expect(h.failing).toHaveLength(1);
    expect(h.status).toBe("ok");
  });
});

describe("実装にあるが見落としやすい規則", () => {
  it("410 も恒久的として 404 と同じ重み", () => {
    // SPEC は「404 / 410 は恒久的」と書いている。410 だけ落ちても
    // 気付けるようにしておく
    const r = nextFeedState(feed(), { kind: "httpError", status: 410 }, NOW);
    expect(r.consecutiveFailures).toBe(DEFAULT_POLICY.permanentWeight);
  });

  it("ネットワークエラーの理由はそのまま残る", () => {
    const r = nextFeedState(feed(), { kind: "networkError", message: "timeout" }, NOW);
    expect(r.lastError).toBe("timeout");
  });

  it("長すぎるエラーは500文字で切る", () => {
    // D1 の列に収める。切らないと1本の壊れたフィードで書き込みが失敗する
    const r = nextFeedState(feed(), { kind: "networkError", message: "あ".repeat(600) }, NOW);
    expect(r.lastError).toHaveLength(500);
  });

  it("304 は成功なので lastError を消す", () => {
    const r = nextFeedState(feed({ lastError: "HTTP 503" }), { kind: "notModified" }, NOW);
    expect(r.lastError).toBeNull();
  });
});
