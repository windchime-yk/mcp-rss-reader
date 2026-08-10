/**
 * 購読するフィードの URL
 *
 * 画面から入力される唯一の自由記述なので、ここで受け止め方を決める。
 *
 * http / https に限る。ここを開けておくと `file:` や `javascript:` が
 * そのまま fetch とリンクの href に流れる。単一ユーザーの道具とはいえ、
 * 入口で弾けるものを通す理由が無い。
 *
 * 記事の URL（`Article.url`）はこれを通さない。あちらは配信側が入れた
 * 値をそのまま保持する列で、拒否すると記事が取り込めなくなる。
 * こちらは購読先の指定という「こちらが決める値」なので扱いが違う。
 */

import { z } from "zod";
import { ValueObject } from "./value-object.ts";

const SCHEMA = z
  .url({ protocol: /^https?$/, error: "http(s) の URL を入力してください" })
  .max(2000, "2000文字以内であること");

export class FeedUrl extends ValueObject<string> {
  private constructor(protected readonly raw: string) {
    super(raw);
  }

  protected schema() {
    return SCHEMA;
  }

  /**
   * 不正なら InvalidValueError。
   *
   * 前後の空白だけ落とす。URL の正規化（クエリの整理や末尾スラッシュ）は
   * しない。購読先はユーザーが指定したものをそのまま尊重する。
   * 記事の重複判定に使う正規化（lib/feed-utils.ts の normalizeUrl）とは
   * 目的が違うので混ぜない。
   */
  static from(raw: string): FeedUrl {
    return new FeedUrl(raw.trim());
  }
}
