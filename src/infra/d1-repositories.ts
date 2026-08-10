/**
 * D1 によるリポジトリ実装
 *
 * SQL はこのファイルにだけ置く。
 * 業務ルールは domain/ にあるので、ここは翻訳に徹する。
 *
 * D1 の制約:
 *  - バウンドパラメータは 1クエリ 100 個まで（SQLite の 999 ではない）
 *  - 1 Worker 実行あたりのクエリ数は無料プランで 50
 *  - SQL 文の最大長は 100KB
 *  - トランザクションは無い。batch() が1単位として扱われる
 */

import { SQL_IS_UNREAD, type Article, type ArticleSummary } from "../domain/article.ts";
import type { Feed, FeedStateChange } from "../domain/feed.ts";
import type {
  ArticleRepository,
  CreateFeedResult,
  FeedRepository,
  MarkReadByIdsResult,
} from "../domain/ports.ts";
import { ArticleId } from "../domain/value-object/article-id.ts";
import { DedupKey } from "../domain/value-object/dedup-key.ts";
import { FeedId } from "../domain/value-object/feed-id.ts";
import { Instant } from "../domain/value-object/instant.ts";
import type { Limit } from "../domain/value-object/limit.ts";
import type { SearchTerm } from "../domain/value-object/search-term.ts";

/** articles の INSERT で使う列数。100 / 9 = 11 行が1文の上限 */
const ARTICLE_COLUMNS = 9;
export const INSERT_CHUNK_SIZE = Math.floor(100 / ARTICLE_COLUMNS); // = 11

/** IN 句に並べる ID の上限。now などの分を引いて余裕を持たせる */
const ID_CHUNK_SIZE = 90;

function chunk<T>(xs: readonly T[], size: number): T[][] {
  const out: T[][] = [];
  for (let i = 0; i < xs.length; i += size) out.push(xs.slice(i, i + size));
  return out;
}

const SUMMARY_COLUMNS = `a.id, a.feed_id, a.title, a.published_at, a.fetched_at, a.starred_at, f.title AS feed_title`;

/**
 * 一覧の並び順。
 *
 * `fetched_at` だけでは足りない。1回の取得で入った記事は**全部が同じ
 * fetched_at** になるため、50件が同値になり順序が未定義になる。
 * SQLite は同値の解決を実行計画に委ねるので、絞り込みの有無で
 * 別の実行計画が選ばれると、同じ50件から違う20件が返る。
 * 実際に「未読一覧は最新・フィード絞り込みは3月の記事」が起きた。
 *
 * そこで取得の束の中は配信日時で決着させる。`published_at` は ISO で
 * 保存しているので文字列比較がそのまま時系列になる（生の RFC 822 だと
 * 曜日名の辞書順になって機能しない）。
 *
 * 主キーを `fetched_at` のままにしているのは、配信側が未来日付を
 * 入れることがあるため。`published_at` を主キーにすると、そういう記事が
 * 一覧の先頭に居座る。束をまたぐ順序は取得順に任せる。
 *
 * 末尾の `a.id` は最後の保険。ULID は挿入順＝フィードの並び順（新しい順）
 * なので昇順で新しい方が先に来る。これが無いと同値のときに再発する。
 */
const UNREAD_ORDER = `a.fetched_at DESC, COALESCE(a.published_at, '') DESC, a.id ASC`;

interface SummaryRow {
  id: string;
  feed_id: string;
  title: string;
  published_at: string | null;
  fetched_at: string;
  starred_at: string | null;
  feed_title: string | null;
}

function toSummary(r: SummaryRow): ArticleSummary {
  return {
    id: ArticleId.from(r.id),
    feedId: FeedId.from(r.feed_id),
    feedTitle: r.feed_title,
    title: r.title,
    // published_at はフィードが配信した生の文字列（RSS の pubDate は RFC 822）。
    // ISO とは限らないので、読めなければ null に倒す
    publishedAt: Instant.parseNullable(r.published_at),
    // このアプリが書いた列なので ISO であることを前提にしてよい
    fetchedAt: Instant.restore(r.fetched_at),
    starredAt: Instant.parseNullable(r.starred_at),
  };
}

interface FeedRow {
  id: string;
  url: string;
  title: string | null;
  etag: string | null;
  last_modified: string | null;
  enabled: number;
  consecutive_failures: number;
  last_success_at: string | null;
  last_error: string | null;
  disabled_at: string | null;
  next_fetch_at: string;
}

function toFeed(r: FeedRow): Feed {
  return {
    id: FeedId.from(r.id),
    url: r.url,
    title: r.title,
    etag: r.etag,
    lastModified: r.last_modified,
    enabled: r.enabled === 1,
    consecutiveFailures: r.consecutive_failures,
    lastSuccessAt: Instant.parseNullable(r.last_success_at),
    lastError: r.last_error,
    disabledAt: Instant.parseNullable(r.disabled_at),
    nextFetchAt: Instant.restore(r.next_fetch_at),
  };
}

/** LIKE のワイルドカードを無効化する。ESCAPE 句とセットで使う。 */
function escapeLike(s: string): string {
  return s.replace(/[\\%_]/g, (m) => "\\" + m);
}

