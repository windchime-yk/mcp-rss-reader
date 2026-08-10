/**
 * Cron アダプタ
 *
 * ユースケースを呼んで、結果をログに出すだけ。
 * 取得の順序も失敗ポリシーもここには無い（app/refreshing.ts と domain/feed.ts）。
 *
 * ログは Phase 1 の計測用。
 * decodeMs + parseMs がおおよその CPU time の目安になる
 * （fetch と D1 の待ち時間は CPU time に含まれない）。
 * 計測が済んだら削るか、レベルを下げること。
 */

import { refreshDueFeeds } from "../app/refreshing.ts";
import { refreshDeps } from "../infra/container.ts";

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
  }
}
