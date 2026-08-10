/**
 * ポート定義
 *
 * ドメインとユースケースが外側に求めるものの形。
 * 実装は infra 層にある。ここには D1 も fetch も Date も出てこない。
 *
 * Clock を含めているのは、取得ポリシーやバックオフの検証で
 * 時刻を固定したいため。Date.now() を直接呼ぶと単体で試せなくなる。
 */

import type { Article, ArticleSummary } from "./article.ts";
import type { Feed, FeedStateChange } from "./feed.ts";
import type { ArticleId } from "./value-object/article-id.ts";
import type { DedupKey } from "./value-object/dedup-key.ts";
import type { FeedId } from "./value-object/feed-id.ts";
import type { FeedUrl } from "./value-object/feed-url.ts";
import type { Instant } from "./value-object/instant.ts";
import type { Limit } from "./value-object/limit.ts";
import type { SearchTerm } from "./value-object/search-term.ts";

export interface Clock {
  now(): Date;
}

/** 新規記事の投入内容。id はリポジトリ側で採番する。 */
export interface NewArticle {
  readonly feedId: FeedId;
  readonly dedupKey: DedupKey;
  readonly url: string;
  readonly title: string;
  readonly bodyHtml: string | null;
  readonly bodyText: string | null;
  /**
   * 配信日時。**Instant なので ISO に正規化済み**。
   *
   * 生の文字列（RSS の pubDate は RFC 822）のまま保存すると、
   * SQL で日付として比較できず並び替えのキーに使えない。
   * 読めなければ null。
   */
  readonly publishedAt: Instant | null;
}

/** 新規購読の投入内容。id はドメインが採番済み。 */
export interface NewFeed {
  readonly id: FeedId;
  readonly url: FeedUrl;
  readonly title: string | null;
  /** 追加直後に取得対象にするため、現在時刻を入れる */
  readonly nextFetchAt: Instant;
  readonly createdAt: Instant;
}

export interface MarkReadByIdsResult {
  readonly updated: number;
  readonly notFound: readonly ArticleId[];
}

export interface ArticleRepository {
  findUnread(feedId: FeedId | null, limit: Limit): Promise<ArticleSummary[]>;
  search(term: SearchTerm, feedId: FeedId | null, limit: Limit): Promise<ArticleSummary[]>;
  findStarred(limit: Limit): Promise<ArticleSummary[]>;
  findById(id: ArticleId): Promise<Article | null>;
  countUnread(): Promise<number>;

  markRead(ids: readonly ArticleId[], at: Instant): Promise<MarkReadByIdsResult>;
  /** スター済みは対象外。before は丸め済みであること */
  markReadInFeedBefore(feedId: FeedId, before: Instant, at: Instant): Promise<number>;
  setStar(id: ArticleId, at: Instant | null): Promise<boolean>;

  /** 直近の dedup_key。パーサの早期打ち切りに渡す */
  recentDedupKeys(feedId: FeedId, limit: number): Promise<Set<string>>;
}

/** 購読の登録結果。URL の重複は業務上の結果なので例外にしない。 */
export type CreateFeedResult =
  | { created: true; feed: Feed }
  | { created: false; reason: "duplicate"; existing: Feed };

export interface FeedRepository {
  findDue(now: Instant, limit: number): Promise<Feed[]>;
  findAll(): Promise<Feed[]>;
  findById(id: FeedId): Promise<Feed | null>;
  findByUrl(url: FeedUrl): Promise<Feed | null>;
  /**
   * 購読を登録する。
   *
   * URL は UNIQUE。既にあれば作らずに既存を返す。
   * 「もう購読している」は利用者に伝えるべき結果であって障害ではない。
   */
  create(feed: NewFeed): Promise<CreateFeedResult>;
  /** 記事の投入とフィード状態の更新を1単位で行う */
  saveFetchResult(
    feedId: FeedId,
    articles: readonly NewArticle[],
    change: FeedStateChange,
    fetchedAt: Instant,
  ): Promise<{ statements: number; rowsWritten: number }>;
  /** 取得できなかった場合の状態更新のみ */
  saveStateChange(feedId: FeedId, change: FeedStateChange): Promise<void>;
}

/** 取得とパースの結果。infra 層が HTTP と文字コードとパーサを隠す。 */
export type FetchedFeed =
  | {
      kind: "updated";
      etag: string | null;
      lastModified: string | null;
      articles: NewArticle[];
      /**
       * 計測とログ用。
       *
       * CPU time が予算（無料プランの Cron で 10ms）に収まっているかを
       * 見るのが目的なので、**待ち時間と CPU を混ぜない**。
       * fetchMs は本文の受信待ちで CPU time には含まれない。
       * cpuMs（= decode + parse + strip）が予算と比べるべき数値。
       */
      diagnostics: {
        bytes: number;
        encoding: string;
        encodingFellBack: boolean;
        scanned: number;
        skipped: number;
        stoppedEarly: boolean;
        isAtom: boolean;
        /** 本文の受信待ち。CPU time には含まれない */
        fetchMs: number;
        /** 文字コード判定とデコード */
        decodeMs: number;
        /** XML の走査 */
        parseMs: number;
        /** 本文からタグを剥がして body_text を作る */
        stripMs: number;
        /** 上3つの合計。予算と比べるのはこれ */
        cpuMs: number;
      };
    }
  | { kind: "notModified" }
  | { kind: "httpError"; status: number }
  | { kind: "networkError"; message: string }
  | { kind: "parseError"; message: string };

export interface FeedFetcher {
  fetch(feed: Feed, knownKeys: Set<string>): Promise<FetchedFeed>;
}
