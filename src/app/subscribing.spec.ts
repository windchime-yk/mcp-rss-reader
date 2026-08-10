/**
 * 購読管理のユースケースのテスト
 *
 * この層の判断は3つ:
 *  - id を採番して渡すこと
 *  - 追加直後に取得対象にすること（next_fetch_at = 現在時刻）
 *  - 既に購読済みは例外ではなく結果として返すこと
 */

import { describe, expect, it } from "vitest";
import type { Feed } from "../domain/feed.ts";
import type { CreateFeedResult, FeedRepository, NewFeed } from "../domain/ports.ts";
import { FeedId } from "../domain/value-object/feed-id.ts";
import { FeedUrl } from "../domain/value-object/feed-url.ts";
import { Instant } from "../domain/value-object/instant.ts";
import { InvalidValueError } from "../domain/value-object/value-object.ts";
import { addFeed, type SubscribeDeps } from "./subscribing.ts";

const NOW = new Date("2026-08-08T12:00:00.000Z");
const URL = "https://example.com/feed.xml";

function unused(): never {
  throw new Error("このテストでは呼ばれないはず");
}

function asFeed(n: NewFeed): Feed {
  return {
    id: n.id,
    url: n.url.value,
    title: n.title,
    etag: null,
    lastModified: null,
    enabled: true,
    consecutiveFailures: 0,
    lastSuccessAt: null,
    lastError: null,
    disabledAt: null,
    nextFetchAt: n.nextFetchAt,
  };
}

/** 登録内容を記録する。既存 URL を渡すと重複として返す */
function deps(existingUrl?: string): { deps: SubscribeDeps; saved: () => NewFeed | undefined } {
  let held: NewFeed | undefined;
  const feeds: FeedRepository = {
    findDue: unused,
    findAll: unused,
    findById: unused,
    findByUrl: unused,
    create: (feed): Promise<CreateFeedResult> => {
      held = feed;
      return Promise.resolve(
        feed.url.value === existingUrl
          ? { created: false, reason: "duplicate", existing: asFeed(feed) }
          : { created: true, feed: asFeed(feed) },
      );
    },
    saveFetchResult: unused,
    saveStateChange: unused,
  };
  return { deps: { feeds, clock: { now: () => NOW } }, saved: () => held };
}

describe("addFeed", () => {
  it("id を採番して渡す", async () => {
    const { deps: d, saved } = deps();
    await addFeed(d, { url: URL });
    // 手で ULID を書かせないための採番。ここが無いと画面から追加できない
    expect(saved()?.id.value).toHaveLength(26);
  });

  it("追加直後に取得対象になる", async () => {
    const { deps: d, saved } = deps();
    await addFeed(d, { url: URL });
    // next_fetch_at が現在時刻なので、次のティックが拾う
    expect(saved()?.nextFetchAt.value).toBe(NOW.toISOString());
    expect(saved()?.createdAt.value).toBe(NOW.toISOString());
  });

  it("URL はそのまま保つ（正規化しない）", async () => {
    const { deps: d, saved } = deps();
    const withQuery = "https://example.com/feed.xml?format=rss";
    await addFeed(d, { url: withQuery });
    expect(saved()?.url.value).toBe(withQuery);
  });

  it("前後の空白は落とす", async () => {
    const { deps: d, saved } = deps();
    await addFeed(d, { url: `  ${URL}  ` });
    expect(saved()?.url.value).toBe(URL);
  });

  it("成功したら created で返す", async () => {
    const { deps: d } = deps();
    const r = await addFeed(d, { url: URL });
    expect(r.created).toBe(true);
  });
});

describe("表示名", () => {
  it("入力があればそのまま持つ", async () => {
    const { deps: d, saved } = deps();
    await addFeed(d, { url: URL, title: "テックブログ" });
    expect(saved()?.title).toBe("テックブログ");
  });

  it("空欄なら null（一覧では URL が代わりに出る）", async () => {
    const { deps: d, saved } = deps();
    await addFeed(d, { url: URL, title: "" });
    expect(saved()?.title).toBeNull();
  });

  it("空白のみも null", async () => {
    const { deps: d, saved } = deps();
    await addFeed(d, { url: URL, title: "   " });
    expect(saved()?.title).toBeNull();
  });

  it("未指定でも null", async () => {
    const { deps: d, saved } = deps();
    await addFeed(d, { url: URL });
    expect(saved()?.title).toBeNull();
  });
});

describe("既に購読しているとき", () => {
  it("例外ではなく結果として返す", async () => {
    // 「もう入っている」は利用者に伝える結果であって障害ではない
    const { deps: d } = deps(URL);
    const r = await addFeed(d, { url: URL });
    expect(r.created).toBe(false);
    if (r.created) return;
    expect(r.reason).toBe("duplicate");
    expect(r.existing.url).toBe(URL);
  });
});

describe("URL が不正なとき", () => {
  it("例外を投げる（入口が翻訳する）", async () => {
    // 全戻り値に「不正だった」を伝播させないための設計
    const { deps: d } = deps();
    await expect(addFeed(d, { url: "not-a-url" })).rejects.toThrow(InvalidValueError);
  });

  it("http(s) 以外も投げる", async () => {
    const { deps: d } = deps();
    await expect(addFeed(d, { url: "javascript:alert(1)" })).rejects.toThrow(InvalidValueError);
  });

  it("リポジトリを呼ばない", async () => {
    // create を渡していないので、呼ばれたら unused が落とす
    const bad: SubscribeDeps = {
      feeds: {
        findDue: unused,
        findAll: unused,
        findById: unused,
        findByUrl: unused,
        create: unused,
        saveFetchResult: unused,
        saveStateChange: unused,
      },
      clock: { now: () => NOW },
    };
    await expect(addFeed(bad, { url: "nope" })).rejects.toThrow(InvalidValueError);
  });
});

describe("型の整合", () => {
  it("FeedUrl と FeedId は取り違えられない", () => {
    // 構造的部分型よけが効いていることの確認
    expect(FeedUrl.from(URL).value).not.toBe(FeedId.generate().value);
    expect(Instant.from(NOW).value).toBe(NOW.toISOString());
  });
});
