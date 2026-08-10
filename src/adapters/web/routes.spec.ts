/**
 * Web アダプタのエラー処理のテスト
 *
 * 不正な ID は例外で上がってくる（ID を取るユースケース全部の戻り値に
 * 「不正だった」を伝播させないための設計）。それを 404 として
 * 受け止められているかを、実際のリクエストで確かめる。
 *
 * ハンドラ自体の内容は app/reading.spec.ts が押さえているので、
 * ここは onError の分岐だけを見る。
 */

import { describe, expect, it } from "vitest";
import { ArticleId } from "../../domain/value-object/article-id.ts";
import web from "./routes.tsx";

/** countUnread が引く1クエリだけ応じる最小の D1 */
function fakeEnv(): Env {
  const stmt = {
    bind: () => stmt,
    first: () => Promise.resolve({ n: 0 }),
    all: () => Promise.resolve({ results: [] }),
    run: () => Promise.resolve({ meta: { changes: 0 } }),
  };
  const env = { DB: { prepare: () => stmt } };
  // テスト用のスタブ。D1Database 全体を実装する必要はない
  // oxlint-disable-next-line no-unsafe-type-assertion
  return env as unknown as Env;
}

const BAD = "not-a-ulid";
const LOWER = ArticleId.generate().value.toLowerCase();

describe("不正な ID の受け止め方", () => {
  it("記事ページは 404 を返す（500 にしない）", async () => {
    const res = await web.request(`/articles/${BAD}`, {}, fakeEnv());
    expect(res.status).toBe(404);
  });

  it("小文字の ULID も 404", async () => {
    // 正規形でない ID は規則違反として弾く方針
    const res = await web.request(`/articles/${LOWER}`, {}, fakeEnv());
    expect(res.status).toBe(404);
  });

  it("記事ページの 404 は画面の体裁を保つ", async () => {
    const res = await web.request(`/articles/${BAD}`, {}, fakeEnv());
    expect(res.headers.get("content-type")).toContain("text/html");
    expect(await res.text()).toContain("形式が正しくありません");
  });

  it("/api/* は HTML を返さない", async () => {
    // クライアントの fetch から呼ばれるので、画面用の HTML は邪魔になる
    const res = await web.request(`/api/articles/${BAD}/read`, { method: "POST" }, fakeEnv());
    expect(res.status).toBe(404);
    expect(res.headers.get("content-type")).not.toContain("text/html");
  });

  it("スターのトグルも 404", async () => {
    const res = await web.request(`/api/articles/${BAD}/star`, { method: "POST" }, fakeEnv());
    expect(res.status).toBe(404);
  });

  it("一括既読のフィード ID も 404", async () => {
    const res = await web.request(
      `/api/feeds/${BAD}/read-all?before=2026-08-08T12:00:00.000Z`,
      { method: "POST" },
      fakeEnv(),
    );
    expect(res.status).toBe(404);
  });
});

describe("業務上の結果は例外にならない", () => {
  it("before を欠いた一括既読は 400（例外ではなく通常の応答）", async () => {
    const res = await web.request(`/api/feeds/x/read-all`, { method: "POST" }, fakeEnv());
    expect(res.status).toBe(400);
  });

  it("検索語が空でも 200 を返す", async () => {
    const res = await web.request("/search?q=%20%20", {}, fakeEnv());
    expect(res.status).toBe(200);
    expect(await res.text()).toContain("タイトルと本文から探します");
  });
});
