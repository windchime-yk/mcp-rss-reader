# TASKS

`SPEC.md` が仕様、この文書が作業順序。上から順に進める。

Phase 1 が最優先。ここで想定が外れると Cron の設計に戻ることになるので、
Phase 2 以降を作り込む前に必ず通すこと。

---

## Phase 0 — セットアップ

- [ ] `pnpm install`、`cf auth login`
- [ ] `cf d1 create --name mcp-rss-reader` を実行し、出力された ID を
      `cloudflare.config.ts` と `package.json` の `db:*` scripts に入れる
- [ ] `pnpm cf-typegen` で `.cloudflare/types/index.d.ts` を生成する
      （`Env` 型がこれで埋まる。`ACCESS_TEAM_DOMAIN` / `ACCESS_AUD` /
      `FETCH_INTERVAL_MIN` / `FEEDS_PER_TICK` / `DB` が含まれることを確認）
- [ ] `npm run db:migrate:local` でローカルにスキーマを適用
- [ ] `npm run typecheck` を通す
- [ ] `node --experimental-strip-types test-domain.ts` が通る
      （ドメイン層は依存が無いので install 前でも走る）
- [ ] `htmlparser2` が `nodejs_compat` 無しで動くか確認する。
      動くなら `cloudflare.config.ts` の `compatibilityFlags` を外す（バンドルが縮む）

## Phase 1 — デプロイして実測する【最優先】

目的は3つの未検証事項を潰すこと。フィード1本で足りる。

- [ ] `npm run db:migrate` で本番にスキーマを適用
- [ ] `npm run deploy`
- [ ] 実フィードを1本登録する
      ```
      npm run db:console -- "INSERT INTO feeds (id,url,enabled,consecutive_failures,next_fetch_at,created_at)
        VALUES ('01ABC...', 'https://example.com/feed.xml', 1, 0, datetime('now'), datetime('now'))"
      ```
      （id は26文字の ULID。適当な一意文字列でも動く）
- [ ] `npm run tail` で Cron のログを見る

### 確認すること

- [ ] **CPU time が 10ms に収まるか**
      ログの `ms.cpuish`（decode + parse）と、ダッシュボードの CPU time を見る。
      超えるなら `FEEDS_PER_TICK` は既に 1 なので、次の手は
      「フィードのサイズ上限を設けて大きいものだけ別扱い」か「有料プラン」。
- [ ] **`TextDecoder` が Shift_JIS / EUC-JP を通すか**
      ログの `encodingFellBack` が `true` なら未対応。
      日本語フィードで文字化けが出ないかも目視で確認する。
      未対応だった場合は非UTF-8フィードを諦めるか、デコーダを別途用意する。
- [ ] **D1 batch の各文がクエリ数にカウントされるか**
      ログの `statements` と `rowsWritten` を照合する。
      カウントされる場合、1回のインポート上限は約550行（無料プラン50クエリ ÷ 11行/文）。
      超えそうなら `parseFeed` に `maxItems` を渡して分割する。
- [ ] 実フィードを20本登録し、数時間放置してから
      `check_feed_health` 相当のクエリで失敗が出ていないか見る
- [ ] 壊れたフィード・巨大なフィードでも `skipped` が想定内か

### 計測が終わったら

- [ ] `src/adapters/scheduled.ts` の計測ログを削るか、レベルを下げる

## Phase 2 — 仕上げと動作確認

MCP ツールと Web UI の主要画面は骨組みに含まれている。
残りは動作確認と、抜けている機能の追加。

### MCP クライアントから繋ぐ

- [ ] Claude Code から接続して全ツールを一通り叩く
      ```
      claude mcp add --transport http rss https://rss.whyk.dev/mcp
      ```
      （Access のマネージド OAuth でブラウザログインが開く。
      Access アプリの Allow localhost clients を有効にしておく）
- [ ] Claude Desktop のローカル MCP サーバー設定を、`mcp-remote` のヘッダ無しに書き換えて繋ぎ直す
      （#3 のサービストークンのヘッダは不要になる。初回にブラウザで Access ログインが開く）
      ```jsonc
      {
        "mcpServers": {
          "rss": {
            "command": "npx",
            "args": ["-y", "mcp-remote", "https://rss.whyk.dev/mcp"]
          }
        }
      }
      ```
