/**
 * 取得ユースケース（Cron から呼ばれる）
 *
 * 流れ:
 *   1. 期限が来たフィードを取る
 *   2. 直近の dedup_key を渡して取得（fetcher が HTTP・文字コード・パースを担う）
 *   3. 取得結果からドメインが次の状態を決める
 *   4. 記事の投入とフィード状態の更新を1単位で保存する
 *
 * 1起動1フィードに絞っているのは、無料プランの Cron が CPU time 10ms のため。
 * fetch の待ち時間は CPU に含まれないが、デコードとパースは丸ごと乗る。
 */

import {
  nextFeedState,
  type FetchOutcome,
  type FetchPolicy,
  DEFAULT_POLICY,
} from "../domain/feed.ts";
import type {
  ArticleRepository,
  Clock,
  FeedFetcher,
  FeedRepository,
  FetchDiagnostics,
} from "../domain/ports.ts";
import { Instant } from "../domain/value-object/instant.ts";

export interface RefreshDeps {
  feeds: FeedRepository;
  articles: ArticleRepository;
  fetcher: FeedFetcher;
  clock: Clock;
  policy?: FetchPolicy;
}

/** 早期打ち切りの照合に渡す dedup_key の件数 */
const RECENT_KEYS = 100;

export interface RefreshReport {
  feedUrl: string;
  outcome: FetchOutcome["kind"];
  newItems: number;
  justDisabled: boolean;
  /** 失敗の理由。成功なら null */
  error: string | null;
  diagnostics?: FetchDiagnostics;
}

export async function refreshDueFeeds(d: RefreshDeps, perTick: number): Promise<RefreshReport[]> {
  const policy = d.policy ?? DEFAULT_POLICY;
  const now = d.clock.now();
  const due = await d.feeds.findDue(Instant.from(now), perTick);
  const reports: RefreshReport[] = [];

  for (const feed of due) {
    const knownKeys = await d.articles.recentDedupKeys(feed.id, RECENT_KEYS);
    const fetched = await d.fetcher.fetch(feed, knownKeys);

    // fetcher の結果をドメインの語彙に翻訳する
    const outcome: FetchOutcome =
      fetched.kind === "updated"
        ? { kind: "updated", etag: fetched.etag, lastModified: fetched.lastModified }
        : fetched.kind === "notModified"
          ? { kind: "notModified" }
          : fetched.kind === "httpError"
            ? { kind: "httpError", status: fetched.status }
            : fetched.kind === "parseError"
              ? { kind: "parseError", message: fetched.message }
              : { kind: "networkError", message: fetched.message };

    const change = nextFeedState(feed, outcome, d.clock.now(), policy);

    if (fetched.kind === "updated") {
      await d.feeds.saveFetchResult(feed.id, fetched.articles, change, Instant.from(d.clock.now()));
    } else {
      await d.feeds.saveStateChange(feed.id, change);
    }

    reports.push({
      feedUrl: feed.url,
      outcome: outcome.kind,
      newItems: fetched.kind === "updated" ? fetched.articles.length : 0,
      justDisabled: change.justDisabled,
      error: change.lastError,
      diagnostics: fetched.kind === "updated" ? fetched.diagnostics : undefined,
    });
  }

  return reports;
}
