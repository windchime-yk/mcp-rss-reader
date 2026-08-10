/**
 * 閲覧系ユースケースのテスト
 *
 * この層にしか無い規則を固定する:
 *  - 検索したのか / 0件だったのかの区別
 *  - 既読にする id の重複除去と空文字の黙殺
 *  - スターのトグル（現在の状態を読んでから反転する）
 *  - 一覧の件数上限と打ち切りの申告
 *
 * リポジトリは呼ばれた引数を記録するスタブに差し替える。
 * このテストで使わない口は呼ばれたら落として、取り違えに気付けるようにする。
 */

import { describe, expect, it } from "vitest";
import type { Article, ArticleSummary } from "../domain/article.ts";
import type { Feed } from "../domain/feed.ts";
import type { ArticleRepository, FeedRepository, MarkReadByIdsResult } from "../domain/ports.ts";
import { ArticleId } from "../domain/value-object/article-id.ts";
import { DedupKey } from "../domain/value-object/dedup-key.ts";
import { FeedId } from "../domain/value-object/feed-id.ts";
import { Instant } from "../domain/value-object/instant.ts";
import { Limit } from "../domain/value-object/limit.ts";
import * as reading from "./reading.ts";
import type { Deps } from "./reading.ts";

const NOW = new Date("2026-08-08T12:00:00.000Z");

// id は ULID しか受け付けない（Identifier の不変条件）
const A1 = "01KZJJ4EVDY2EGFK5S2WMMY5WA";
const A2 = "01KZJJ4EVDY2EGFK5S2WMMY5WB";
const MISSING = "01KZJJ4EVDY2EGFK5S2WMMY5ZZ";
const F1 = "01KZJJ4F00FEED000000000001";

function unused(): never {
  throw new Error("このテストでは呼ばれないはず");
}

/**
 * 呼び出し時の引数を記録する箱。
 * `let x: T | null = null` だと代入前の型が never に狭まるので関数で包む。
 */
function recorder<T>(): { set: (v: T) => void; get: () => T | undefined } {
  let held: T | undefined;
  return { set: (v) => (held = v), get: () => held };
}

function summary(id: string): ArticleSummary {
  return {
    id: ArticleId.from(id),
    feedId: FeedId.from("01KZJJ4F00FEED000000000001"),
    feedTitle: "ブログ",
    title: `記事${id}`,
    publishedAt: null,
    fetchedAt: Instant.from(NOW),
    starredAt: null,
  };
}

