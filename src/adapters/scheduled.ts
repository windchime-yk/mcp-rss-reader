/**
 * Cron アダプタ
 *
 * ユースケースを呼んで、結果をログに出すだけ。
 * 取得の順序も失敗ポリシーもここには無い（app/refreshing.ts と domain/feed.ts）。
 *
 * ログは計測用。見るべきは diagnostics.cpuMs（decode + parse + strip）で、
 * これが無料プランの上限 10ms に対する消費になる。
 * fetchMs は本文の受信待ちなので CPU time には含まれない。
 * 327KB のフィードで fetchMs が 492ms になった実例があるが、
 * これは CPU の問題ではない。混同すると判断を誤る。
 *
 * 計測が済んだら削るか、レベルを下げること。
 */

import { refreshDueFeeds } from "../app/refreshing.ts";
import { refreshDeps } from "../infra/container.ts";

/** CPU time の上限（無料プランの Cron）。超えたら本番では落とされる */
const CPU_BUDGET_MS = 10;

export async function handleScheduled(env: Env): Promise<void> {
  const perTick = Number(env.FEEDS_PER_TICK ?? "1");

  let reports;
  try {
    reports = await refreshDueFeeds(refreshDeps(env), perTick);
  } catch (e) {
    // 落ちること自体は設計の一部。next_fetch_at が進んでいないので
    // 次のティックが自然に拾う（Cron に自動リトライは無い）。
    //
    // ただし理由を残さないと、保存データの破損などで毎分黙って
    // 落ち続ける状態に気付けない。ログに出したうえで投げ直し、
    // Cloudflare 側の実行結果も失敗として記録させる。
    console.error("取得に失敗しました:", e instanceof Error ? e.stack : e);
    throw e;
  }

  // 対象なしの空振りは何も出さない。大半の起動はこれ
  for (const r of reports) {
    console.log(JSON.stringify(r));
    if (r.justDisabled) {
      console.warn(`フィードを無効化しました: ${r.feedUrl}`);
    }
    // 本番では落とされる水準。ローカルは上限が効かないので気付けない
    const cpuMs = r.diagnostics?.cpuMs;
    if (typeof cpuMs === "number" && cpuMs > CPU_BUDGET_MS) {
      console.warn(`CPU time が予算を超えました: ${cpuMs}ms > ${CPU_BUDGET_MS}ms（${r.feedUrl}）`);
    }
  }
}
