/**
 * 取得ユースケースのテスト
 *
 * ここで最も壊れると痛いのは**保存先の出し分け**である。
 * 記事が取れたのに saveStateChange を呼ぶと、next_fetch_at だけ進んで
 * 記事が入らない。しかも取得は成功扱いなので誰も気付けない。
 *
 * 取得結果からフィードの次の状態を決める規則そのものは domain/feed.ts の
 * 責務なので、ここでは「翻訳」と「保存先」と「報告」に絞る。
 */

import { describe, expect, it } from "vitest";
import type { Feed, FeedStateChange } from "../domain/feed.ts";
import type {
  ArticleRepository,
  FeedFetcher,
  FeedRepository,
  FetchedFeed,
  NewArticle,
} from "../domain/ports.ts";
import { DedupKey } from "../domain/value-object/dedup-key.ts";
import { FeedId } from "../domain/value-object/feed-id.ts";
import { Instant } from "../domain/value-object/instant.ts";
import { refreshDueFeeds, type RefreshDeps } from "./refreshing.ts";

const NOW = new Date("2026-08-08T12:00:00.000Z");
const F1 = "01KZJJ4F00FEED000000000001";

function unused(): never {
  throw new Error("このテストでは呼ばれないはず");
}

function feed(over: Partial<Feed> = {}): Feed {
  return {
    id: FeedId.from("01KZJJ4F00FEED000000000001"),
    url: "https://example.com/feed.xml",
    title: "ブログ",
    etag: null,
    lastModified: null,
    enabled: true,
    consecutiveFailures: 0,
    lastSuccessAt: Instant.from(NOW),
    lastError: null,
    disabledAt: null,
    nextFetchAt: Instant.from(NOW),
    ...over,
  };
}

function newArticle(id: string): NewArticle {
  return {
    feedId: FeedId.from("01KZJJ4F00FEED000000000001"),
    dedupKey: DedupKey.from(id),
    url: `https://example.com/${id}`,
    title: `記事${id}`,
    bodyHtml: null,
    bodyText: null,
    publishedAt: Instant.from(NOW),
  };
}

function updated(articles: NewArticle[]): FetchedFeed {
  return {
    kind: "updated",
    etag: 'W/"x"',
    lastModified: null,
    articles,
    diagnostics: {
      bytes: 100,
      encoding: "utf-8",
      encodingFellBack: false,
      scanned: articles.length,
      skipped: 0,
      stoppedEarly: false,
      isAtom: false,
      fetchMs: 12.5,
      decodeMs: 0.1,
      parseMs: 0.2,
      stripMs: 0.3,
      cpuMs: 0.6,
    },
  };
}

/** 保存呼び出しを記録する。どちらが呼ばれたかが検証の主題 */
interface Saved {
  fetchResult: { feedId: string; articles: number; change: FeedStateChange }[];
  stateChange: { feedId: string; change: FeedStateChange }[];
  findDueLimit: number | null;
  knownKeysLimit: number | null;
}

function setup(
  fetched: FetchedFeed,
  feeds: Feed[] = [feed()],
): { deps: RefreshDeps; saved: Saved } {
  const saved: Saved = {
    fetchResult: [],
    stateChange: [],
    findDueLimit: null,
    knownKeysLimit: null,
  };

  const articles: ArticleRepository = {
    findUnread: unused,
    search: unused,
    findStarred: unused,
    findById: unused,
    countUnread: unused,
    markRead: unused,
    markReadInFeedBefore: unused,
    setStar: unused,
    recentDedupKeys: (_feedId, limit) => {
      saved.knownKeysLimit = limit;
      return Promise.resolve(new Set<string>());
    },
  };

  const feedRepo: FeedRepository = {
    findDue: (_now, limit) => {
      saved.findDueLimit = limit;
      return Promise.resolve(feeds);
    },
    findAll: unused,
    findById: unused,
    findByUrl: unused,
    create: unused,
    saveFetchResult: (feedId, arts, change) => {
      saved.fetchResult.push({ feedId: feedId.value, articles: arts.length, change });
      return Promise.resolve({ statements: 1, rowsWritten: arts.length });
    },
    saveStateChange: (feedId, change) => {
      saved.stateChange.push({ feedId: feedId.value, change });
      return Promise.resolve();
    },
  };

  const fetcher: FeedFetcher = { fetch: () => Promise.resolve(fetched) };

  return { deps: { feeds: feedRepo, articles, fetcher, clock: { now: () => NOW } }, saved };
}

