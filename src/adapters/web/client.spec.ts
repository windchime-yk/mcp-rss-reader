/**
 * 画面の JS（既読/スターのトグル）のテスト
 *
 * 実際に配信される <script> を取り出し、最小の DOM の代役に対して動かす。
 * ここで固定するのは「応答を受けて画面をどう変えるか」だけで、
 * 見た目やアニメーションはブラウザで確認する。
 */

import { describe, expect, it } from "vitest";
import web from "./routes.tsx";

/** 一覧を描くのに要る分だけ応じる D1 */
function fakeEnv(): Env {
  const stmt = {
    bind: () => stmt,
    first: () => Promise.resolve({ n: 0 }),
    all: () => Promise.resolve({ results: [] }),
  };
  const env = { DB: { prepare: () => stmt } };
  // テスト用のスタブ
  // oxlint-disable-next-line no-unsafe-type-assertion
  return env as unknown as Env;
}

async function clientScript(): Promise<string> {
  const html = await (await web.request("/starred", {}, fakeEnv())).text();
  const script = /<script>([\s\S]*?)<\/script>/.exec(html)?.[1];
  if (script === undefined) throw new Error("script が見つからない");
  return script;
}

/** アニメーションの待ちを挟まずに進める */
const now = (fn: () => void) => fn();

type Reply = { ok: boolean; body: unknown };

/** 記事が1行だけある画面。press でその行のボタンを押す */
async function screen(input: {
  view: string;
  act: "read" | "star";
  pressed?: boolean;
  unread: number;
}) {
  const classes = new Set<string>();
  const attrs = new Map([["aria-pressed", String(input.pressed ?? false)]]);
  const count = { dataset: { unreadCount: String(input.unread) }, textContent: "" };
  const state = { removed: false, alerts: 0 };

  const row = {
    style: {},
    offsetHeight: 40,
    classList: {
      add: (c: string) => classes.add(c),
      toggle: (c: string, on: boolean) => (on ? classes.add(c) : classes.delete(c)),
    },
    addEventListener: () => undefined,
    remove: () => (state.removed = true),
  };
  const btn = {
    disabled: false,
    dataset: { id: "A1", act: input.act },
    closest: () => row,
    getAttribute: (k: string) => attrs.get(k) ?? null,
    setAttribute: (k: string, v: string) => attrs.set(k, v),
  };

  let onClick: ((ev: unknown) => Promise<void>) | undefined;
  let reply: Reply = { ok: true, body: {} };
  const document = {
    body: { dataset: { view: input.view } },
    addEventListener: (_type: string, fn: (ev: unknown) => Promise<void>) => (onClick = fn),
    querySelector: () => count,
  };
  const fetch = () =>
    Promise.resolve({
      ok: reply.ok,
      json: () => Promise.resolve(reply.body),
      text: () => Promise.resolve("error"),
    });
  // 配信する文字列そのものを動かすため
  // oxlint-disable-next-line no-new-func, no-implied-eval, no-unsafe-call
  new Function(
    "document",
    "fetch",
    "alert",
    "requestAnimationFrame",
    "setTimeout",
    await clientScript(),
  )(document, fetch, () => (state.alerts += 1), now, now);

  return {
    press: async (r: Reply) => {
      reply = r;
      await onClick?.({ target: { closest: () => btn } });
    },
    look: () => ({
      removed: state.removed,
      dimmed: classes.has("unstarred"),
      pressed: attrs.get("aria-pressed"),
      disabled: btn.disabled,
      unread: count.dataset.unreadCount,
      alerts: state.alerts,
    }),
  };
}

describe("スター一覧で★を外す", () => {
  it("行を消さずに薄くし、未読数を応答の値に合わせる", async () => {
    const s = await screen({ view: "starred", act: "star", pressed: true, unread: 1 });
    await s.press({ ok: true, body: { starred: false, unread: 2 } });
    expect(s.look()).toMatchObject({ removed: false, dimmed: true, pressed: "false", unread: "2" });
  });

  it("もう一度押すと元に戻る", async () => {
    const s = await screen({ view: "starred", act: "star", pressed: true, unread: 1 });
    await s.press({ ok: true, body: { starred: false, unread: 2 } });
    expect(s.look().disabled).toBe(false); // 押せないと取り消せない
    await s.press({ ok: true, body: { starred: true, unread: 1 } });
    expect(s.look()).toMatchObject({
      removed: false,
      dimmed: false,
      pressed: "true",
      disabled: false,
      unread: "1",
    });
  });

  it("既読済みの記事なら未読数は変わらない", async () => {
    const s = await screen({ view: "starred", act: "star", pressed: true, unread: 5 });
    await s.press({ ok: true, body: { starred: false, unread: 5 } });
    expect(s.look().unread).toBe("5");
  });

  it("失敗したら画面を変えず、押し直せる", async () => {
    const s = await screen({ view: "starred", act: "star", pressed: true, unread: 1 });
    await s.press({ ok: false, body: {} });
    expect(s.look()).toEqual({
      removed: false,
      dimmed: false,
      pressed: "true",
      disabled: false,
      unread: "1",
      alerts: 1,
    });
  });
});

describe("未読一覧", () => {
  it("★を付けると行が消える", async () => {
    const s = await screen({ view: "unread", act: "star", unread: 3 });
    await s.press({ ok: true, body: { starred: true, unread: 2 } });
    expect(s.look()).toMatchObject({ removed: true, unread: "2" });
  });

  it("既読にすると行が消える", async () => {
    const s = await screen({ view: "unread", act: "read", unread: 3 });
    await s.press({ ok: true, body: { unread: 2 } });
    expect(s.look()).toMatchObject({ removed: true, unread: "2" });
  });
});

describe("検索結果", () => {
  it("★を付けても行は残り、未読数は応答の値に合う", async () => {
    const s = await screen({ view: "search", act: "star", unread: 3 });
    await s.press({ ok: true, body: { starred: true, unread: 2 } });
    expect(s.look()).toMatchObject({ removed: false, dimmed: false, unread: "2" });
  });

  it("既読済みの記事を既読にしても未読数は減らない", async () => {
    const s = await screen({ view: "search", act: "read", unread: 3 });
    await s.press({ ok: true, body: { unread: 3 } });
    expect(s.look().unread).toBe("3");
  });
});