- [ ] claude.ai のカスタムコネクタで繋がるか確認する（Issue #5）
      （失敗の報告がある組み合わせ。繋がらなければ SPEC「権限・認証」の注意を見る）
- [ ] `mark_read` に `feed_id` だけ渡して、`before_timestamp` 必須のエラーが返るか
- [ ] `before_timestamp` に `9999-12-31T00:00:00Z` を渡してクランプされるか
- [ ] スター済みの記事が一括既読で残るか

これらの規則自体は `test-domain.ts` で検証済み。ここで見るのは配線が正しいか。

### Web UI

- [ ] 各画面を実機で確認する（`/`, `/search`, `/starred`, `/articles/:id`, `/feeds`）
- [ ] 既読トグルで行が畳まれ、未読カウンタが減るか
- [ ] スマートフォン幅での表示崩れがないか
- [ ] キーボード操作でフォーカスが見えるか

### 未実装の機能

- [ ] **フィードの追加・削除**（追加は Web UI で実装済み。削除は未実装）
      - 追加時は URL の疎通と形式（RSS/Atom）を検証する
      - 初回取得で全件取り込み、**未読のまま**積む
      - 削除は `ON DELETE CASCADE` で記事も消える
- [ ] **フィード単位の一括既読ボタン**
      API (`POST /api/feeds/:id/read-all?before=`) は実装済み。
      UI 側の導線が無い。`before` には画面を描画した時刻を渡すこと
- [ ] ページング（現状は上限50件で打ち切り、続きを見る手段が無い）

### 認証

**`/mcp` を Bypass にしてはいけない。** Worker は JWT を検証するが、Access が最初の関門であることに変わりはない。

**main へのマージで本番に自動デプロイされる（Workers Builds）。この順番で行うこと。**
#3 の Service Auth 構成からの移行では、デプロイした時点で Claude Desktop（`mcp-remote` + Service Token）が切れる。
Service Token 経由の JWT には `email` が無く、Worker が 403 で弾くため。
また `/mcp` の Service Auth アプリが残っている間は claude.ai の OAuth も始まらない。
デプロイから手順 4 までの間はどちらからも繋がらないので、続けて行う。

1. [ ] `rss.whyk.dev` の Access アプリで Managed OAuth を有効にし、
       Allowed redirect URIs に `https://claude.ai/api/mcp/auth_callback` を入れる。
       `mcp-remote` / Claude Code 用に Allow localhost clients も有効にする
       （詳細は SPEC「権限・認証」）
2. [ ] マージ前に、Managed OAuth が効いているかをドメインのルートで確かめる
       （`/mcp` はまだ Service Auth アプリの判定なので `/` で見る）
       ```
       curl -sI -X POST https://rss.whyk.dev/   # → 401 + WWW-Authenticate（302 なら効いていない）
       ```
3. [ ] マージする（自動でデプロイされる）
4. [ ] すぐに `rss.whyk.dev/mcp` の Access アプリ（#3 の Service Auth）を削除する。
       残っていると `/mcp` だけそちらの判定になる
5. [ ] 未認証で `/mcp` を叩き、Access が 401 と `WWW-Authenticate` を返すか
       （200 なら Access が効いていない。302 なら Managed OAuth が効いていない）
6. [ ] Claude Desktop・claude.ai から繋ぎ直す（上の「MCP クライアントから繋ぐ」）
7. [ ] 両方の接続を確認してから、不要になった Service Token を Zero Trust から削除する。
       **確認前に消さないこと。** 戻すときに同じトークンを使える

戻し方: PR を revert して main に入れる（自動でデプロイされる）→ `rss.whyk.dev/mcp` の
Access アプリを作り直し、残しておいた Service Token の Service Auth ポリシーを載せる →
Claude Desktop の `mcp-remote` に `--header` を戻す。

## Phase 3 — 必要になったら

