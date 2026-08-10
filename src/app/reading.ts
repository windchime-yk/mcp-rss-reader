/**
 * 閲覧系ユースケース
 *
 * ドメインの規則を使って、リポジトリを組み合わせる層。
 * ここに SQL も HTTP も出てこない。
 *
 * MCP ツールと Web ハンドラはどちらもこの層を呼ぶ。
 * 入口ごとに規則を書くと片方だけ直す事故が起きるため。
 */

import { hasBody, type Article, type ArticleSummary } from "../domain/article.ts";
import { assessHealth, type Health } from "../domain/feed.ts";
import type { ArticleRepository, Clock, FeedRepository } from "../domain/ports.ts";
import { ArticleId } from "../domain/value-object/article-id.ts";
import { BeforeTimestamp } from "../domain/value-object/before-timestamp.ts";
import { FeedId } from "../domain/value-object/feed-id.ts";
import { Instant } from "../domain/value-object/instant.ts";
import { Limit } from "../domain/value-object/limit.ts";
import { SearchTerm } from "../domain/value-object/search-term.ts";

export interface Deps {
  articles: ArticleRepository;
  feeds: FeedRepository;
  clock: Clock;
}

export interface Page {
  items: ArticleSummary[];
  /** 上限で打ち切られたか */
  truncated: boolean;
  limit: number;
}

function page(items: ArticleSummary[], n: Limit): Page {
  return { items, truncated: n.reached(items.length), limit: n.value };
}

export async function listUnread(
  d: Deps,
  input: { feedId?: string | null; limit?: number } = {},
): Promise<Page> {
  const n = Limit.from(input.limit);
  const fid = input.feedId ? FeedId.from(input.feedId) : null;
  return page(await d.articles.findUnread(fid, n), n);
}

/**
 * 検索の結果。
 *
 * 「検索していない」と「検索したが0件」を呼び出し側が区別できるようにする。
 * 空の Page に潰すと、エージェントは「該当なし」と解釈して諦めてしまうし、
 * Web も案内文と0件表示を出し分けられない。
 * 何が検索語かを決めるのは SearchTerm なので、入口側で空判定を
 * 書き直さずに済むよう、判断の結果をここから返す。
 */
export type SearchResult = { searched: false } | { searched: true; page: Page };

export async function searchArticles(
  d: Deps,
  input: { query: string; feedId?: string | null; limit?: number },
): Promise<SearchResult> {
  const term = SearchTerm.from(input.query);
  if (term === null) return { searched: false };
  const n = Limit.from(input.limit);
  const fid = input.feedId ? FeedId.from(input.feedId) : null;
  return { searched: true, page: page(await d.articles.search(term, fid, n), n) };
}

export async function listStarred(d: Deps, input: { limit?: number } = {}): Promise<Page> {
  const n = Limit.from(input.limit);
  return page(await d.articles.findStarred(n), n);
}

export type ArticleResult =
  | { found: true; article: Article; bodyAvailable: boolean }
  | { found: false; id: string };

export async function getArticle(d: Deps, rawId: string): Promise<ArticleResult> {
  const article = await d.articles.findById(ArticleId.from(rawId));
  if (article === null) return { found: false, id: rawId };
  // 本文が無いのは要約のみ配信のフィード。
  // 実サイトの再取得はしない設計なので、元サイトへ案内する。
  return { found: true, article, bodyAvailable: hasBody(article) };
}

export async function countUnread(d: Deps): Promise<number> {
  return d.articles.countUnread();
}

// ---------------------------------------------------------------- 状態変更

export interface MarkReadResult {
  updated: number;
  /** before_timestamp が丸められたか */
  clamped: boolean;
  notFound: readonly ArticleId[];
}

export async function markRead(d: Deps, ids: readonly string[]): Promise<MarkReadResult> {
  const unique = [...new Set(ids.map((s) => s.trim()).filter((s) => s.length > 0))];
  if (unique.length === 0) return { updated: 0, clamped: false, notFound: [] };
  const r = await d.articles.markRead(
    unique.map((s) => ArticleId.from(s)),
    Instant.from(d.clock.now()),
  );
  return { updated: r.updated, clamped: false, notFound: r.notFound };
}

/**
 * フィード単位の一括既読。
 *
 * before は必ず beforeTimestamp を通す。エージェントは未来の値を渡してくるし、
 * Web UI 側もクライアントの時計がずれていれば未来を送ってくる。
 * スター済みの除外と fetched_at 基準はリポジトリ実装が守る。
 */
export async function markReadInFeed(
  d: Deps,
  input: { feedId: string; before: string },
): Promise<MarkReadResult> {
  const now = d.clock.now();
  const before = BeforeTimestamp.from(input.before, now);
  const updated = await d.articles.markReadInFeedBefore(
    FeedId.from(input.feedId),
    before.value,
    Instant.from(now),
  );
  return { updated, clamped: before.clamped, notFound: [] };
}

export type StarResult =
  | { found: true; id: string; starred: boolean }
  | { found: false; id: string };

export async function setStar(d: Deps, rawId: string, starred: boolean): Promise<StarResult> {
  const id = ArticleId.from(rawId);
  const ok = await d.articles.setStar(id, starred ? Instant.from(d.clock.now()) : null);
  return ok ? { found: true, id: rawId, starred } : { found: false, id: rawId };
}

/** スターのトグル。現在の状態を読んでから反転する。 */
export async function toggleStar(d: Deps, rawId: string): Promise<StarResult> {
  const current = await d.articles.findById(ArticleId.from(rawId));
  if (current === null) return { found: false, id: rawId };
  return setStar(d, rawId, current.starredAt === null);
}

// ---------------------------------------------------------------- 点検

export async function inspectHealth(d: Deps): Promise<Health> {
  return assessHealth(await d.feeds.findAll(), d.clock.now());
}

export async function listFeeds(d: Deps) {
  return d.feeds.findAll();
}
