/**
 * 記事のドメイン
 *
 * 「未読とは何か」がこのアプリで最も多く参照される規則なので、
 * 定義をここ1箇所に置く。
 */

import type { ArticleId } from "./value-object/article-id.ts";
import type { DedupKey } from "./value-object/dedup-key.ts";
import type { FeedId } from "./value-object/feed-id.ts";
import type { Instant } from "./value-object/instant.ts";

export interface Article {
  readonly id: ArticleId;
  readonly feedId: FeedId;
  readonly dedupKey: DedupKey;
  /** 生URL（正規化前）。表示と元サイトへの導線に使う */
  readonly url: string;
  readonly title: string;
  readonly bodyHtml: string | null;
  readonly bodyText: string | null;
  readonly publishedAt: Instant | null;
  readonly fetchedAt: Instant;
  readonly readAt: Instant | null;
  readonly starredAt: Instant | null;
}

/** 一覧に出す最小限。本文を含めない（コンテキストと転送量を守る） */
export interface ArticleSummary {
  readonly id: ArticleId;
  readonly feedId: FeedId;
  readonly feedTitle: string | null;
  readonly title: string;
  readonly publishedAt: Instant | null;
  readonly fetchedAt: Instant;
  readonly starredAt: Instant | null;
}

/**
 * 未読の定義。
 *
 * スター済みは「後で読む」として未読から外す。
 * この規則は未読一覧・未読件数・一括既読の3箇所で効く。
 */
export function isUnread(a: Pick<Article, "readAt" | "starredAt">): boolean {
  return a.readAt === null && a.starredAt === null;
}

/**
 * 上と同じ規則の SQL 表現。
 *
 * 本来ドメインに SQL を置きたくはないが、規則を5つのクエリに
 * 書き写すほうが事故る。定義を1箇所に保つことを優先した意図的な妥協。
 * 列別名は `a` 固定。
 */
export const SQL_IS_UNREAD = "a.read_at IS NULL AND a.starred_at IS NULL";

/**
 * 一括既読の対象になるか。
 *
 * スター済みを除くのは、一括既読で read_at が入ると
 * スターを外しても未読に戻らなくなるため。
 */
export function isBulkReadTarget(
  a: Pick<Article, "readAt" | "starredAt" | "fetchedAt">,
  before: Instant,
): boolean {
  return a.readAt === null && a.starredAt === null && a.fetchedAt.isSameOrBefore(before);
}

/** 本文が読める状態か。要約のみ配信のフィードは元サイトへ案内する。 */
export function hasBody(a: Pick<Article, "bodyHtml">): boolean {
  return a.bodyHtml !== null && a.bodyHtml.length > 0;
}

/** タイトルが空のフィードがあるので、表示できる値を必ず返す。 */
export function displayTitle(rawTitle: string | null): string {
  const t = (rawTitle ?? "").trim();
  return t.length > 0 ? t : "(no title)";
}