- [ ] FTS5 への移行（`search_articles` の体感が悪化してから）
      - 仮想テーブルを含む DB は**エクスポートできない**。バックアップ手段が変わる
      - Time Travel（無料プラン7日）は別系統なので残る
      - 組み込みトークナイザは CJK を扱えない。`trigram` は2文字語を
        インデックスできないので短い語は LIKE にフォールバックするか、
        `Intl.Segmenter` で格納側と検索側に同じ分割をかける
      - FTS5 はハイフンを NOT 演算子として解釈する。`claude-code` のような
        語で壊れるのでクエリのサニタイズが必須
      - Drizzle Kit は `CREATE VIRTUAL TABLE` に未対応。生 SQL で書く
      - **着手前に小さいテーブルで FTS5 が D1 で使えることを確認する**
        （使えないと書いている記事があり、情報が食い違っている）
- [ ] 記事の保持ポリシー
      無料プランの D1 は 500MB 上限。年110MB程度の見込みで4〜5年分の余裕がある。
      逼迫してきたら古い記事の `body_html` だけ削る（行は残す。
      行ごと消すと `dedup_key` も消えて、まだフィードに残っている記事が
      新規として復活し、既読が未読に戻る）
- [ ] OPML のインポート/エクスポート

---

## 変更してはいけない設計判断

理由があって決めたもの。変えるときは SPEC.md の該当箇所も直すこと。

- **記事の主キーは ULID**。`guid` を露出 ID にしない
  （任意文字列で長く、LLM が壊しやすい。配信側が `guid` を変えても
  内部 ID が動かないので既読が保たれる）
- **重複判定は `dedup_key`**（`guid`、無ければ正規化 link のハッシュ）
- **URL 正規化は denylist 方式**。`utm_*` / `fbclid` / `gclid` と
  フラグメントだけ落とす。`?p=123` のような identity を消さない
  （重複が出るのは気づけるが、別記事の同一視は記事が静かに消えて気づけない）
- **実サイトの本文再取得はしない**。RSS に入っている分だけ保存する
- **一覧系ツールは本文を返さない**
- **フィード単位の一括既読は `before_timestamp` 必須**、全体一括は無し
- **スター済みは未読一覧・未読数から除外**し、一括既読でもスキップする
- **`/mcp` は Cloudflare Access のマネージド OAuth で守る**。ドメイン全体を1つの
  Access アプリに入れ、Worker でも `Cf-Access-Jwt-Assertion` を検証する。Bypass にしない
- **規則は `src/domain/` に置く**。MCP ツールと Web ハンドラは薄いアダプタに留める。
  上限クランプ・`before_timestamp` の丸め・スター除外を入口ごとに実装しない
- **`src/domain/` は外部ライブラリに依存させない**。zod は境界に置く。
  依存を入れるとドメインのテストが install 必須になり、検証が重くなる
- **`Limit` と `BeforeTimestamp` はスマートコンストラクタ経由でのみ作る**。
  生の number / string を直接渡す抜け道を作らない
- **SQL は `src/infra/d1-repositories.ts` にだけ書く**
- **Web UI に Web フォントを読み込まない**。Worker が静的配信を持たない構成のため

## 確定している制限値（Cloudflare 無料プラン）

| 項目 | 値 |
|------|-----|
| Cron Trigger の CPU time | 10 ms |
| サブリクエスト | 50 / リクエスト |
| D1 バウンドパラメータ | 100 / クエリ（記事9列なので11行/文） |
| D1 データベースサイズ | 500 MB |
| D1 クエリ数 | 50 / Worker 実行 |
| D1 SQL 文の最大長 | 100 KB |
| D1 への同時接続 | 6 / 実行 |
| Time Travel | 7 日 |

## パーサの実測値（参考）

htmlparser2 (xmlMode) を採用。手書き版より全サイズで速かったため。

| フィード全体 | デコード | パース（全件） | パース（定常） |
|---|---|---|---|
| 65KB | 0.27ms | 0.21ms | — |
| 212KB | 1.01ms | 0.48ms | — |
| 609KB | 2.85ms | 1.04ms | — |
| 825KB | 3.78ms | 1.49ms | 0.15ms |

デコードが支配的で、早期打ち切りはデコードには効かない。
日本語比率でデコード時間が変わる（同サイズで ASCII 0.19ms / 日本語 1.60ms）。