describe("保存先の出し分け", () => {
  it("記事が取れたら saveFetchResult へ（状態だけの更新にしない）", async () => {
    const { deps, saved } = setup(updated([newArticle("g1"), newArticle("g2")]));
    await refreshDueFeeds(deps, 1);

    expect(saved.fetchResult).toHaveLength(1);
    expect(saved.stateChange).toHaveLength(0);
    expect(saved.fetchResult[0]?.articles).toBe(2);
    expect(saved.fetchResult[0]?.feedId).toBe(F1);
  });

  it("304 なら状態だけ更新する（記事の投入は走らせない）", async () => {
    const { deps, saved } = setup({ kind: "notModified" });
    await refreshDueFeeds(deps, 1);

    expect(saved.stateChange).toHaveLength(1);
    expect(saved.fetchResult).toHaveLength(0);
  });

  for (const fetched of [
    { kind: "httpError", status: 404 },
    { kind: "networkError", message: "timeout" },
    { kind: "parseError", message: "壊れたXML" },
  ] as const) {
    it(`${fetched.kind} なら状態だけ更新する`, async () => {
      const { deps, saved } = setup(fetched);
      await refreshDueFeeds(deps, 1);

      expect(saved.stateChange).toHaveLength(1);
      expect(saved.fetchResult).toHaveLength(0);
    });
  }

  it("新着ゼロの updated でも saveFetchResult を通る", async () => {
    // 記事が0件でも etag と next_fetch_at は更新する必要がある
    const { deps, saved } = setup(updated([]));
    await refreshDueFeeds(deps, 1);

    expect(saved.fetchResult).toHaveLength(1);
    expect(saved.fetchResult[0]?.articles).toBe(0);
  });
});

describe("取得結果の翻訳", () => {
  it("成功なら失敗回数がリセットされた状態を保存する", async () => {
    const { deps, saved } = setup(updated([newArticle("g1")]), [feed({ consecutiveFailures: 4 })]);
    await refreshDueFeeds(deps, 1);

    expect(saved.fetchResult[0]?.change.consecutiveFailures).toBe(0);
    expect(saved.fetchResult[0]?.change.etag).toBe('W/"x"');
  });

  it("404 は恒久的な重みで数えた状態を保存する", async () => {
    const { deps, saved } = setup({ kind: "httpError", status: 404 });
    await refreshDueFeeds(deps, 1);

    expect(saved.stateChange[0]?.change.consecutiveFailures).toBe(3);
    expect(saved.stateChange[0]?.change.lastError).toBe("HTTP 404");
  });

  it("パース失敗の理由が状態に残る", async () => {
    const { deps, saved } = setup({ kind: "parseError", message: "壊れたXML" });
    await refreshDueFeeds(deps, 1);

    expect(saved.stateChange[0]?.change.lastError).toBe("パースに失敗: 壊れたXML");
  });
});

describe("報告の中身", () => {
  it("成功時は件数と診断を載せる", async () => {
    const { deps } = setup(updated([newArticle("g1"), newArticle("g2")]));
    const [r] = await refreshDueFeeds(deps, 1);

    expect(r?.outcome).toBe("updated");
    expect(r?.newItems).toBe(2);
    expect(r?.feedUrl).toBe("https://example.com/feed.xml");
    expect(r?.diagnostics).toBeDefined();
  });

  it("失敗時は件数0で診断を載せない", async () => {
    const { deps } = setup({ kind: "httpError", status: 503 });
    const [r] = await refreshDueFeeds(deps, 1);

    expect(r?.outcome).toBe("httpError");
    expect(r?.newItems).toBe(0);
    expect(r?.diagnostics).toBeUndefined();
  });

  it("今回の失敗で無効化に至ったことを伝える", async () => {
    // 通知や画面表示の判断に使う。既に無効なフィードでは立たない
    const { deps } = setup({ kind: "httpError", status: 404 }, [feed({ consecutiveFailures: 9 })]);
    const [r] = await refreshDueFeeds(deps, 1);

    expect(r?.justDisabled).toBe(true);
  });

  it("対象が無ければ空の報告", async () => {
    const { deps } = setup({ kind: "notModified" }, []);
    expect(await refreshDueFeeds(deps, 1)).toEqual([]);
  });

  it("フィードごとに独立して処理し、件数分の報告を返す", async () => {
    const { deps, saved } = setup(updated([newArticle("g1")]), [
      feed(),
      feed({ id: FeedId.from("01KZJJ4F00FEED000000000002") }),
    ]);
    const reports = await refreshDueFeeds(deps, 2);

    expect(reports).toHaveLength(2);
    expect(saved.fetchResult).toHaveLength(2);
  });
});

