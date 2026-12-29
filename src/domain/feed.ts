/**
 * フィードのドメイン
 *
 * 取得結果からフィードの次の状態を決める規則を、純粋関数として置く。
 * DB も fetch も知らないので、単体で検証できる。
 *
 * ここが最も規則の密度が高い場所:
 *  - 404 は恒久的、503 やタイムアウトは一時的。重みを変える
 *  - 閾値を超えたら無効化する
 *  - 失敗中はバックオフし、無効化後は長い間隔で再試行する
 *  - 304 は失敗ではない
 */

import type { FeedId } from "./value-object/feed-id.ts";
import { Instant } from "./value-object/instant.ts";

export interface Feed {
  readonly id: FeedId;
  readonly url: string;
  readonly title: string | null;
  readonly etag: string | null;
  readonly lastModified: string | null;
  readonly enabled: boolean;
  readonly consecutiveFailures: number;
  readonly lastSuccessAt: Instant | null;
  readonly lastError: string | null;
  readonly disabledAt: Instant | null;
  readonly nextFetchAt: Instant;
}

/** 取得の結末。infra 層がこの形に翻訳して domain に渡す。 */
export type FetchOutcome =
  | { kind: "updated"; etag: string | null; lastModified: string | null }
  | { kind: "notModified" }
  | { kind: "httpError"; status: number }
  | { kind: "networkError"; message: string }
  | { kind: "parseError"; message: string };

/** フィード状態の更新指示。永続化は repository の仕事。 */
export interface FeedStateChange {
  readonly consecutiveFailures: number;
  readonly enabled: boolean;
  readonly disabledAt: Instant | null;
  readonly lastSuccessAt: Instant | null;
  readonly lastError: string | null;
  readonly nextFetchAt: Instant;
  readonly etag: string | null;
  readonly lastModified: string | null;
  /** 今回の呼び出しで無効化に至ったか（通知や表示の判断に使う） */
  readonly justDisabled: boolean;
}

export interface FetchPolicy {
  /** 通常時の取得間隔（分） */
  readonly intervalMinutes: number;
  /** 404 / 410 の失敗重み。恒久的なので重い */
  readonly permanentWeight: number;
  /** 一時的な失敗の重み */
  readonly transientWeight: number;
  /** この値に達したらフィードを無効化する */
  readonly disableThreshold: number;
  /** 無効化後に再試行するまでの日数 */
  readonly disabledRetryDays: number;
  /** バックオフの上限（分） */
  readonly maxBackoffMinutes: number;
}

export const DEFAULT_POLICY: FetchPolicy = {
  intervalMinutes: 45,
  permanentWeight: 3,
  transientWeight: 1,
  disableThreshold: 10,
  disabledRetryDays: 7,
  maxBackoffMinutes: 24 * 60,
};

function after(now: Date, minutes: number): Instant {
  return Instant.from(now).plusMinutes(minutes);
}

/** 失敗回数に応じた再試行間隔。2^n × 30分、上限あり。 */
function backoffMinutes(failures: number, policy: FetchPolicy): number {
  const raw = Math.pow(2, Math.max(0, failures)) * 30;
  return Math.min(Math.max(raw, policy.intervalMinutes), policy.maxBackoffMinutes);
}

function weightOf(outcome: FetchOutcome, policy: FetchPolicy): number {
  switch (outcome.kind) {
    case "httpError":
      // 404 / 410 はフィードが消えている。恒久的として重く数える
      return outcome.status === 404 || outcome.status === 410
        ? policy.permanentWeight
        : policy.transientWeight;
    case "networkError":
    case "parseError":
      return policy.transientWeight;
    default:
      return 0;
  }
}

function describe(outcome: FetchOutcome): string {
  switch (outcome.kind) {
    case "httpError":
      return `HTTP ${outcome.status}`;
    case "networkError":
      return outcome.message;
    case "parseError":
      return `パースに失敗: ${outcome.message}`;
    default:
      return "";
  }
}

/**
 * 取得結果からフィードの次の状態を決める。
 *
 * この関数は副作用を持たない。呼び出し側が結果を永続化する。
 */
export function nextFeedState(
  feed: Feed,
  outcome: FetchOutcome,
  now: Date,
  policy: FetchPolicy = DEFAULT_POLICY,
): FeedStateChange {
  // 成功（304 を含む）。304 は失敗ではないので回数をリセットする
  if (outcome.kind === "updated" || outcome.kind === "notModified") {
    return {
      consecutiveFailures: 0,
      enabled: true,
      disabledAt: null,
      lastSuccessAt: Instant.from(now),
      lastError: null,
      nextFetchAt: after(now, policy.intervalMinutes),
      etag: outcome.kind === "updated" ? outcome.etag : feed.etag,
      lastModified: outcome.kind === "updated" ? outcome.lastModified : feed.lastModified,
      justDisabled: false,
    };
  }

  const failures = feed.consecutiveFailures + weightOf(outcome, policy);
  const shouldDisable = failures >= policy.disableThreshold;
  const justDisabled = shouldDisable && feed.enabled;

  return {
    consecutiveFailures: failures,
    enabled: !shouldDisable,
    disabledAt: shouldDisable ? (feed.disabledAt ?? Instant.from(now)) : null,
    lastSuccessAt: feed.lastSuccessAt,
    lastError: describe(outcome).slice(0, 500),
    nextFetchAt: shouldDisable
      ? after(now, policy.disabledRetryDays * 24 * 60)
      : after(now, backoffMinutes(failures, policy)),
    etag: feed.etag,
    lastModified: feed.lastModified,
    justDisabled,
  };
}

// ---------------------------------------------------------------- 取得状況

export type HealthStatus = "ok" | "degraded" | "stale";

export interface Health {
  readonly status: HealthStatus;
  readonly note?: string;
  readonly hoursSinceLastSuccess: number | null;
  readonly disabled: readonly Feed[];
  readonly failing: readonly Feed[];
}

/** 全フィードの最終成功がこれより古ければ、取得系が止まっている疑い */
export const STALE_HOURS = 6;

/**
 * 取得状況の判定。
 *
 * 個々のフィードの失敗だけでなく「全部の最終成功が古い」を見ることで、
 * Cron ごと止まった場合も検知できる。自分で自分の停止を能動的には
 * 報告できないが、聞かれたときには答えられる。
 */
export function assessHealth(feeds: readonly Feed[], now: Date): Health {
  const disabled = feeds.filter((f) => !f.enabled);
  const failing = feeds.filter((f) => f.enabled && f.consecutiveFailures > 0);

  // 時点の比較も経過時間の計算も Instant が持っている。
  // ここで epoch に落として素の算術をすると規則が二重になる
  const newest = feeds
    .map((f) => f.lastSuccessAt)
    .filter((s): s is Instant => s !== null)
    .reduce<Instant | null>(
      (latest, s) => (latest === null || latest.isBefore(s) ? s : latest),
      null,
    );

  const hours = newest === null ? null : newest.hoursUntil(Instant.from(now));
  const stale = feeds.length > 0 && (hours === null || hours > STALE_HOURS);

  return {
    status: stale ? "stale" : disabled.length > 0 ? "degraded" : "ok",
    note: stale
      ? `${hours === null ? "どのフィードも一度も取得に成功していない" : `全フィードの最終取得が${hours.toFixed(1)}時間前`}。取得が止まっている可能性がある`
      : undefined,
    hoursSinceLastSuccess: hours === null ? null : Number(hours.toFixed(1)),
    disabled,
    failing,
  };
}