// ---------------------------------------------------------------- 記事

export function createArticleRepository(db: D1Database): ArticleRepository {
  return {
    async findUnread(feedId, limit) {
      const where = feedId ? `${SQL_IS_UNREAD} AND a.feed_id = ?` : SQL_IS_UNREAD;
      const stmt = db.prepare(
        `SELECT ${SUMMARY_COLUMNS}
           FROM articles a JOIN feeds f ON f.id = a.feed_id
          WHERE ${where}
          ORDER BY ${UNREAD_ORDER}
          LIMIT ?`,
      );
      const bound = feedId ? stmt.bind(feedId.value, limit.value) : stmt.bind(limit.value);
      const { results } = await bound.all<SummaryRow>();
      return (results ?? []).map(toSummary);
    },

    async search(term: SearchTerm, feedId, limit) {
      // 対象は body_text（タグを剥がした列）。
      // body_html を対象にすると class や img が全記事にヒットする。
      const pattern = `%${escapeLike(term.value)}%`;
      const where = feedId
        ? `(a.title LIKE ?1 ESCAPE '\\' OR a.body_text LIKE ?1 ESCAPE '\\') AND a.feed_id = ?2`
        : `(a.title LIKE ?1 ESCAPE '\\' OR a.body_text LIKE ?1 ESCAPE '\\')`;
      const stmt = db.prepare(
        `SELECT ${SUMMARY_COLUMNS}
           FROM articles a JOIN feeds f ON f.id = a.feed_id
          WHERE ${where}
          ORDER BY ${UNREAD_ORDER}
          LIMIT ${feedId ? "?3" : "?2"}`,
      );
      const bound = feedId
        ? stmt.bind(pattern, feedId.value, limit.value)
        : stmt.bind(pattern, limit.value);
      const { results } = await bound.all<SummaryRow>();
      return (results ?? []).map(toSummary);
    },

    async findStarred(limit: Limit) {
      const { results } = await db
        .prepare(
          `SELECT ${SUMMARY_COLUMNS}
             FROM articles a JOIN feeds f ON f.id = a.feed_id
            WHERE a.starred_at IS NOT NULL
            ORDER BY a.starred_at DESC, a.id ASC
            LIMIT ?`,
        )
        .bind(limit.value)
        .all<SummaryRow>();
      return (results ?? []).map(toSummary);
    },

    async findById(id) {
      const r = await db
        .prepare(
          `SELECT ${SUMMARY_COLUMNS}, a.dedup_key, a.url, a.body_html, a.body_text, a.read_at
             FROM articles a JOIN feeds f ON f.id = a.feed_id
            WHERE a.id = ?`,
        )
        .bind(id.value)
        .first<
          SummaryRow & {
            dedup_key: string;
            url: string;
            body_html: string | null;
            body_text: string | null;
            read_at: string | null;
          }
        >();
      if (!r) return null;
      return {
        ...toSummary(r),
        dedupKey: DedupKey.from(r.dedup_key),
        url: r.url,
        bodyHtml: r.body_html,
        bodyText: r.body_text,
        readAt: Instant.parseNullable(r.read_at),
      } satisfies Article;
    },

    async countUnread() {
      const row = await db
        .prepare(`SELECT COUNT(*) AS n FROM articles a WHERE ${SQL_IS_UNREAD}`)
        .first<{ n: number }>();
      return row?.n ?? 0;
    },

    async markRead(ids, at): Promise<MarkReadByIdsResult> {
      const found = new Set<string>();
      let updated = 0;
      for (const group of chunk(ids, ID_CHUNK_SIZE)) {
        const raw = group.map((id) => id.value);
        const ph = group.map(() => "?").join(",");
        const { results } = await db
          .prepare(`SELECT id FROM articles WHERE id IN (${ph})`)
          .bind(...raw)
          .all<{ id: string }>();
        for (const r of results ?? []) found.add(r.id);

        const res = await db
          .prepare(`UPDATE articles SET read_at = ? WHERE read_at IS NULL AND id IN (${ph})`)
          .bind(at.value, ...raw)
          .run();
        updated += res.meta?.changes ?? 0;
      }
      return { updated, notFound: ids.filter((id) => !found.has(id.value)) };
    },

    async markReadInFeedBefore(feedId, before, at) {
      // 基準列は fetched_at。published_at は配信側が未来日付を入れることがある。
      // スター済みは除外する（一括既読で read_at が入ると
      // スターを外しても未読に戻らなくなるため）。
      const res = await db
        .prepare(
          `UPDATE articles
              SET read_at = ?
            WHERE feed_id = ?
              AND read_at IS NULL
              AND starred_at IS NULL
              AND fetched_at <= ?`,
        )
        .bind(at.value, feedId.value, before.value)
        .run();
      return res.meta?.changes ?? 0;
    },

    async setStar(id, at) {
      const res = await db
        .prepare(`UPDATE articles SET starred_at = ? WHERE id = ?`)
        .bind(at?.value ?? null, id.value)
        .run();
      return (res.meta?.changes ?? 0) > 0;
    },

    async recentDedupKeys(feedId, limit) {
      const { results } = await db
        .prepare(
          `SELECT dedup_key FROM articles
            WHERE feed_id = ?
            ORDER BY fetched_at DESC
            LIMIT ?`,
        )
        .bind(feedId.value, limit)
        .all<{ dedup_key: string }>();
      return new Set((results ?? []).map((r) => r.dedup_key));
    },
  };
}

