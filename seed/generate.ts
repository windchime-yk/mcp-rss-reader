/**
 * ローカル確認用の投入データを組み立てる。
 *
 *   pnpm db:seed:local
 *
 * SQL は標準出力へ出す。ファイルへの書き出しはシェルのリダイレクトに
 * 任せることで、この script は Node の型（node:fs）に依存せずに済む。
 * 説明用の出力は標準エラーへ回して SQL に混ざらないようにする。
 *
 * ID を手で書けないので生成する。ArticleId / FeedId は ULID しか
 * 受け付けないため（26文字の Crockford Base32）、適当な文字列を
 * 入れるとフィード一覧の読み込み時に弾かれる。
 *
 * 画面の状態を一通り確認できる並びにしてある:
 *  - 本文があるもの / 要約のみ（元サイトへ案内される）
 *  - 未読 / 既読 / スター済み（スターは未読から外れる）
 *  - 正常なフィード / 失敗中 / 停止中（一覧の状態表示と通知）
 *
 * 実行するたびに articles と feeds を空にしてから入れ直す。
 * ローカルの確認用なので、積み増しより再現性を優先する。
 */

import { ulid } from "@std/ulid";

const now = new Date();
const iso = (minutesAgo: number) => new Date(now.getTime() - minutesAgo * 60_000).toISOString();

const q = (v: string | null) => (v === null ? "NULL" : `'${v.replaceAll("'", "''")}'`);

/**
 * ダミーの URL 接頭辞。消す対象の判定にも使う。
 * 画面から追加した実フィードと混ざらないよう example.com に固定する。
 */
const DUMMY_PREFIX = "https://example.com/";

/**
 * ダミーの next_fetch_at。取得キューに永久に乗せない。
 *
 * example.com は RSS を返さないので、取得対象になると毎ティック
 * httpError で失敗し、失敗回数を溜めたうえ FEEDS_PER_TICK=1 の
 * 取得枠を実フィードから奪ってしまう。ダミーは画面の状態表示を
 * 確認するためだけのものなので、取得はさせない。
 */
const NEVER_FETCH = "2099-01-01T00:00:00.000Z";

interface FeedRow {
  id: string;
  url: string;
  title: string;
  enabled: 0 | 1;
  failures: number;
  lastSuccessAt: string | null;
  lastError: string | null;
  disabledAt: string | null;
}

interface ArticleRow {
  id: string;
  feedId: string;
  dedupKey: string;
  url: string;
  title: string;
  bodyHtml: string | null;
  publishedAt: string | null;
  fetchedAt: string;
  readAt: string | null;
  starredAt: string | null;
}

const healthy: FeedRow = {
  id: ulid(),
  url: "https://example.com/healthy.xml",
  title: "正常なブログ",
  enabled: 1,
  failures: 0,
  lastSuccessAt: iso(10),
  lastError: null,
  disabledAt: null,
};

const failing: FeedRow = {
  id: ulid(),
  url: "https://example.com/failing.xml",
  title: "失敗中のブログ",
  enabled: 1,
  failures: 2,
  lastSuccessAt: iso(180),
  lastError: "HTTP 503",
  disabledAt: null,
};

const disabled: FeedRow = {
  id: ulid(),
  url: "https://example.com/gone.xml",
  title: "停止したブログ",
  enabled: 0,
  failures: 12,
  lastSuccessAt: iso(60 * 24 * 30),
  lastError: "HTTP 404",
  disabledAt: iso(60 * 24 * 7),
};

const feeds = [healthy, failing, disabled];

