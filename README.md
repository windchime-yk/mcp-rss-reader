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
npx wrangler secret put MCP_TOKEN
npm run dev
```

## テスト

パーサのテストは別ディレクトリに置いてある（`test-parser.ts`）。
`src/lib/` にコピーして使う場合は import パスを直すこと。