describe("取得対象の絞り込み", () => {
  it("1ティックの処理件数をリポジトリへ渡す", async () => {
    const { deps, saved } = setup({ kind: "notModified" });
    await refreshDueFeeds(deps, 1);
    expect(saved.findDueLimit).toBe(1);
  });

  it("早期打ち切り用に直近100件の dedup_key を渡す", async () => {
    const { deps, saved } = setup({ kind: "notModified" });
    await refreshDueFeeds(deps, 1);
    expect(saved.knownKeysLimit).toBe(100);
  });
});

describe("取得ポリシーの差し替え", () => {
  it("渡したポリシーが次回取得時刻に効く", async () => {
    const { deps, saved } = setup(updated([]));
    await refreshDueFeeds({ ...deps, policy: policyWithInterval(10) }, 1);

    expect(saved.fetchResult[0]?.change.nextFetchAt.value).toBe(
      new Date(NOW.getTime() + 10 * 60_000).toISOString(),
    );
  });
});

function policyWithInterval(intervalMinutes: number) {
  return {
    intervalMinutes,
    permanentWeight: 3,
    transientWeight: 1,
    disableThreshold: 10,
    disabledRetryDays: 7,
    maxBackoffMinutes: 24 * 60,
  };
}

describe("保存の失敗", () => {
  // 保存の完了を待たないと、失敗しても取得は成功扱いになり、記事が入らないことに気付けない
  const failure = new Error("D1 に書けない");

  it("記事の保存に失敗したら、呼び出し側にそのまま伝わる", async () => {
    const { deps } = setup(updated([newArticle("g1")]));
    const feeds = { ...deps.feeds, saveFetchResult: () => Promise.reject(failure) };

    await expect(refreshDueFeeds({ ...deps, feeds }, 1)).rejects.toBe(failure);
  });

  it("状態だけの保存に失敗したときも、呼び出し側にそのまま伝わる", async () => {
    const { deps } = setup({ kind: "notModified" });
    const feeds = { ...deps.feeds, saveStateChange: () => Promise.reject(failure) };

    await expect(refreshDueFeeds({ ...deps, feeds }, 1)).rejects.toBe(failure);
  });
});

describe("計測の分離", () => {
  // 受信待ちと CPU を混ぜると「予算内か」を判断できなくなる。
  // 327KB のフィードで fetchMs が 492ms になった実例がある
  it("fetchMs は cpuMs に含めない", () => {
    const d = updated([]).kind === "updated" ? diagnosticsOf(updated([])) : null;
    expect(d).not.toBeNull();
    expect(d?.cpuMs).toBeLessThan(d!.fetchMs);
  });

  it("cpuMs は decode + parse + strip の合計", () => {
    const d = diagnosticsOf(updated([]));
    expect(d?.cpuMs).toBeCloseTo((d?.decodeMs ?? 0) + (d?.parseMs ?? 0) + (d?.stripMs ?? 0), 5);
  });

  it("報告にはそのまま載る", async () => {
    const { deps } = setup(updated([newArticle("g1")]));
    const [r] = await refreshDueFeeds(deps, 1);
    expect(r?.diagnostics).toMatchObject({ fetchMs: 12.5, cpuMs: 0.6, stripMs: 0.3 });
  });
});

function diagnosticsOf(f: FetchedFeed) {
  return f.kind === "updated" ? f.diagnostics : null;
}
