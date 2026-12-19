/**
 * Worker エントリポイント
 *
 * 全体を Cloudflare Access の内側に置く。入口は2つ:
 *   /mcp  -> エージェント向け。Access のマネージド OAuth で認可する
 *   その他 -> 人間向け Web UI。Access の対話ログインで守る
 *
 * OAuth は Access のマネージド OAuth に任せる。Claude のようなブラウザを持たない
 * クライアントには Access が 401 + WWW-Authenticate を返し、ディスカバリ・
 * クライアント登録・ログイン・トークン発行まで Access が受け持つ。
 * Worker に届くのは Access を通ったリクエストだけで、Access は不透明なトークンを
 * 本人の情報に解決し、Cf-Access-Jwt-Assertion を付けて転送してくる。
 *
 * /mcp ではその JWT を Worker でも検証する（Cloudflare のドキュメントが
 * MCP サーバーに求めている）。Access の設定ミスで素通りしても閉じるため。
 */

import { createMcpHandler } from "@modelcontextprotocol/server";
import { Hono } from "hono";
import { verifyAccessJwt } from "./adapters/access-jwt.ts";
import { createServer } from "./adapters/mcp.ts";
import { handleScheduled } from "./adapters/scheduled.ts";
import web from "./adapters/web/routes.tsx";

const app = new Hono<{ Bindings: Env }>();

app.all("/mcp", async (c) => {
  if (!c.env.ACCESS_TEAM_DOMAIN || !c.env.ACCESS_AUD) {
    console.error("ACCESS_TEAM_DOMAIN / ACCESS_AUD が未設定のため /mcp を閉じている");
    return c.text("Server misconfigured", 500);
  }

  const identity = await verifyAccessJwt(c.req.header("cf-access-jwt-assertion"), {
    teamDomain: c.env.ACCESS_TEAM_DOMAIN,
    aud: c.env.ACCESS_AUD,
  });
  if (!identity) {
    // ここに来るのは Access を通らなかったリクエストだけ。正規の経路では
    // Access 自身が 401 + WWW-Authenticate を返すので、Worker は真似しない
    return c.text("Forbidden", 403);
  }

  // ファクトリを渡す。リクエストごとに env を閉じ込めたサーバを作る。
  // 戻りは Web 標準の face を持つハンドラなので、Request をそのまま渡せる
  const handler = createMcpHandler(() => createServer(c.env));
  return handler.fetch(c.req.raw);
});

// 人間向け Web UI
app.route("/", web);

export default {
  fetch: app.fetch,

  // waitUntil ではなく await する。waitUntil に渡すとハンドラが即座に
  // return してしまい、取得の失敗が Cloudflare 側の実行結果に反映されない
  async scheduled(_controller: ScheduledController, env: Env) {
    await handleScheduled(env);
  },
} satisfies ExportedHandler<Env>;
