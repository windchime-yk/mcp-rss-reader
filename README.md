# mcp-rss-reader

Cloudflare Workers 上で動く、自分専用の RSS リーダー。
ブラウザで読む **Web UI** と、Claude などの AI エージェントから使う **MCP サーバー** の二つの入口を持つ。

- 未読の確認・検索・既読・スターは、Web UI と MCP の両方からできる
- 購読の追加は Web UI から行う（MCP からはできない）
- フィードは Cron で毎分1本ずつ取得する
- Web UI も MCP も Cloudflare Access の内側に置き、本人だけが使える

単一ユーザーで使う前提で作っている。複数人で使う仕組み（ユーザーごとの既読状態など）は無い。

## MCP ツール

| ツール | 内容 |
|---|---|
| `list_feeds` | 購読しているフィードの一覧 |
| `get_unread` | 未読記事の一覧（本文なし） |
| `search_articles` | タイトルと本文から記事を検索（本文なし） |
| `get_article` | 記事1件を本文込みで取得 |
| `mark_read` | 記事を既読にする（ID 指定、またはフィード単位） |
| `star_article` / `unstar_article` | スターを付ける・外す（「後で読む」） |
| `check_feed_health` | フィードの取得状況を確認する |

一覧系のツールは本文を返さない。「一覧で絞る → `get_article` で読む」という使い方を想定している。

## 構成

| | |
|---|---|
| ランタイム | Cloudflare Workers（Hono）。無料プランで動く |
| データ | Cloudflare D1 |
| 定期取得 | Cron Triggers（毎分） |
| Web UI | hono/jsx によるサーバーレンダリング |
| MCP | `@modelcontextprotocol/server`（ステートレスな Streamable HTTP） |
| 認証 | Cloudflare Access（Web UI は対話ログイン、MCP はマネージド OAuth） |
| ツール | Cloudflare CLI（`cf`）、Vite、pnpm、Oxc（oxlint / oxfmt）、vitest |

```
src/
  domain/     規則。外部ライブラリにも D1 にも fetch にも依存しない
  app/        ユースケース
  infra/      D1・HTTP・時計の実装
  adapters/   MCP / Web / Cron の入口と、Access の JWT 検証
  lib/        フィードのパーサ・文字コード判定
migrations/   D1 のスキーマ
seed/         ローカル確認用のデータ生成
docs/SPEC.md  仕様と設計判断
```

閲覧・検索・既読・スターは Web UI と MCP の両方から同じ操作ができるので、規則は `domain/` に閉じ込め、二つの入口は薄いアダプタにしている。詳しくは [`docs/SPEC.md`](docs/SPEC.md) を参照。

## 自分の環境で動かす

### 必要なもの

- Cloudflare アカウント（Workers・D1・Zero Trust はどれも無料プランで足りる）
- Cloudflare で管理しているドメイン（Access はカスタムドメインの手前に立つため、`workers.dev` は使わない）
- Node.js 24（`.node-version`）と pnpm 11（`package.json` の `packageManager`）。[proto](https://moonrepo.dev/proto) を使っていれば、どちらもこのファイルから読まれる
- Cloudflare CLI（`cf`）。`pnpm add --global cf` で入れ、`cf auth login` でログインする

### 手順

1. 依存を入れる

   ```bash
   pnpm install
   ```

2. D1 データベースを作る

   ```bash
   cf d1 create --name mcp-rss-reader
   ```

   出力された ID を、`cloudflare.config.ts` の `DB` と、`package.json` の `db:*` scripts に入れる。

3. `cloudflare.config.ts` を自分の環境に合わせる
   - `domains`: 使うカスタムドメイン
   - `ACCESS_TEAM_DOMAIN`: Zero Trust のチームドメイン（`xxx.cloudflareaccess.com`。Zero Trust → Settings → Team name and domain）
   - `ACCESS_AUD`: 手順 5 で作る Access アプリの AUD タグ（Access controls → Applications → アプリの Edit → Additional settings）

4. 本番の D1 にスキーマを適用してデプロイする

   ```bash
   pnpm db:migrate
   pnpm deploy
   ```

5. Cloudflare Access を設定する（ダッシュボードで行う。リポジトリには残らない）
   - カスタムドメイン全体を対象にした Access アプリを1つ作り、自分だけを許可するポリシーを付ける。`/mcp` 用の別アプリや Bypass は置かない
   - そのアプリの Advanced settings で **Managed OAuth** を有効にする
   - **Allowed redirect URIs** に `https://claude.ai/api/mcp/auth_callback` を追加する
   - Claude Code や `mcp-remote` から繋ぐなら **Allow localhost clients** も有効にする

6. 動作を確かめる

   ```bash
   curl -sI -X POST https://<ドメイン>/mcp   # 401 と WWW-Authenticate が返れば OK
   ```

   ブラウザで `https://<ドメイン>/` を開くと Access のログイン画面に飛び、ログインすると未読一覧が出る。購読は `/feeds` から追加する。

GitHub と Workers Builds をつなぐと、main へのマージで自動的にデプロイできる。Workers Builds の設定はダッシュボードにしか無いので、コマンドをここに残す。

| ブランチ | ビルド | デプロイ |
|---|---|---|
| `main` | `npx cf build` | `npx cf deploy --prebuilt`（本番に反映） |
| それ以外 | `npx cf build` | `npx cf workers versions create --prebuilt`（バージョンをアップロードするだけ） |

## MCP クライアントから繋ぐ

| クライアント | 繋ぎ方 |
|---|---|
| claude.ai | 設定のコネクタで、カスタムコネクタとして `https://<ドメイン>/mcp` を追加する。サインイン方法は OAuth、OAuth クライアントは自動登録（DCR）のまま。「連携させる」を押すと Access のログインが開く |
| Claude Desktop | claude.ai で追加したコネクタがそのまま使える。`mcp-remote` などのローカル設定は不要 |
| Claude Code | `claude mcp add --transport http rss https://<ドメイン>/mcp`。初回にブラウザで Access のログインが開く |

マネージド OAuth を有効にする前に claude.ai で連携を試していた場合、古い登録が残っていて「Unknown client ID」になる。コネクタを削除して追加し直すと直る。

## ローカルで開発する

```bash
pnpm cf-typegen         # cloudflare.config.ts から Env の型を生成（.cloudflare/types）
pnpm db:migrate:local   # ローカルの D1 にスキーマを適用
pnpm db:seed:local      # 任意。画面確認用のデータを入れる
pnpm dev
```

ローカルでは Access が前に立たないので、Web UI はそのまま開ける。`/mcp` は Access の JWT が無いので 403 になる。

| 用途 | コマンド |
|---|---|
| まとめて確認（フォーマット・リントと型チェック・テスト） | `pnpm check` |
| リント | `pnpm lint` |
| 整形 | `pnpm format` |
| 型チェック | `pnpm typecheck` |
| テスト | `pnpm test` |
| ミューテーションテスト（全体） | `pnpm test:mutation` |
| ミューテーションテスト（main との差分だけ） | `pnpm test:mutation --since origin/main` |
| ビルド | `pnpm build` |
| デプロイ | `pnpm deploy` |
| ログ（Workers Logs） | `pnpm tail` |
| 本番の D1 に SQL を流す | `pnpm db:console "SELECT ..."` |

PR と main への push では、GitHub Actions が `pnpm check`・`pnpm build`・デプロイの dry-run を実行する。ミューテーションテストは別のワークフローで動く。失敗にするのは、`mutator.config.ts` の `critical` に指定したファイルに検出できない変異があるときだけ。

## ライセンス

[MIT](LICENSE)
