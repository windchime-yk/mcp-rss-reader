# mcp-rss-reader

Cloudflare Workers 上で動く、自分専用の RSS リーダー。
Web UI と MCP サーバーの二つの入口を持つ。

- `SPEC.md` — 仕様
- `TASKS.md` — 作業順序。**まず Phase 1（デプロイして実測）から**

## 構成

```
src/
  domain/     規則。外部ライブラリにも D1 にも fetch にも依存しない
  app/        ユースケース
  infra/      D1・HTTP・時計の実装
  adapters/   MCP / Web / Cron の入口
  lib/        パーサ・文字コード判定・ULID
migrations/
  0001_init.sql
```

閲覧・検索・既読・スターは Web UI と MCP の両方からできる。
同じ操作なので、規則は domain に閉じ込め、両方の入口は薄いアダプタにしている。

ドメイン層は依存が無いので、何もインストールせずにテストが走る:

```
node --experimental-strip-types test-domain.ts
```

## 起動

```
npm install
npx wrangler d1 create mcp-rss-reader   # UUID を wrangler.jsonc に入れる
npm run cf-typegen
npm run db:migrate:local
npm run dev
```

Secrets の設定は無い。`/mcp` の認可は Cloudflare Access のマネージド OAuth が持つので、Worker 側にトークンを置かない。

## claude.ai から繋ぐ（Access のマネージド OAuth）

1. `wrangler.jsonc` の `ACCESS_TEAM_DOMAIN`（`xxx.cloudflareaccess.com`）と `ACCESS_AUD`（`rss.whyk.dev` の Access アプリの AUD タグ）を埋めてデプロイする
2. `rss.whyk.dev` の Access アプリで Managed OAuth を有効にし、Allowed redirect URIs に `https://claude.ai/api/mcp/auth_callback` を入れる。`/mcp` 用の別アプリは置かない
3. claude.ai のコネクタ設定に `https://rss.whyk.dev/mcp` を追加し、「連携させる」を押す → Access でログイン

Claude Desktop（`mcp-remote`）や Claude Code からも、ヘッダ無しで `https://rss.whyk.dev/mcp` を指定すれば同じ流れでログインできる（Access アプリの Allow localhost clients を有効にしておく）。

詳細は `docs/SPEC.md` の「権限・認証」。

## テスト

パーサのテストは別ディレクトリに置いてある（`test-parser.ts`）。
`src/lib/` にコピーして使う場合は import パスを直すこと。
