/**
 * Cron アダプタ
 *
 * ユースケースを呼んで、見るべき結果だけをログに出す。
 * 取得の順序も失敗ポリシーもここには無い（app/refreshing.ts と domain/feed.ts）。
 *
 * 所要時間は出さない。本番の Workers では計算中に時計が進まず、
 * 自分で測ると常に 0 になる。CPU time は Workers Logs の
 * cpuTimeMs で見る（docs/SPEC.md「CPU time の実測」）。
 */

import { refreshDueFeeds, type RefreshReport } from "../app/refreshing.ts";
import { refreshDeps } from "../infra/container.ts";

/**
 * 結果をどのレベルで残すか。null なら残さない。
 *
 * 大半の取得は「変更なし」か「新着ゼロ」で、毎回出すと
 * 見るべき行が埋もれる。
 */
export function logLevelOf(r: RefreshReport): "warn" | "info" | null {
  if (r.error !== null) return "warn";
  // 取得は成功扱いでも、文字化けか取りこぼしの疑いがある
  if (r.diagnostics?.encodingFellBack || (r.diagnostics?.skipped ?? 0) > 0) return "warn";
  return r.newItems > 0 ? "info" : null;
}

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

  for (const r of reports) {
    const level = logLevelOf(r);
    if (level !== null) console[level](JSON.stringify(r));
    if (r.justDisabled) {
      console.warn(`フィードを無効化しました: ${r.feedUrl}`);
    }
  }
}
