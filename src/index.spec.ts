/**
 * /mcp の入口のテスト
 *
 * OAuth は Access のマネージド OAuth が受け持ち、Worker に届くのは
 * Access を通ったリクエストだけ（Cf-Access-Jwt-Assertion 付き）。
 * ここでは Access を素通りしたリクエストを閉じられるか、
 * 正しい JWT なら MCP まで届くかを確かめる。JWT 検証そのものの細かい分岐は
 * adapters/access-jwt.spec.ts が押さえている。
 */

import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";
import worker from "./index.ts";

const TEAM = "team.cloudflareaccess.com";
const AUD = "aud-tag";

function b64url(data: Uint8Array | string): string {
  const bytes = typeof data === "string" ? new TextEncoder().encode(data) : data;
  return btoa(String.fromCharCode(...bytes))
    .replace(/\+/g, "-")
    .replace(/\//g, "_")
    .replace(/=+$/, "");
}

let jwt: string;

/** Access が付けるのと同じ形の JWT を作り、公開鍵を fetch で返すよう差し替える */
beforeAll(async () => {
  const pair = await crypto.subtle.generateKey(
    {
      name: "RSASSA-PKCS1-v1_5",
      modulusLength: 2048,
      publicExponent: new Uint8Array([1, 0, 1]),
      hash: "SHA-256",
    },
    true,
    ["sign", "verify"],
  );
  if (!("privateKey" in pair)) throw new Error("鍵ペアが生成されなかった");
  const pub = await crypto.subtle.exportKey("jwk", pair.publicKey);
  if (pub instanceof ArrayBuffer) throw new Error("JWK で書き出されなかった");
  vi.stubGlobal("fetch", (url: string) =>
    Promise.resolve(
      url === `https://${TEAM}/cdn-cgi/access/certs`
        ? Response.json({ keys: [{ ...pub, kid: "k1" }] })
        : new Response("not found", { status: 404 }),
    ),
  );

  const now = Math.floor(Date.now() / 1000);
  const header = b64url(JSON.stringify({ alg: "RS256", kid: "k1" }));
  const payload = b64url(
    JSON.stringify({
      iss: `https://${TEAM}`,
      aud: [AUD],
      exp: now + 600,
      email: "me@example.com",
      sub: "user-1",
    }),
  );
  const sig = await crypto.subtle.sign(
    "RSASSA-PKCS1-v1_5",
    pair.privateKey,
    new TextEncoder().encode(`${header}.${payload}`),
  );
  jwt = `${header}.${payload}.${b64url(new Uint8Array(sig))}`;
});

afterAll(() => {
  vi.unstubAllGlobals();
});

/**
 * テスト用の Env。
 *
 * 生成される Env は cloudflare.config.ts の値をリテラル型で持つ（ACCESS_AUD が実際の AUD タグの型になる）。
 * 別の値や空文字を入れて分岐を確かめたいので、上書きは string で受ける
 */
function fakeEnv(overrides: { [K in keyof Env]?: string } = {}): Env {
  const env = { ACCESS_TEAM_DOMAIN: TEAM, ACCESS_AUD: AUD, ...overrides };
  // テスト用のスタブ。D1 などは触らない経路だけを見る
  // oxlint-disable-next-line no-unsafe-type-assertion
  return env as unknown as Env;
}

const ctxStub = { waitUntil: () => {}, passThroughOnException: () => {}, props: {} };
// oxlint-disable-next-line no-unsafe-type-assertion
const ctx = ctxStub as unknown as ExecutionContext;

function callMcp(headers: Record<string, string> = {}, env = fakeEnv()) {
  const init: RequestInit = {
    method: "POST",
    headers: {
      "content-type": "application/json",
      accept: "application/json, text/event-stream",
      ...headers,
    },
    body: JSON.stringify({
      jsonrpc: "2.0",
      id: 1,
      method: "initialize",
      params: {
        protocolVersion: "2025-06-18",
        capabilities: {},
        clientInfo: { name: "test", version: "0" },
      },
    }),
  };
  return worker.fetch(new Request("https://rss.whyk.dev/mcp", init), env, ctx);
}

describe("/mcp の保護", () => {
  it("Access の JWT があれば MCP まで届く", async () => {
    const res = await callMcp({ "cf-access-jwt-assertion": jwt });
    expect(res.status).toBe(200);
  });

  it("JWT が無ければ 403（Access を素通りしたリクエスト）", async () => {
    const res = await callMcp();
    expect(res.status).toBe(403);
  });

  it("Bearer トークンだけでは通さない（/mcp 専用のトークンは持たない）", async () => {
    const res = await callMcp({ authorization: "Bearer anything" });
    expect(res.status).toBe(403);
  });

  it("別の Access アプリ宛ての JWT は 403", async () => {
    const res = await callMcp({ "cf-access-jwt-assertion": jwt }, fakeEnv({ ACCESS_AUD: "other" }));
    expect(res.status).toBe(403);
  });

  it("Access の設定が空なら閉じる（500）", async () => {
    const res = await callMcp({ "cf-access-jwt-assertion": jwt }, fakeEnv({ ACCESS_AUD: "" }));
    expect(res.status).toBe(500);
  });
});