function article(over: Partial<Article> = {}): Article {
  return {
    ...summary(A1),
    dedupKey: DedupKey.from("g1"),
    url: "https://example.com/1",
    bodyHtml: "<p>本文</p>",
    bodyText: "本文",
    readAt: null,
    ...over,
  };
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

/** 渡された id を全部更新できたことにする */
const markedAll = (ids: readonly ArticleId[]): Promise<MarkReadByIdsResult> =>
  Promise.resolve({ updated: ids.length, notFound: [] });

/** 呼ばれた引数を記録する。渡した口だけ動き、他は落ちる */
function deps(
  articles: Partial<ArticleRepository> = {},
  feeds: Partial<FeedRepository> = {},
): Deps {
  return {
    articles: {
      findUnread: unused,
      search: unused,
      findStarred: unused,
      findById: unused,
      countUnread: unused,
      markRead: unused,
      markReadInFeedBefore: unused,
      setStar: unused,
      recentDedupKeys: unused,
      ...articles,
    },
    feeds: {
      findDue: unused,
      findAll: unused,
      findById: unused,
      findByUrl: unused,
      create: unused,
      saveFetchResult: unused,
      saveStateChange: unused,
      ...feeds,
    },
    clock: { now: () => NOW },
  };
}

// ---------------------------------------------------------------- 一覧

describe("listUnread", () => {
  it("件数を指定しなければ既定値を使う", async () => {
    const got = recorder<Limit>();
    const r = await reading.listUnread(
      deps({
        findUnread: (_f, limit) => {
          got.set(limit);
          return Promise.resolve([]);
        },
      }),
    );
    expect(got.get()?.value).toBe(Limit.DEFAULT);
    expect(r.limit).toBe(Limit.DEFAULT);
  });

  it("上限を超える指定は丸める", async () => {
    const r = await reading.listUnread(deps({ findUnread: () => Promise.resolve([]) }), {
      limit: 10000,
    });
    expect(r.limit).toBe(Limit.MAX);
  });

  it("フィード指定は FeedId にして渡す", async () => {
    const got = recorder<FeedId | null>();
    await reading.listUnread(
      deps({
        findUnread: (f) => {
          got.set(f);
          return Promise.resolve([]);
        },
      }),
      { feedId: F1 },
    );
    expect(got.get()?.value).toBe(F1);
  });

  it("上限ちょうど返ったら打ち切りを申告する", async () => {
    const items = Array.from({ length: 3 }, () => summary(A1));
    const r = await reading.listUnread(deps({ findUnread: () => Promise.resolve(items) }), {
      limit: 3,
    });
    expect(r.truncated).toBe(true);
  });

  it("上限に満たなければ打ち切っていない", async () => {
    const r = await reading.listUnread(deps({ findUnread: () => Promise.resolve([summary(A1)]) }), {
      limit: 3,
    });
    expect(r.truncated).toBe(false);
  });
});

describe("listStarred", () => {
  it("スター一覧も同じ上限規則に従う", async () => {
    const r = await reading.listStarred(deps({ findStarred: () => Promise.resolve([]) }));
    expect(r.limit).toBe(Limit.DEFAULT);
  });
});

// ---------------------------------------------------------------- 検索

describe("searchArticles", () => {
  it("語があれば検索してヒットを返す", async () => {
    const r = await reading.searchArticles(deps({ search: () => Promise.resolve([summary(A1)]) }), {
      query: "Workers",
    });
    expect(r.searched).toBe(true);
    if (!r.searched) return;
    expect(r.page.items).toHaveLength(1);
  });

  it("ヒット0件は「検索した」として返す", async () => {
    const r = await reading.searchArticles(deps({ search: () => Promise.resolve([]) }), {
      query: "みつからない語",
    });
    expect(r.searched).toBe(true);
  });

  it("空文字は検索していないとして返す", async () => {
    // search を渡していないので、呼ばれたら unused が落とす
    const r = await reading.searchArticles(deps(), { query: "" });
    expect(r.searched).toBe(false);
  });

  it("空白のみも検索していない", async () => {
    // MCP の z.string().min(1) は通ってしまうため、ここで止める必要がある
    const r = await reading.searchArticles(deps(), { query: "   " });
    expect(r.searched).toBe(false);
  });

  it("0件と未検索は別物として区別できる", async () => {
    const zero = await reading.searchArticles(deps({ search: () => Promise.resolve([]) }), {
      query: "語",
    });
    const notSearched = await reading.searchArticles(deps(), { query: " " });
    expect(zero.searched).not.toBe(notSearched.searched);
  });
});

// ---------------------------------------------------------------- 本文

describe("getArticle", () => {
  it("本文があれば bodyAvailable が立つ", async () => {
    const r = await reading.getArticle(deps({ findById: () => Promise.resolve(article()) }), A1);
    expect(r.found).toBe(true);
    if (!r.found) return;
    expect(r.bodyAvailable).toBe(true);
  });

  it("要約のみ配信なら bodyAvailable は立たない", async () => {
    const r = await reading.getArticle(
      deps({ findById: () => Promise.resolve(article({ bodyHtml: null })) }),
      A1,
    );
    expect(r.found).toBe(true);
    if (!r.found) return;
    expect(r.bodyAvailable).toBe(false);
  });

  it("見つからなければ id を添えて返す", async () => {
    const r = await reading.getArticle(deps({ findById: () => Promise.resolve(null) }), MISSING);
    expect(r).toEqual({ found: false, id: MISSING });
  });
});

// ---------------------------------------------------------------- 既読

describe("markRead", () => {
  it("重複した id は1回にまとめる", async () => {
    let got: readonly ArticleId[] = [];
    await reading.markRead(
      deps({
        markRead: (ids) => {
          got = ids;
          return markedAll(ids);
        },
      }),
      [A1, A1, A2],
    );
    expect(got.map((i) => i.value)).toEqual([A1, A2]);
  });

  it("空文字と空白のみは黙って捨てる", async () => {
    // エージェントが混ぜてきた1件で全体を失敗させない
    let got: readonly ArticleId[] = [];
    await reading.markRead(
      deps({
        markRead: (ids) => {
          got = ids;
          return markedAll(ids);
        },
      }),
      [A1, "", "   "],
    );
    expect(got.map((i) => i.value)).toEqual([A1]);
  });

  it("有効な id が1つも無ければリポジトリを呼ばない", async () => {
    // markRead を渡していないので、呼ばれたら unused が落とす
    const r = await reading.markRead(deps(), ["", "  "]);
    expect(r).toEqual({ updated: 0, clamped: false, notFound: [] });
  });

  it("id 指定の既読では丸めは起きない", async () => {
    const r = await reading.markRead(deps({ markRead: markedAll }), [A1]);
    expect(r.clamped).toBe(false);
  });

  it("見つからなかった id をそのまま返す", async () => {
    const r = await reading.markRead(
      deps({
        markRead: () =>
          Promise.resolve({ updated: 0, notFound: [ArticleId.from("01KZJJ4EVDY2EGFK5S2WMMY5ZZ")] }),
      }),
      [MISSING],
    );
    expect(r.notFound.map((i) => i.value)).toEqual([MISSING]);
  });
});

describe("markReadInFeed", () => {
  it("時点・フィード・現在時刻をリポジトリへ渡す", async () => {
    let args: { feedId: string; before: string; at: string } | null = null;
    await reading.markReadInFeed(
      deps({
        markReadInFeedBefore: (feedId, before, at) => {
          args = { feedId: feedId.value, before: before.value, at: at.value };
          return Promise.resolve(3);
        },
      }),
      { feedId: F1, before: "2026-08-08T11:00:00.000Z" },
    );
    expect(args).toEqual({
      feedId: F1,
      before: "2026-08-08T11:00:00.000Z",
      at: NOW.toISOString(),
    });
  });

  it("未来の時点は現在時刻に丸め、丸めたことを申告する", async () => {
    let before = "";
    const r = await reading.markReadInFeed(
      deps({
        markReadInFeedBefore: (_f, b) => {
          before = b.value;
          return Promise.resolve(0);
        },
      }),
      { feedId: F1, before: "9999-12-31T00:00:00Z" },
    );
    expect(before).toBe(NOW.toISOString());
    expect(r.clamped).toBe(true);
  });

  it("過去の時点は丸めない", async () => {
    const r = await reading.markReadInFeed(
      deps({ markReadInFeedBefore: () => Promise.resolve(0) }),
      { feedId: F1, before: "2026-08-08T11:00:00.000Z" },
    );
    expect(r.clamped).toBe(false);
  });

  it("更新件数を返す", async () => {
    const r = await reading.markReadInFeed(
      deps({ markReadInFeedBefore: () => Promise.resolve(7) }),
      { feedId: F1, before: "2026-08-08T11:00:00.000Z" },
    );
    expect(r.updated).toBe(7);
  });
});

// ---------------------------------------------------------------- スター

describe("setStar", () => {
  it("付けるときは現在時刻を渡す", async () => {
    const at = recorder<Instant | null>();
    await reading.setStar(
      deps({
        setStar: (_id, v) => {
          at.set(v);
          return Promise.resolve(true);
        },
      }),
      A1,
      true,
    );
    expect(at.get()?.value).toBe(NOW.toISOString());
  });

  it("外すときは null を渡す", async () => {
    const at = recorder<Instant | null>();
    await reading.setStar(
      deps({
        setStar: (_id, v) => {
          at.set(v);
          return Promise.resolve(true);
        },
      }),
      A1,
      false,
    );
    expect(at.get()).toBeNull();
  });

  it("対象が無ければ found: false", async () => {
    const r = await reading.setStar(deps({ setStar: () => Promise.resolve(false) }), MISSING, true);
    expect(r).toEqual({ found: false, id: MISSING });
  });
});

describe("toggleStar", () => {
  it("未スターなら付ける", async () => {
    const at = recorder<Instant | null>();
    const r = await reading.toggleStar(
      deps({
        findById: () => Promise.resolve(article({ starredAt: null })),
        setStar: (_id, v) => {
          at.set(v);
          return Promise.resolve(true);
        },
      }),
      A1,
    );
    expect(at.get()).not.toBeNull();
    expect(r).toEqual({ found: true, id: A1, starred: true });
  });

  it("スター済みなら外す", async () => {
    const at = recorder<Instant | null>();
    const r = await reading.toggleStar(
      deps({
        findById: () => Promise.resolve(article({ starredAt: Instant.from(NOW) })),
        setStar: (_id, v) => {
          at.set(v);
          return Promise.resolve(true);
        },
      }),
      A1,
    );
    expect(at.get()).toBeNull();
    expect(r).toEqual({ found: true, id: A1, starred: false });
  });

  it("記事が無ければ更新を試みない", async () => {
    // setStar を渡していないので、呼ばれたら unused が落とす
    const r = await reading.toggleStar(deps({ findById: () => Promise.resolve(null) }), MISSING);
    expect(r).toEqual({ found: false, id: MISSING });
  });
});

// ---------------------------------------------------------------- 点検

describe("countUnread", () => {
  it("リポジトリの件数をそのまま返す", async () => {
    expect(await reading.countUnread(deps({ countUnread: () => Promise.resolve(42) }))).toBe(42);
  });
});

describe("inspectHealth", () => {
  it("全フィードと現在時刻で判定する", async () => {
    const h = await reading.inspectHealth(deps({}, { findAll: () => Promise.resolve([feed()]) }));
    expect(h.status).toBe("ok");
    expect(h.hoursSinceLastSuccess).toBe(0);
  });

  it("無効なフィードがあれば degraded として伝わる", async () => {
    const h = await reading.inspectHealth(
      deps({}, { findAll: () => Promise.resolve([feed({ enabled: false })]) }),
    );
    expect(h.status).toBe("degraded");
  });
});

describe("listFeeds", () => {
  it("フィードをそのまま返す", async () => {
    const r = await reading.listFeeds(deps({}, { findAll: () => Promise.resolve([feed()]) }));
    expect(r).toHaveLength(1);
  });
});
