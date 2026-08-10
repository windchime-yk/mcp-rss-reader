/**
 * wrangler が生成する Env の補完。
 *
 * worker-configuration.d.ts は wrangler.jsonc から作られるので、
 * Secrets（wrangler secret put で入れる値）は載ってこない。
 * ここで宣言マージして型に足す。
 *
 * このファイルは import / export を持たないグローバルスクリプトであること。
 * モジュールにすると宣言マージが効かなくなる。
 */

interface Env {
  /** /mcp の Bearer トークン。`wrangler secret put MCP_TOKEN` で設定する */
  MCP_TOKEN: string;
}
