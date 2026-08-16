/**
 * Worker エントリポイント
 *
 * 入口を2つに分ける:
 *   /mcp  -> エージェント向け。Cloudflare Access の Service Auth で保護する
 *   その他 -> 人間向け Web UI。Cloudflare Access の対話ログインを前段に置く
 *
 * どちらも Access が Worker より手前で弾くので、この層に認証コードは持たない。
 * 裏を返すと、ダッシュボードの設定がそのまま防御の全てになる。
 * /mcp が Bypass のままだと全記事を誰でも読み書きできるので、
 * デプロイ前に Service Auth ポリシーが載っていることを必ず確かめること
 * （手順と疎通コマンドは docs/SPEC.md の「権限・認証」にある）。
 */

import { createMcpHandler } from "@modelcontextprotocol/server";
import { Hono } from "hono";
import { createServer } from "./adapters/mcp.ts";
import { handleScheduled } from "./adapters/scheduled.ts";
import web from "./adapters/web/routes.tsx";

const app = new Hono<{ Bindings: Env }>();

app.all("/mcp", (c) => {
  // ファクトリを渡す。リクエストごとに env を閉じ込めたサーバを作る。
  // 戻りは Web 標準の face を持つハンドラなので、Request をそのまま渡せる
  const handler = createMcpHandler(() => createServer(c.env));
  return handler.fetch(c.req.raw);
});

// 人間向け Web UI。Cloudflare Access を前段に置く前提
app.route("/", web);

export default {
  fetch: app.fetch,

  // waitUntil ではなく await する。waitUntil に渡すとハンドラが即座に
  // return してしまい、取得の失敗が Cloudflare 側の実行結果に反映されない
  async scheduled(_controller: ScheduledController, env: Env) {
    await handleScheduled(env);
  },
} satisfies ExportedHandler<Env>;