// ---------------------------------------------------------------- フィード

function stateChangeStatement(
  db: D1Database,
  feedId: FeedId,
  c: FeedStateChange,
): D1PreparedStatement {
  return db
    .prepare(
      `UPDATE feeds
          SET consecutive_failures = ?, enabled = ?, disabled_at = ?,
              last_success_at = ?, last_error = ?, next_fetch_at = ?,
              etag = ?, last_modified = ?
        WHERE id = ?`,
    )
    .bind(
      c.consecutiveFailures,
      c.enabled ? 1 : 0,
      c.disabledAt?.value ?? null,
      c.lastSuccessAt?.value ?? null,
      c.lastError,
      c.nextFetchAt.value,
      c.etag,
      c.lastModified,
      feedId.value,
    );
}

export function createFeedRepository(db: D1Database): FeedRepository {
  return {
    async findDue(now, limit) {
      const { results } = await db
        .prepare(
          `SELECT * FROM feeds
            WHERE enabled = 1 AND next_fetch_at <= ?
            ORDER BY next_fetch_at ASC
            LIMIT ?`,
        )
        .bind(now.value, limit)
        .all<FeedRow>();
      return (results ?? []).map(toFeed);
    },

    async findAll() {
      const { results } = await db
        .prepare(`SELECT * FROM feeds ORDER BY COALESCE(title, url)`)
        .all<FeedRow>();
      return (results ?? []).map(toFeed);
    },

    async findByUrl(url) {
      const r = await db
        .prepare(`SELECT * FROM feeds WHERE url = ?`)
        .bind(url.value)
        .first<FeedRow>();
      return r ? toFeed(r) : null;
    },

    /**
     * INSERT OR IGNORE で入れて、書けたかどうかを changes で見る。
     *
     * 先に SELECT して存在確認する方法は、確認と INSERT の間に
     * 別の実行が入ると UNIQUE 違反で落ちる。D1 にトランザクションは
     * 無いので、UNIQUE 制約自体に判定させるほうが確実。
     */
    async create(feed): Promise<CreateFeedResult> {
      const res = await db
        .prepare(
          `INSERT OR IGNORE INTO feeds
             (id, url, title, enabled, consecutive_failures, next_fetch_at, created_at)
           VALUES (?, ?, ?, 1, 0, ?, ?)`,
        )
        .bind(
          feed.id.value,
          feed.url.value,
          feed.title,
          feed.nextFetchAt.value,
          feed.createdAt.value,
        )
        .run();

      const row = await db
        .prepare(`SELECT * FROM feeds WHERE url = ?`)
        .bind(feed.url.value)
        .first<FeedRow>();
      if (!row) throw new Error("購読の登録直後に読み出せませんでした");

      const stored = toFeed(row);
      return (res.meta?.changes ?? 0) > 0
        ? { created: true, feed: stored }
        : { created: false, reason: "duplicate", existing: stored };
    },

    async findById(id) {
      const r = await db
        .prepare(`SELECT * FROM feeds WHERE id = ?`)
        .bind(id.value)
        .first<FeedRow>();
      return r ? toFeed(r) : null;
    },

    /**
     * 記事の投入とフィード状態の更新を1つの batch にまとめる。
     *
     * batch は1単位として扱われるので、失敗すれば next_fetch_at も進まない。
     * 次のティックが自然に再試行する。
     * INSERT OR IGNORE と UNIQUE(feed_id, dedup_key) により冪等。
     */
    async saveFetchResult(feedId, articles, change, fetchedAt) {
      const stmts: D1PreparedStatement[] = [];

      for (const group of chunk(articles, INSERT_CHUNK_SIZE)) {
        const placeholders = group.map(() => "(?,?,?,?,?,?,?,?,?)").join(",");
        const binds: unknown[] = [];
        for (const a of group) {
          binds.push(
            // 採番の方式はドメインが決める。ここは値を取り出すだけ
            ArticleId.generate().value,
            feedId.value,
            a.dedupKey.value,
            a.url,
            a.title,
            a.bodyHtml,
            a.bodyText,
            a.publishedAt?.value ?? null,
            fetchedAt.value,
          );
        }
        stmts.push(
          db
            .prepare(
              `INSERT OR IGNORE INTO articles
               (id, feed_id, dedup_key, url, title, body_html, body_text, published_at, fetched_at)
             VALUES ${placeholders}`,
            )
            .bind(...binds),
        );
      }

      stmts.push(stateChangeStatement(db, feedId, change));
      const results = await db.batch(stmts);

      return {
        statements: results.length,
        rowsWritten: results.reduce((n, r) => n + (r.meta?.rows_written ?? 0), 0),
      };
    },

    async saveStateChange(feedId, change) {
      await stateChangeStatement(db, feedId, change).run();
    },
  };
}
