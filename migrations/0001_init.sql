-- 初期スキーマ
--
-- 設計上の要点:
--  * 記事の主キーは ULID。guid は任意文字列なので MCP の引数には向かない
--  * 重複判定は dedup_key（guid、無ければ正規化 link のハッシュ）で行う
--  * 未読の定義は read_at IS NULL AND starred_at IS NULL
--    （スター済みは「後で読む」として未読一覧・未読数から除外する）

CREATE TABLE feeds (
  id                   TEXT PRIMARY KEY,          -- ULID
  url                  TEXT NOT NULL UNIQUE,
  title                TEXT,
  etag                 TEXT,
  last_modified        TEXT,
  enabled              INTEGER NOT NULL DEFAULT 1,
  consecutive_failures INTEGER NOT NULL DEFAULT 0,
  last_success_at      TEXT,
  last_error           TEXT,
  disabled_at          TEXT,
  next_fetch_at        TEXT NOT NULL,
  created_at           TEXT NOT NULL
);

-- Cron が毎分引くクエリ用。
-- WHERE enabled = 1 AND next_fetch_at <= ? ORDER BY next_fetch_at LIMIT 1
CREATE INDEX idx_feeds_due ON feeds (enabled, next_fetch_at);

CREATE TABLE articles (
  id           TEXT PRIMARY KEY,   -- ULID（内部ID・MCPに露出）
  feed_id      TEXT NOT NULL REFERENCES feeds (id) ON DELETE CASCADE,
  dedup_key    TEXT NOT NULL,      -- guid、なければ正規化 link のハッシュ
  url          TEXT NOT NULL,      -- 生URL（正規化前）
  title        TEXT NOT NULL,
  body_html    TEXT,               -- RSS に入っていた本文をそのまま
  body_text    TEXT,               -- タグを剥がしたもの（LIKE 検索の対象）
  published_at TEXT,
  fetched_at   TEXT NOT NULL,
  read_at      TEXT,
  starred_at   TEXT,
  UNIQUE (feed_id, dedup_key)
);

-- 未読一覧・未読数・フィード単位の一括既読が引く経路
CREATE INDEX idx_articles_unread
  ON articles (feed_id, read_at, starred_at, fetched_at);

-- 早期打ち切り用に直近の dedup_key を引く経路
CREATE INDEX idx_articles_recent
  ON articles (feed_id, fetched_at DESC);

-- スター一覧
CREATE INDEX idx_articles_starred
  ON articles (starred_at)
  WHERE starred_at IS NOT NULL;
