/**
 * 購読管理のユースケース
 *
 * 追加は Web UI だけが持つ。MCP ツールには含めない
 * （エージェントに購読先を増やさせる用途が無く、増やせると事故る）。
 *
 * 追加時にフィードを取りに行かない。URL を登録して next_fetch_at を
 * 現在時刻にするだけで、実際の取得は次の Cron ティック（最大1分）に任せる。
 * Web ハンドラが外部への fetch を抱えないので、層が薄いまま保てる。
 */

import type { Clock, CreateFeedResult, FeedRepository } from "../domain/ports.ts";
import { FeedId } from "../domain/value-object/feed-id.ts";
import { FeedUrl } from "../domain/value-object/feed-url.ts";
import { Instant } from "../domain/value-object/instant.ts";

export interface SubscribeDeps {
  feeds: FeedRepository;
  clock: Clock;
}

export type AddFeedResult = CreateFeedResult;

/**
 * 購読を追加する。
 *
 * URL が不正なら FeedUrl が例外を投げる（入口が翻訳する）。
 * 既に購読済みなら例外にせず `created: false` で返す。
 * 「もう入っている」は利用者に伝える結果であって障害ではない。
 */
export async function addFeed(
  d: SubscribeDeps,
  input: { url: string; title?: string },
): Promise<AddFeedResult> {
  const url = FeedUrl.from(input.url);
  const title = input.title?.trim();
  const now = Instant.from(d.clock.now());

  return d.feeds.create({
    id: FeedId.generate(),
    url,
    // 空欄なら null。一覧では URL が代わりに出る。
    // 取得してもタイトルは埋まらない（更新する経路が無い）ので、
    // 名前を付けたい場合はここで入れてもらう
    title: title ? title : null,
    // 追加直後に取得対象にする。次のティックが拾う
    nextFetchAt: now,
    createdAt: now,
  });
}