const articles: ArticleRow[] = [
  {
    id: ulid(),
    feedId: healthy.id,
    dedupKey: "healthy-1",
    url: "https://example.com/healthy/1",
    title: "本文つきの記事",
    bodyHtml: "<p>これは本文です。<strong>強調</strong>も含みます。</p>",
    publishedAt: iso(30),
    fetchedAt: iso(10),
    readAt: null,
    starredAt: null,
  },
  {
    id: ulid(),
    feedId: healthy.id,
    dedupKey: "healthy-2",
    url: "https://example.com/healthy/2",
    title: "要約のみの記事（元サイトへ案内される）",
    bodyHtml: null,
    publishedAt: iso(45),
    fetchedAt: iso(10),
    readAt: null,
    starredAt: null,
  },
  {
    id: ulid(),
    feedId: healthy.id,
    dedupKey: "healthy-3",
    url: "https://example.com/healthy/3",
    title: "既読の記事（未読一覧に出ない）",
    bodyHtml: "<p>読み終わった記事。</p>",
    publishedAt: iso(120),
    fetchedAt: iso(100),
    readAt: iso(90),
    starredAt: null,
  },
  {
    id: ulid(),
    feedId: healthy.id,
    dedupKey: "healthy-4",
    url: "https://example.com/healthy/4",
    title: "スター済みの記事（未読から外れる）",
    bodyHtml: "<p>後で読む。</p>",
    publishedAt: iso(150),
    fetchedAt: iso(140),
    readAt: null,
    starredAt: iso(130),
  },
  {
    id: ulid(),
    feedId: failing.id,
    dedupKey: "failing-1",
    url: "https://example.com/failing/1",
    title: "失敗中フィードの記事",
    bodyHtml: "<p>取得が失敗し始める前に入った記事。</p>",
    publishedAt: iso(200),
    fetchedAt: iso(180),
    readAt: null,
    starredAt: null,
  },
];

const lines = [
  "-- pnpm db:seed:local が生成したファイル。手で編集しない",
  "-- 生成元: seed/generate.ts",
  "",
  `-- 消すのは ${DUMMY_PREFIX} のダミーだけ。`,
  "-- 全消しにすると、画面から追加した実フィードまで巻き込む",
  `DELETE FROM articles WHERE feed_id IN (SELECT id FROM feeds WHERE url LIKE '${DUMMY_PREFIX}%');`,
  `DELETE FROM feeds WHERE url LIKE '${DUMMY_PREFIX}%';`,
  "",
  ...feeds.map(
    (f) =>
      `INSERT INTO feeds (id, url, title, etag, last_modified, enabled, consecutive_failures, last_success_at, last_error, disabled_at, next_fetch_at, created_at) VALUES (${q(f.id)}, ${q(f.url)}, ${q(f.title)}, NULL, NULL, ${f.enabled}, ${f.failures}, ${q(f.lastSuccessAt)}, ${q(f.lastError)}, ${q(f.disabledAt)}, ${q(NEVER_FETCH)}, ${q(iso(60 * 24))});`,
  ),
  "",
  ...articles.map(
    (a) =>
      `INSERT INTO articles (id, feed_id, dedup_key, url, title, body_html, body_text, published_at, fetched_at, read_at, starred_at) VALUES (${q(a.id)}, ${q(a.feedId)}, ${q(a.dedupKey)}, ${q(a.url)}, ${q(a.title)}, ${q(a.bodyHtml)}, ${q(
        a.bodyHtml === null
          ? null
          : a.bodyHtml
              .replaceAll(/<[^>]+>/g, " ")
              .replaceAll(/\s+/g, " ")
              .trim(),
      )}, ${q(a.publishedAt)}, ${q(a.fetchedAt)}, ${q(a.readAt)}, ${q(a.starredAt)});`,
  ),
  "",
];

// SQL は標準出力。呼び出し側が seed/local.sql へリダイレクトする
console.log(lines.join("\n"));

// 以下は説明。標準エラーなので SQL には混ざらない
console.error("seed/local.sql を生成しました");
console.error("");
console.error(
  "  未読一覧に出る記事:",
  articles.filter((a) => !a.readAt && !a.starredAt).length,
  "件",
);
console.error("  本文を開ける記事  :", articles.find((a) => a.bodyHtml !== null)?.id);
console.error("  要約のみの記事    :", articles.find((a) => a.bodyHtml === null)?.id);
console.error("  正常なフィード    :", healthy.id);
console.error("  停止したフィード  :", disabled.id);
