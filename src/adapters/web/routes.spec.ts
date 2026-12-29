/**
 * Web アダプタのエラー処理のテスト
 *
 * 不正な ID は例外で上がってくる（ID を取るユースケース全部の戻り値に
 * 「不正だった」を伝播させないための設計）。それを 404 として
 * 受け止められているかを、実際のリクエストで確かめる。
 *
 * ハンドラ自体の内容は app/reading.spec.ts が押さえているので、
 * ここは onError の分岐と、HTTP としての振る舞い（ヘッダ、リダイレクト、
 * 画面の出し分け）を見る。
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

/** 一覧の SELECT に記事1件を返す D1 */
function envWithOneArticle(): Env {
  const row = {
    id: ArticleId.generate().value,
    feed_id: "01KZJJ4F00FEED000000000001",
    title: "テスト記事",
    published_at: "2026-08-08T12:00:00.000Z",
    fetched_at: "2026-08-08T12:00:00.000Z",
    starred_at: "2026-08-08T12:00:00.000Z",
    feed_title: "テストフィード",
  };
  const stmt = {
    bind: () => stmt,
    first: () => Promise.resolve({ n: 0 }),
    all: () => Promise.resolve({ results: [row] }),
    run: () => Promise.resolve({ meta: { changes: 0 } }),
  };
  const env = { DB: { prepare: () => stmt } };
  // テスト用のスタブ
  // oxlint-disable-next-line no-unsafe-type-assertion
  return env as unknown as Env;
}

describe("既読ボタンの出し分け", () => {
  it("スター一覧には出さない（押し間違いで消えると困る）", async () => {
    const res = await web.request("/starred", {}, envWithOneArticle());
    const html = await res.text();
    expect(html).toContain("テスト記事");
    expect(html).not.toContain('data-act="read"');
  });

  it("検索結果には出す", async () => {
    const res = await web.request("/search?q=%E3%83%86%E3%82%B9%E3%83%88", {}, envWithOneArticle());
    expect(await res.text()).toContain('data-act="read"');
  });
});

/** feeds の INSERT と SELECT に応じる D1。呼ばれた SQL を記録する */
function envForAdd(existing: boolean): { env: Env; sql: () => string[] } {
  const seen: string[] = [];
  const row = {
    id: "01KZJJ4F00FEED000000000001",
    url: "https://example.com/feed.xml",
    title: null,
    etag: null,
    last_modified: null,
    enabled: 1,
    consecutive_failures: 0,
    last_success_at: null,
    last_error: null,
    disabled_at: null,
    next_fetch_at: "2026-08-08T12:00:00.000Z",
  };
  const stmt = {
    bind: () => stmt,
    first: () => Promise.resolve(row),
    all: () => Promise.resolve({ results: [] }),
    run: () => Promise.resolve({ meta: { changes: existing ? 0 : 1 } }),
  };
  const env = {
    DB: {
      prepare: (s: string) => {
        seen.push(s);
        return stmt;
      },
    },
  };
  // テスト用のスタブ
  // oxlint-disable-next-line no-unsafe-type-assertion
  return { env: env as unknown as Env, sql: () => seen };
}

const post = (body: Record<string, string>, env: Env) =>
  web.request("/feeds", { method: "POST", body: new URLSearchParams(body) }, env);

describe("購読の追加", () => {
  it("追加できたら一覧へ戻す（再読み込みで二重送信しない）", async () => {
    const { env } = envForAdd(false);
    const res = await post({ url: "https://example.com/feed.xml" }, env);
    expect(res.status).toBe(303);
    expect(res.headers.get("location")).toBe("/feeds?added=ok");
  });

  it("既に購読していたらその旨を伝える", async () => {
    const { env } = envForAdd(true);
    const res = await post({ url: "https://example.com/feed.xml" }, env);
    expect(res.headers.get("location")).toBe("/feeds?added=duplicate");
  });

  it("不正な URL はフォームへ差し戻す（404 にしない）", async () => {
    // 利用者の入力ミスであって「見つからない」ではない
    const { env, sql } = envForAdd(false);
    const res = await post({ url: "not-a-url" }, env);
    expect(res.status).toBe(303);
    expect(res.headers.get("location")).toBe("/feeds?added=invalid");
    expect(sql()).toHaveLength(0); // DB まで行かない
  });

  it("http(s) 以外のスキームも差し戻す", async () => {
    const { env } = envForAdd(false);
    const res = await post({ url: "javascript:alert(1)" }, env);
    expect(res.headers.get("location")).toBe("/feeds?added=invalid");
  });

  it("表示名は任意", async () => {
    const { env } = envForAdd(false);
    const res = await post({ url: "https://example.com/feed.xml", title: "" }, env);
    expect(res.headers.get("location")).toBe("/feeds?added=ok");
  });
});

describe("HTML のキャッシュ", () => {
  // 既読は DOM から行を消すだけなので、HTML を持たれると
  // ブラウザバックで既読前の一覧が出る。no-cache では防げない
  it.each(["/", "/search?q=%E3%83%86%E3%82%B9%E3%83%88", "/starred", "/feeds"])(
    "%s はブラウザに保存させない",
    async (path) => {
      const res = await web.request(path, {}, fakeEnv());
      expect(res.status).toBe(200);
      expect(res.headers.get("content-type")).toContain("text/html");
      expect(res.headers.get("cache-control")).toBe("no-store");
    },
  );

  it("エラー画面も保存させない（onError を通っても付く）", async () => {
    const res = await web.request(`/articles/${BAD}`, {}, fakeEnv());
    expect(res.status).toBe(404);
    expect(res.headers.get("cache-control")).toBe("no-store");
  });

  it("ファビコンのキャッシュは残す", async () => {
    const res = await web.request("/favicon.svg", {}, fakeEnv());
    expect(res.headers.get("cache-control")).toBe("public, max-age=86400");
  });
});

/** 記事1件と未読数に応じる D1。UPDATE のあとに数えたかも確かめられる */
function envForUpdate(): Env {
  let updated = false;
  const stmt = {
    bind: () => stmt,
    first: () =>
      Promise.resolve({
        id: TARGET,
        feed_id: "01KZJJ4F00FEED000000000001",
        dedup_key: "g1",
        url: "https://example.com/1",
        title: "テスト記事",
        body_html: null,
        body_text: null,
        published_at: null,
        fetched_at: "2026-08-08T12:00:00.000Z",
        read_at: null,
        starred_at: "2026-08-08T12:00:00.000Z",
        feed_title: null,
        n: updated ? 7 : 6,
      }),
    all: () => Promise.resolve({ results: [{ id: TARGET }] }),
    run: () => {
      updated = true;
      return Promise.resolve({ meta: { changes: 1 } });
    },
  };
  const env = { DB: { prepare: () => stmt } };
  // テスト用のスタブ
  // oxlint-disable-next-line no-unsafe-type-assertion
  return env as unknown as Env;
}

const TARGET = ArticleId.generate().value;

describe("更新 API は操作後の未読数を返す", () => {
  // 未読に戻るかは既読済みかどうかで決まるので、画面側では計算できない
  it("既読", async () => {
    const res = await web.request(
      `/api/articles/${TARGET}/read`,
      { method: "POST" },
      envForUpdate(),
    );
    expect(res.status).toBe(200);
    expect(await res.json()).toEqual({ unread: 7 });
  });

  it("スターのトグル", async () => {
    const res = await web.request(
      `/api/articles/${TARGET}/star`,
      { method: "POST" },
      envForUpdate(),
    );
    expect(res.status).toBe(200);
    expect(await res.json()).toMatchObject({ starred: false, unread: 7 });
  });
});
