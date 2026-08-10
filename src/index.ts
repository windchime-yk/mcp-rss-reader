/**
 * Worker エントリポイント
 *
 * 入口を2つに分ける:
 *   /mcp  -> エージェント向け。静的 Bearer トークンで保護する
 *   その他 -> 人間向け Web UI。Cloudflare Access を前段に置く
 *
 * /mcp に Access を掛けないのは、Claude が Anthropic のクラウド基盤から
 * 接続するためブラウザセッションが無く、Access の対話ログインを
 * 完了できないため。Access は Worker より手前で弾くので、
 * 401 + WWW-Authenticate による準拠フローも塞がれる。
 */

import { createMcpHandler } from "@modelcontextprotocol/server";
import { Hono } from "hono";
import { createServer } from "./adapters/mcp.ts";
import { handleScheduled } from "./adapters/scheduled.ts";
import web from "./adapters/web/routes.tsx";

const app = new Hono<{ Bindings: Env }>();

/** タイミング攻撃を避けるための定数時間比較。 */
function timingSafeEqual(a: string, b: string): boolean {
  const ab = new TextEncoder().encode(a);
  const bb = new TextEncoder().encode(b);
  // 長さが違っても早期 return しない
  let diff = ab.length ^ bb.length;
  const len = Math.max(ab.length, bb.length);
  for (let i = 0; i < len; i++) {
    diff |= (ab[i] ?? 0) ^ (bb[i] ?? 0);
  }
  return diff === 0;
}

app.all("/mcp", async (c) => {
  const expected = c.env.MCP_TOKEN;
  if (!expected) {
    console.error("MCP_TOKEN が未設定。wrangler secret put MCP_TOKEN を実行すること");
    return c.text("Server misconfigured", 500);
  }

  const auth = c.req.header("authorization") ?? "";
  const token = auth.startsWith("Bearer ") ? auth.slice(7) : "";

  if (!timingSafeEqual(token, expected)) {
    // WWW-Authenticate を付けるのは、将来 OAuth へ移る余地を残すため。
    // 準拠クライアントはこのヘッダを見て再試行の仕方を決める。
    return new Response("Unauthorized", {
      status: 401,
      headers: { "WWW-Authenticate": 'Bearer realm="mcp-rss-reader"' },
    });
  }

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
