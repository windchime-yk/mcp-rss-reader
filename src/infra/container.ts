/**
 * 依存の組み立て。
 *
 * DI コンテナは入れない。この規模では関数1つで足りる。
 */

import type { Deps } from "../app/reading.ts";
import type { RefreshDeps } from "../app/refreshing.ts";
import type { SubscribeDeps } from "../app/subscribing.ts";
import { DEFAULT_POLICY, type FetchPolicy } from "../domain/feed.ts";
import { createArticleRepository, createFeedRepository } from "./d1-repositories.ts";
import { createFeedFetcher } from "./feed-fetcher.ts";
import { systemClock } from "./clock.ts";

/**
 * 取得間隔（分）を vars から取り出して取得ポリシーを組む。
 *
 * vars は文字列で来る。未設定・数値でない・1未満は既定値に倒す。
 * 設定ミスで取得が止まる、あるいは毎分叩きに行くよりは、
 * 既定に戻して動き続けるほうが害が小さいため。例外にはしない。
 */
export function resolveFetchPolicy(intervalMinutes: string | undefined): FetchPolicy {
  const n = Number(intervalMinutes);
  if (!Number.isFinite(n) || n < 1) return DEFAULT_POLICY;
  return { ...DEFAULT_POLICY, intervalMinutes: Math.trunc(n) };
}

export function readingDeps(env: Env): Deps {
  return {
    articles: createArticleRepository(env.DB),
    feeds: createFeedRepository(env.DB),
    clock: systemClock,
  };
}

export function subscribeDeps(env: Env): SubscribeDeps {
  return {
    feeds: createFeedRepository(env.DB),
    clock: systemClock,
  };
}

export function refreshDeps(env: Env): RefreshDeps {
  return {
    articles: createArticleRepository(env.DB),
    feeds: createFeedRepository(env.DB),
    fetcher: createFeedFetcher(),
    clock: systemClock,
    policy: resolveFetchPolicy(env.FETCH_INTERVAL_MIN),
  };
}
