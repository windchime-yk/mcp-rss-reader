/**
 * HTML の応答をブラウザに保存させないミドルウェア
 *
 * 既読/スターのトグルは DOM を書き換えるだけなので、ブラウザが持つ HTML は
 * 操作前のまま残る。保存を許すと、記事を開いてブラウザバックしたときに
 * 操作前の一覧と未読数が出てしまう。
 *
 * no-cache では足りない。履歴の移動では再検証されずに使われる。
 *
 * 画面ごとに付けると足し忘れるので、Content-Type で判定してまとめて付ける。
 * onError が返すエラー画面にも付く。ファビコンなど HTML 以外には触らない。
 */

import type { MiddlewareHandler } from "hono";

export const noStoreHtml: MiddlewareHandler = async (c, next) => {
  await next();
  if (c.res.headers.get("content-type")?.includes("text/html")) {
    c.res.headers.set("cache-control", "no-store");
  }
};
