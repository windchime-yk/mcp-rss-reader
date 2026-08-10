/**
 * MCP アダプタのテスト
 *
 * 検証するのは「呼び出し側の誤り」の翻訳だけ。
 * 業務上の結果（見つからない等）はユースケースが型で返すので、
 * その分岐は app/reading.spec.ts が持っている。
 */

import { describe, expect, it } from "vitest";
import { ArticleId } from "../domain/value-object/article-id.ts";
import { InvalidValueError } from "../domain/value-object/value-object.ts";
import { guard } from "./mcp.ts";

describe("guard", () => {
  it("正常な結果はそのまま通す", async () => {
    const run = guard(() => Promise.resolve({ content: [{ type: "text", text: "ok" }] }));
    expect(await run({})).toEqual({ content: [{ type: "text", text: "ok" }] });
  });

  it("不正な ID は isError のツール結果に翻訳する", async () => {
    // JSON-RPC の内部エラーとして素通しすると、
    // エージェントは何を直せばよいか分からない
    const run = guard(() => Promise.resolve(ArticleId.from("not-a-ulid")));
    const r = await run({});

    expect(r).toMatchObject({ isError: true });
    expect(JSON.stringify(r)).toContain("ArticleId");
  });

  it("違反理由をメッセージに載せる", async () => {
    const ulid = ArticleId.generate().value;
    const run = guard(() => Promise.resolve(ArticleId.from(ulid.toLowerCase())));
    const r = await run({});

    expect(JSON.stringify(r)).toMatch(/uppercase/i);
  });

  it("想定外の例外は握り潰さずに投げ直す", async () => {
    // D1 の障害などを isError に化けさせると原因が追えなくなる
    const run = guard(() => Promise.reject(new Error("D1 unavailable")));
    await expect(run({})).rejects.toThrow("D1 unavailable");
  });

  it("InvalidValueError 以外のドメイン例外も投げ直す", async () => {
    // Instant.restore の RangeError（保存データの破損）は想定外側
    const run = guard(() => Promise.reject(new RangeError("Instant として不正な値です")));
    await expect(run({})).rejects.toThrow(RangeError);
  });

  it("翻訳するのは InvalidValueError だけだと型でも分かる", () => {
    // kind と reasons を持つのはこの型だけ。メッセージ組み立ての前提
    const e = new InvalidValueError("ArticleId", "x", ["26文字の ULID であること"]);
    expect(e.kind).toBe("ArticleId");
    expect(e.reasons).toEqual(["26文字の ULID であること"]);
  });
});
