import { bindings, defineConfig, triggers } from "cf/config";

/**
 * Worker の設定（Cloudflare CLI `cf` が読む）
 *
 * D1 のマイグレーションは `migrations/` に置く。`cf d1 migrations apply` の
 * 既定値（`--dir ./migrations`）と同じなので、ここには書かない。
 *
 * Secrets は無い。/mcp の認可は Cloudflare Access のマネージド OAuth が持つので、
 * Worker 側にトークンを置かない。Access の設定はダッシュボード側にあり、
 * このリポジトリには残らない（docs/SPEC.md の「権限・認証」を見ること）。
 */
export default defineConfig({
  worker: {
    name: "mcp-rss-reader",
    compatibilityDate: "2026-08-01",
    // htmlparser2 が node: 系を参照する可能性があるため有効化。
    // 不要と分かったら外してよい（バンドルが小さくなる）
    compatibilityFlags: ["nodejs_compat"],
    entrypoint: "src/index.ts",
    // workers.dev を開けたままにすると Access を回避できるので閉じる。
    // 入口はカスタムドメインに固定する（docs/SPEC.md「権限・認証」）
    workersDev: false,
    domains: ["rss.whyk.dev"],
    // CPU time をダッシュボードで見るため、また `cf observability tail` に必須
    observability: {
      enabled: true,
    },
    triggers: [
      // 毎分1回。1起動あたり FEEDS_PER_TICK 件のフィードだけ処理する
      triggers.scheduled({
        schedule: "* * * * *",
      }),
    ],
    env: {
      // /mcp で Cloudflare Access の JWT を検証するための値。空なら /mcp は閉じる
      // チームドメイン（xxx.cloudflareaccess.com）: Zero Trust → Settings → Team name and domain
      ACCESS_TEAM_DOMAIN: bindings.text("whyk7760.cloudflareaccess.com"),
      // Access アプリの AUD タグ: Zero Trust → Access controls → Applications → 該当アプリの Edit → Additional settings
      ACCESS_AUD: bindings.text("c3935cfe88a0931a456e77a7760150576c520e31f834d05a09021c4a4f218ac9"),
      // 取得間隔（分）。next_fetch_at の基準
      FETCH_INTERVAL_MIN: bindings.text("45"),
      // 1回の Cron で処理するフィード数。CPU time 次第で調整
      FEEDS_PER_TICK: bindings.text("1"),
      DB: bindings.d1({
        name: "mcp-rss-reader",
        id: "08e1f7a4-46db-40d3-9294-cd4072506db4",
      }),
    },
  },
});
