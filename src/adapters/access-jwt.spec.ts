/**
 * Access JWT 検証のテスト
 *
 * /authorize の本人確認はこれだけが頼り。偽造・期限切れ・別アプリ宛ての
 * トークンを確実に弾けるかを、実際に鍵を作って署名したトークンで確かめる。
 */

import { afterEach, beforeAll, describe, expect, it, vi } from "vitest";
import { type Jwk, verifyAccessJwt } from "./access-jwt.ts";

const TEAM = "team.cloudflareaccess.com";
const ISS = `https://${TEAM}`;
const AUD = "aud-tag";
const NOW = new Date("2026-12-19T00:00:00Z");
const nowSec = Math.floor(NOW.getTime() / 1000);

function b64url(data: Uint8Array | string): string {
  const bytes = typeof data === "string" ? new TextEncoder().encode(data) : data;
  return btoa(String.fromCharCode(...bytes))
    .replace(/\+/g, "-")
    .replace(/\//g, "_")
    .replace(/=+$/, "");
}

let keyPair: CryptoKeyPair;
let otherPair: CryptoKeyPair;
let jwks: { keys: Jwk[] };

async function genKey(): Promise<CryptoKeyPair> {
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
  return pair;
}

async function sign(
  payload: Record<string, unknown>,
  opts: { key?: CryptoKey; kid?: string | null; alg?: string } = {},
): Promise<string> {
  // kid に null を渡すと、kid の無いヘッダになる
  const kid = opts.kid === null ? undefined : (opts.kid ?? "k1");
  const header = b64url(JSON.stringify({ alg: opts.alg ?? "RS256", kid }));
  const body = b64url(JSON.stringify(payload));
  const sig = await crypto.subtle.sign(
    "RSASSA-PKCS1-v1_5",
    opts.key ?? keyPair.privateKey,
    new TextEncoder().encode(`${header}.${body}`),
  );
  return `${header}.${body}.${b64url(new Uint8Array(sig))}`;
}

const valid = () => ({
  iss: ISS,
  aud: [AUD],
  exp: nowSec + 600,
  nbf: nowSec - 10,
  email: "me@example.com",
  sub: "user-1",
});

const verify = (token: string | undefined, config = { teamDomain: TEAM, aud: AUD }) =>
  verifyAccessJwt(token, config, {
    now: NOW,
    fetchJwks: (url) => {
      expect(url).toBe(`${ISS}/cdn-cgi/access/certs`);
      return Promise.resolve(jwks);
    },
  });

beforeAll(async () => {
  keyPair = await genKey();
  otherPair = await genKey();
  const pub = await crypto.subtle.exportKey("jwk", keyPair.publicKey);
  if (pub instanceof ArrayBuffer) throw new Error("JWK で書き出されなかった");
  jwks = { keys: [Object.assign(pub, { kid: "k1" })] };
});

describe("verifyAccessJwt", () => {
  it("正しいトークンなら本人の情報を返す", async () => {
    expect(await verify(await sign(valid()))).toEqual({ email: "me@example.com", sub: "user-1" });
  });

  it("teamDomain に https:// が付いていても同じ issuer として扱う", async () => {
    const r = await verify(await sign(valid()), { teamDomain: ISS, aud: AUD });
    expect(r?.email).toBe("me@example.com");
  });

  it("teamDomain が http:// 付きや末尾 / 付きでも同じ issuer として扱う", async () => {
    const t = await sign(valid());
    for (const teamDomain of [`http://${TEAM}`, `${TEAM}/`, `${ISS}//`]) {
      const r = await verify(t, { teamDomain, aud: AUD });
      expect(r?.email).toBe("me@example.com");
    }
  });

  it("途中に https:// や / が挟まった teamDomain は、正しいホストに読み替えずに弾く", async () => {
    // 設定が壊れているときは閉じる側に倒す。余分な文字を取り除いて通してはいけない
    const t = await sign(valid());
    for (const teamDomain of ["team.https://cloudflareaccess.com", "team./cloudflareaccess.com"]) {
      const r = await verifyAccessJwt(
        t,
        { teamDomain, aud: AUD },
        { now: NOW, fetchJwks: () => Promise.resolve(jwks) },
      );
      expect(r).toBeNull();
    }
  });

  it("aud が文字列でも受け付ける", async () => {
    expect(await verify(await sign({ ...valid(), aud: AUD }))).not.toBeNull();
  });

  it("トークンが無ければ null", async () => {
    expect(await verify(undefined)).toBeNull();
  });

  it("設定が空なら閉じる", async () => {
    const t = await sign(valid());
    expect(await verify(t, { teamDomain: "", aud: AUD })).toBeNull();
    expect(await verify(t, { teamDomain: TEAM, aud: "" })).toBeNull();
  });

  it("別の鍵で署名されたものは弾く", async () => {
    expect(await verify(await sign(valid(), { key: otherPair.privateKey }))).toBeNull();
  });

  it("本文を書き換えたものは弾く", async () => {
    const [h, , s] = (await sign(valid())).split(".");
    const forged = b64url(JSON.stringify({ ...valid(), email: "evil@example.com" }));
    expect(await verify(`${h}.${forged}.${s}`)).toBeNull();
  });

  it("alg が RS256 以外なら弾く", async () => {
    expect(await verify(await sign(valid(), { alg: "none" }))).toBeNull();
  });

  it("未知の kid は弾く", async () => {
    expect(await verify(await sign(valid(), { kid: "unknown" }))).toBeNull();
  });

  it("kid の無いトークンは、公開鍵の側に kid が無くても弾く", async () => {
    const keys = jwks.keys.map((k) => Object.assign({}, k, { kid: undefined }));
    const r = await verifyAccessJwt(
      await sign(valid(), { kid: null }),
      { teamDomain: TEAM, aud: AUD },
      { now: NOW, fetchJwks: () => Promise.resolve({ keys }) },
    );
    expect(r).toBeNull();
  });

  it("別の Access アプリ宛て（aud 違い）は弾く", async () => {
    expect(await verify(await sign({ ...valid(), aud: ["other"] }))).toBeNull();
  });

  it("issuer 違いは弾く", async () => {
    expect(await verify(await sign({ ...valid(), iss: "https://evil.example" }))).toBeNull();
  });

  it("期限切れは弾く", async () => {
    expect(await verify(await sign({ ...valid(), exp: nowSec - 120 }))).toBeNull();
  });

  it("nbf が未来なら弾く", async () => {
    expect(await verify(await sign({ ...valid(), nbf: nowSec + 600 }))).toBeNull();
  });

  // 時計のずれは60秒まで許す
  it("exp は60秒前まで受け付け、それより古ければ弾く", async () => {
    expect(await verify(await sign({ ...valid(), exp: nowSec - 60 }))).not.toBeNull();
    expect(await verify(await sign({ ...valid(), exp: nowSec - 61 }))).toBeNull();
  });

  it("nbf は60秒後まで受け付け、それより先なら弾く", async () => {
    expect(await verify(await sign({ ...valid(), nbf: nowSec + 60 }))).not.toBeNull();
    expect(await verify(await sign({ ...valid(), nbf: nowSec + 61 }))).toBeNull();
  });

  it("正しいトークンの後ろに余分な部分が付いていれば弾く", async () => {
    expect(await verify(`${await sign(valid())}.x`)).toBeNull();
  });

  it("形式が壊れていれば null（例外にしない）", async () => {
    expect(await verify("a.b")).toBeNull();
    expect(await verify("!!!.@@@.###")).toBeNull();
  });
});

describe("公開鍵の取得", () => {
  afterEach(() => {
    vi.unstubAllGlobals();
  });

  it("エラー応答なら、ステータスを含む例外にする", async () => {
    vi.stubGlobal("fetch", () => Promise.resolve(Response.json({ keys: [] }, { status: 503 })));

    await expect(
      verifyAccessJwt(await sign(valid()), { teamDomain: TEAM, aud: AUD }, { now: NOW }),
    ).rejects.toThrow("Access の公開鍵を取得できない: 503");
  });
});
