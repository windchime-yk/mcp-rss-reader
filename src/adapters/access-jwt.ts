/**
 * Cloudflare Access が付ける JWT（Cf-Access-Jwt-Assertion）の検証
 *
 * /mcp で使う。OAuth はマネージド OAuth（Access が認可サーバーになる機能）に任せており、
 * Access はクライアントの不透明なトークンを本人の情報に解決して、この JWT を付けて転送してくる。
 * Cloudflare のドキュメントでも、MCP サーバー側でこの JWT を検証することが求められている。
 * Access の設定を誤って /mcp を素通りさせても、Worker 側で閉じる。
 *
 * Web UI では検証していない（SPEC「権限・認証」参照）。
 *
 * Cf-Access-Authenticated-User-Email ヘッダは見ない。Access を通らない経路では
 * 誰でも付けられるため、署名付きの JWT だけを根拠にする。
 */

export interface AccessConfig {
  /** 例: "example.cloudflareaccess.com"。https:// は付けても付けなくてもよい */
  teamDomain: string;
  /** Access アプリの Application Audience (AUD) Tag */
  aud: string;
}

export interface AccessIdentity {
  email: string;
  sub: string;
}

export interface Jwk extends JsonWebKey {
  kid?: string;
}

type FetchJwks = (url: string) => Promise<{ keys: Jwk[] }>;

const defaultFetchJwks: FetchJwks = async (url) => {
  const res = await fetch(url);
  if (!res.ok) throw new Error(`Access の公開鍵を取得できない: ${res.status}`);
  // 応答の形は Cloudflare が保証する。kid で引けなければ検証失敗になるだけ
  return res.json<{ keys: Jwk[] }>();
};

function issuerOf(teamDomain: string): string {
  return `https://${teamDomain.replace(/^https?:\/\//, "").replace(/\/+$/, "")}`;
}

function base64UrlDecode(s: string): Uint8Array {
  const b64 = s.replace(/-/g, "+").replace(/_/g, "/");
  const bin = atob(b64 + "=".repeat((4 - (b64.length % 4)) % 4));
  return Uint8Array.from(bin, (c) => c.charCodeAt(0));
}

function isRecord(v: unknown): v is Record<string, unknown> {
  return typeof v === "object" && v !== null && !Array.isArray(v);
}

function decodeJson(s: string): Record<string, unknown> | null {
  try {
    const v: unknown = JSON.parse(new TextDecoder().decode(base64UrlDecode(s)));
    return isRecord(v) ? v : null;
  } catch {
    return null;
  }
}

/**
 * JWT を検証し、本人の情報を返す。検証に失敗したら null。
 *
 * 設定が空のときも null（閉じる側に倒す）。
 */
export async function verifyAccessJwt(
  token: string | undefined,
  config: AccessConfig,
  options: { now?: Date; fetchJwks?: FetchJwks } = {},
): Promise<AccessIdentity | null> {
  if (!token || !config.teamDomain || !config.aud) return null;

  const parts = token.split(".");
  if (parts.length !== 3) return null;
  const [h = "", p = "", s = ""] = parts;

  const header = decodeJson(h);
  const payload = decodeJson(p);
  if (!header || !payload) return null;
  if (header.alg !== "RS256" || typeof header.kid !== "string") return null;

  const issuer = issuerOf(config.teamDomain);
  const { keys } = await (options.fetchJwks ?? defaultFetchJwks)(`${issuer}/cdn-cgi/access/certs`);
  const jwk = keys.find((k) => k.kid === header.kid);
  if (!jwk) return null;

  let key: CryptoKey;
  let signature: Uint8Array;
  try {
    key = await crypto.subtle.importKey(
      "jwk",
      jwk,
      { name: "RSASSA-PKCS1-v1_5", hash: "SHA-256" },
      false,
      ["verify"],
    );
    signature = base64UrlDecode(s);
  } catch {
    return null;
  }
  const ok = await crypto.subtle.verify(
    "RSASSA-PKCS1-v1_5",
    key,
    signature,
    new TextEncoder().encode(`${h}.${p}`),
  );
  if (!ok) return null;

  if (payload.iss !== issuer) return null;
  const aud = Array.isArray(payload.aud) ? payload.aud : [payload.aud];
  if (!aud.includes(config.aud)) return null;

  const now = Math.floor((options.now ?? new Date()).getTime() / 1000);
  // 時計のずれを少しだけ許す
  const leeway = 60;
  if (typeof payload.exp !== "number" || payload.exp + leeway < now) return null;
  if (typeof payload.nbf === "number" && payload.nbf - leeway > now) return null;

  if (typeof payload.email !== "string" || typeof payload.sub !== "string") return null;
  return { email: payload.email, sub: payload.sub };
}
