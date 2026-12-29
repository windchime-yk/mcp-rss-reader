# MCP機能つきRSSリーダー 仕様書

## 概要

Cloudflare Workers 上でホストする自分専用（単一ユーザー）の RSS リーダー。Web UI と MCP サーバーの二つの入口を持つ。セットアップと使い方は README を参照。

**閲覧・検索・既読・スター管理は両方の入口からできる。** 購読の追加・削除は Web UI のみ（MCP ツールには含めない）。

二つの入口が同じ操作を持つため、規則はドメイン層に閉じ込め、MCP と Web はどちらも薄いアダプタに留める。

```
domain/     規則。外部ライブラリにも D1 にも fetch にも依存しない
  value-object/  値オブジェクト。1ファイル1クラス
    article-id.ts / feed-id.ts / dedup-key.ts   識別子
    instant.ts                                  時点（ISO8601 を保証）
    limit.ts / search-term.ts / before-timestamp.ts
    feed-url.ts                                 購読 URL（http / https に限る）
    identifier.ts                               ID 3種が共有する検証
    value-object.ts                             値オブジェクトの基底
  article.ts  未読の定義、一括既読の対象判定
  feed.ts     取得ポリシー（失敗の重み・閾値・バックオフ）、取得状況の判定
  ports.ts    リポジトリと Clock と Fetcher の形
app/        ユースケース。ドメインとリポジトリを組み合わせる
  reading.ts     閲覧・検索・既読・スター
  subscribing.ts 購読の追加
  refreshing.ts  Cron の取得処理
infra/      実装。SQL と HTTP はここにだけ置く
  d1-repositories.ts / feed-fetcher.ts / clock.ts / container.ts
adapters/   入口。呼ぶだけ
  mcp.ts / scheduled.ts
  access-jwt.ts  /mcp で Cloudflare Access の JWT を検証する
  web/routes.tsx / web/layout.tsx / web/client.ts / web/no-store-html.ts / web/favicon.ts
lib/        パーサ・文字コード判定
```

テストは実装に隣接させる（`*.spec.ts`）。DI コンテナは入れず、`infra/container.ts` の関数2つで組み立てる。

**ドメイン層が依存してよい外部ライブラリは zod と `@std/ulid` だけ。** それ以外のライブラリは境界と infra に置く。

- **zod** は、値オブジェクトの不変条件をスキーマで書くため。値の正しさを手書きの `if` で表すと条件の書き漏らしに気付けないので、宣言的な記述に寄せる。zod は境界（MCP の `inputSchema`）で既に使っておりバンドルにも載っているため、追加コストは無い
- **`@std/ulid`** は `Identifier.generate()` のため。「ID は ULID である」は採番の方式を決めるドメインの規則なので、永続化層が `ulid()` を直接呼ぶのではなくドメインを通す

**値オブジェクトはクラスで表現する。** 生成は静的ファクトリ `from()` のみ（コンストラクタは外から呼べない）。`Limit` と `BeforeTimestamp` は「クランプ関数を呼び忘れる」経路が存在しないので、上限超過や未来時刻の指定が入口をすり抜けない。

共通部分は `ValueObject<T>` にまとめる。保持・`value`・`equals`・`toJSON` がここにある。`from()` は検証内容が型ごとに違う（ID の長さ検査／件数のクランプ／空白のみの棄却）ので各クラスが実装する。共通なのは名前だけである。

```ts
export abstract class ValueObject<T extends string | number> {
  protected abstract readonly raw: T;

  protected constructor(value: T) {
    const r = this.schema().safeParse(value);
    if (!r.success) throw new InvalidValueError(this.constructor.name, value, ...);
  }

  /** 不変条件。モジュールレベルの定数を返す（毎回組み立てない） */
  protected abstract schema(): ZodType<T>;

  get value(): T { return this.raw; }
  equals(other: this): boolean { return this.raw === other.raw; }
  toJSON(): T { return this.raw; }
}

// このアプリが採番する識別子（ArticleId / FeedId）は ULID。
// DedupKey は採番した識別子ではないので、ここには含めない
export abstract class Identifier extends ValueObject<string> {
  protected schema() { return ULID_SCHEMA; }
}

export class ArticleId extends Identifier {
  private constructor(protected readonly raw: string) { super(raw); }

  static from(raw: string): ArticleId { return new ArticleId(normalizeId(raw)); }
}
```

**採番は `Identifier.generate()` を通す。** 静的メソッドの `this` 型でサブクラスの `from` を要求しているので、`ArticleId.generate()` の戻り値は `ArticleId` になる。採番した値も `from` を通るため、不変条件の検査は生成経路でも走る。

**小文字の ULID は直さずに弾く。** Crockford Base32 の仕様上は大小を区別しないが、この ID はアプリが採番して呼び出し側へ渡した不透明な値であり、大小の揺れは呼び出し側が壊した証拠である。黙って大文字化すると、ID を書き換えている実装の存在に気付けないうえ、スキーマの `.uppercase()` が絶対に発火しなくなり「大文字であること」が宣言だけの飾りになる。

`from` が落とすのは前後の空白だけ（`trimId`）。空白は値の表記ではなく転送経路の混入なので、これは変換してよい。

> 値そのものを丸める `Limit` とは扱いが違う。件数上限は「10000 件ほしい」という**要求の程度**なので丸めて応じられるが、ID は特定の1件を指す**同一性**なので、違う表記は違うものとして扱う。

> **スキーマに変換を書いても効かない。** 保持する値はサブクラスの parameter property が受け取った引数であり、`safeParse` の出力ではない。`.trim()` や `.toUpperCase()` をスキーマに書いても捨てられる。正規化は必ず `from` で行うこと。

**`DedupKey` を `Identifier` に含めてはならない。** あれは配信側の `guid`（任意文字列。URL 丸ごとのこともある）か正規化 link のハッシュであって、採番した識別子ではない。一緒にすると上限を `DedupKey` 側の緩さに合わせざるを得ず、ULID であるはずの `ArticleId` が500文字の任意文字列を受け付けてしまう。`DedupKey` は大文字化もしない（`guid` は大小を区別するため、揃えると別記事を同一視する方向の事故になる）。

**中間の基底に `raw` は置けない。** 保持を集約すると `ArticleId` と `FeedId` が構造的に同じ型になり、取り違えを検出できなくなる。共通化できるのは `schema()` までで、保持の宣言と `from` は各クラスに残る。これが削れない最小の記述である。

**不変条件は基底のコンストラクタで検査する。** 生成経路がどれだけ増えても、検査を通らないインスタンスは存在しえない。「検証関数を呼び忘れる」経路が塞がる。

`schema()` は**メソッドでなければならない**。`super()` はサブクラスの parameter property 代入より先に走るため、インスタンスフィールドとして持たせるとその時点で `undefined` になる。同じ理由で検査対象は `this` ではなく引数で受ける。スキーマ自体はモジュールレベルの定数として1度だけ組み立てる。

**違反は `InvalidValueError` に統一する。** `ZodError` をそのまま外へ出さない。zod を使っているのは domain の実装都合であって、呼び出し側が知るべきことではない。

**正規化と検証は役割を分ける。** `from` は外から来た雑な値をどう受け止めるかを型ごとに決め（trim する／丸める／`null` を返す）、スキーマはその結果が型の約束を満たすかだけを見る。したがってスキーマ違反で例外が飛ぶのは、外部入力が汚いときではなく**正規化の実装が壊れているとき**である。

| 型 | `from` の受け止め方 | スキーマの不変条件 |
|----|--------------------|------------------|
| `ArticleId` / `FeedId` | trim のみ（大小は直さない） | `z.ulid().uppercase()` |
| `DedupKey` | trim のみ（大小は区別する） | 1〜500文字 |
| `Limit` | 未指定・不正値は既定値、範囲外は丸める | 1〜`MAX` の整数 |
| `SearchTerm` | trim。空なら `null` を返す | 空でない |
| `Instant` | `from` は Date、`parse` は RFC 822 も受けて ISO 化 | ISO8601(UTC) そのもの（往復で確認） |

`Instant` だけ `refine` で往復比較をしている。`z.iso.datetime()` では足りない。あれは `2026-08-08T12:00:00Z` のような正規化前の表記も通すため、RFC 822 や秒精度違いのまま保持されると文字列比較（`isSameOrBefore`）と SQL の範囲指定が壊れる。

検証のコストは1ティック（50記事・約250インスタンス）で 0.139ms、CPU 予算 10ms の 1.4% に収まる（手書き検査では 0.128ms だったので、zod 化による増加は 0.011ms）。

**保持 `raw` をサブクラスに宣言させるのが型安全の要である。** TypeScript は構造的部分型なので、「class である」だけでは区別されない。`ArticleId` と `FeedId` は形が同じになり、取り違えても型検査を通ってしまう。`private constructor` でも防げない（静的側の性質であり、インスタンス型の互換性には効かない）。

private / protected メンバは「どの宣言に由来するか」で区別される。実データを基底へ集約すると宣言が1箇所になって区別が失われるので、`protected abstract readonly raw` として各サブクラスに宣言させる。**判別のためだけの標識は持たない。保持そのものが名前的型付けを兼ねる。**

これで4つが同時に効く。

| | |
|---|---|
| 取り違えの代入 | TS2322 / TS2445 |
| `equals` の引数違い | TS2345 |
| `raw` の宣言忘れ | TS2515（`abstract` による強制） |
| `.value` の公開 | 基底の getter が担うので通る |

ブランドを文字列リテラルの型引数で渡す方式（`ValueObject<string, "ArticleId">`）も動くが、綴りの揺れと重複をコンパイラが検出できないため採らない。判別専用フィールドを各クラスに置く方式も、`abstract` で強制すれば書き忘れは防げるが、保持で兼ねられるものをわざわざ増やす理由がない。

`T` をプリミティブに制限しているのは、基底の `equals` が `===` で足りる範囲に限るため。`BeforeTimestamp` は `Instant` と「丸めたか」の2値を持ち参照比較になってしまうので、この基底には乗せない。

`toJSON()` は基底に置く。実装しないと保持用の private フィールドが `{"raw": ...}` として JSON に出てしまい、MCP のレスポンス形状が変わる。逆に `toString()` は定義しない。暗黙の文字列化に頼っていた箇所は `.value` を明示する。

`toJSON()` / `toString()` を実装しているため、MCP の `JSON.stringify` と JSX にはそのまま素の文字列として出る。永続化層では `.value` で中身を取り出して D1 にバインドする。

**構成**

| 層 | 採用 |
|----|------|
| ランタイム | Cloudflare Workers（Hono）、無料プラン |
| Web UI | hono/jsx によるサーバーレンダリング |
| MCP | `@modelcontextprotocol/server` の `McpServer` + 同パッケージの `createMcpHandler()` をステートレスで fetch ハンドラに配置 |
| データ | D1 |
| 定期取得 | Cron Triggers（毎分1本） |
| パーサ | htmlparser2（SAX モード） |
| ULID | `@std/ulid`（JSR） |
| 想定規模 | フィード20件程度 |

MCP 2026-07-28 仕様でプロトコルコアがステートレス化されたため、Durable Object を使わずに Workers 上で完結できる。

`agents` パッケージは使わない。`createMcpHandler` を提供しているが、それが期待する `McpServer` は `@modelcontextprotocol/sdk`（別パッケージ）のもので、本プロジェクトが使う `@modelcontextprotocol/server` とは型が噛み合わない。後者が同名の関数を持っているので、そちらを直接使う。

**開発ツールは Oxc に統一する。**

| 用途 | コマンド |
|------|---------|
| リント | `pnpm lint`（oxlint） |
| 整形 | `pnpm format`（oxfmt。Markdown は対象外） |
| 型検査 | `pnpm typecheck`（`cf workers types` で型を生成してから `oxlint --type-aware --type-check`） |
| テスト | `pnpm test`（vitest） |
| ミューテーションテスト | `pnpm test:mutation`（`@mizchi/mutator`） |
| 開発サーバー | `pnpm dev`（`cf dev`。Vite と `@cloudflare/vite-plugin` で動く） |
| デプロイ | main へのマージで Workers Builds が実行（`npx cf build` → `npx cf deploy --prebuilt`）。手元からは `pnpm deploy` |
| ログ | `pnpm tail`（`cf observability tail`。Workers Logs が有効であること） |

型検査は `tsc --noEmit` ではなく oxlint の型認識モードで行う。`oxlint-tsgolint` が typescript-go を同梱しているため、型検査に `typescript` パッケージは使わない。この機能は Oxc 公式で experimental 扱いである点に留意する。

**ミューテーションテストは、テストの抜けを見つけるために使う。** スコアは合否の基準にせず、`pnpm check` にも含めない。書き換えても動作が変わらない変異があり、スコア 100% は目標にならないため。対象は `src/` 全体で、テストの無いファイルも抜けとして見えるように除外しない。

例外は `src/adapters/access-jwt.ts` で、`mutator.config.ts` の `critical` に指定し、検出できない変異が1件でもあれば失敗にする。`/mcp` の本人確認はここだけが頼りのため。書き換えても結果が変わらない変異は `mutator accept` で理由を付けて `mutator.accepted.json` に記録し、レビューの対象にする。

`typescript` を devDependencies に入れているのは `@mizchi/mutator` のため。型エラーになる変異を実行前に除くのに使う。

---

## データモデル

```sql
CREATE TABLE feeds (
  id                   TEXT PRIMARY KEY,        -- ULID
  url                  TEXT NOT NULL UNIQUE,
  title                TEXT,
  etag                 TEXT,
  last_modified        TEXT,
  enabled              INTEGER NOT NULL DEFAULT 1,
  consecutive_failures INTEGER NOT NULL DEFAULT 0,
  last_success_at      TEXT,                    -- 取得状況の判定に使う
  last_error           TEXT,                    -- 直近の失敗理由（画面に出す）
  disabled_at          TEXT,                    -- 無効化した時刻
  next_fetch_at        TEXT NOT NULL,
  created_at           TEXT NOT NULL
);

CREATE INDEX idx_feeds_due ON feeds (enabled, next_fetch_at);

CREATE TABLE articles (
  id           TEXT PRIMARY KEY,   -- ULID（内部ID・MCPに露出）
  feed_id      TEXT NOT NULL REFERENCES feeds(id),
  dedup_key    TEXT NOT NULL,      -- guid、なければ正規化linkのハッシュ
  url          TEXT NOT NULL,      -- 生URL（正規化前・デバッグ用兼リンク先）
  title        TEXT NOT NULL,
  body_html    TEXT,               -- RSSに入っていた本文をそのまま
  body_text    TEXT,               -- タグを剥がしたもの（検索対象）
  published_at TEXT,
  fetched_at   TEXT NOT NULL,
  read_at      TEXT,
  starred_at   TEXT,
  UNIQUE (feed_id, dedup_key)
);

CREATE INDEX idx_articles_unread
  ON articles(feed_id, read_at, starred_at, fetched_at);
```

**未読の定義**：`read_at IS NULL AND starred_at IS NULL`。スター済みは「後で読む」として未読一覧・未読数の両方から除外する。

### 記事の同一性

- **主キーは ULID**。`guid` は任意文字列（URL 丸ごと、記号入りの長文）が来るため MCP ツールの引数には向かない。ULID は26文字固定で LLM が壊しにくく、配信側が `guid` を変えても内部 ID が動かないので既読状態が保たれる
- **重複判定は `dedup_key`**。`guid` があればそれを使う（`isPermaLink` の値は問わない）。無ければ正規化した `link` のハッシュ
- **URL 正規化は denylist 方式**に限定する。`utm_*` / `fbclid` / `gclid` とフラグメントだけを落とす。`?p=123` のような記事 identity そのものになるパラメータを消してはならない

> 事故の方向が非対称である。重複が出る方向は未読にノイズが混じるだけで気づけるが、別記事が同一視される方向は記事が静かに消えて気づけない。正規化は常に「やりすぎない」側に倒す。

### 時刻列の扱い

時刻はすべて ISO8601（UTC）で持つ。`Instant` がそれを保証し、生成経路を3つに分ける。

| 入口 | 用途 | 読めなかったとき |
|------|------|-----------------|
| `Instant.from(Date)` | アプリが時刻を作る | — |
| `Instant.restore(string)` | アプリが書いた列を読む（`fetched_at`, `next_fetch_at`） | 例外。データ破損を隠さない |
| `Instant.parse(string)` | 外部由来を読む（`published_at`） | `null` |

`published_at` だけ扱いが違うのは、これがフィードの配信した生文字列だからである。RSS の `pubDate` は RFC 822（`Mon, 08 Aug 2026 12:00:00 GMT`）で来るため ISO とは限らない。`parse` が両方を受けて ISO に正規化し、読めなければ `null` に倒す。

**正規化は書き込み時に行う。** 生の RFC 822 のまま保存すると、SQL で日付として比較できない（`MIN`/`MAX` が曜日名の辞書順になる）。読み出し時だけ正規化していた頃は表示が正しく見えるため、並び替えが壊れていることに気付けなかった。

### 一覧の並び順

```sql
ORDER BY a.fetched_at DESC, COALESCE(a.published_at, '') DESC, a.id ASC
```

**`fetched_at` だけでは足りない。** 1回の取得で入った記事は全部が同じ `fetched_at` になる（バッチ全体に1つの `Instant` を使うため）。50件が同値になると順序は未定義で、SQLite は同値の解決を実行計画に委ねる。フィード絞り込みの有無で別の実行計画が選ばれると、**同じ50件から違う20件が返る**。

> 実際に「未読一覧には8月の記事、フィード絞り込みには3月の記事」という食い違いが出た。どちらの画面も壊れておらず、原因は並び順の指定そのものだった。

取得の束の中は `published_at` で決着させる。ISO で保存しているので文字列比較がそのまま時系列になる。

主キーを `fetched_at` のままにしているのは、配信側が未来日付を入れることがあるため。`published_at` を主キーにすると、そういう記事が一覧の先頭に居座る。束をまたぐ順序は取得順に任せる。

末尾の `a.id` は最後の保険。ULID は挿入順＝フィードの並び順（新しい順）なので、昇順で新しい方が先に来る。

### 本文の扱い

- RSS に入っている `content:encoded` / `description` はそのまま保存する。すでに取得したレスポンスの中にあるため追加コストはゼロ
- **実サイトの本文再取得はしない**。リンク切れ、paywall、本文抽出の複雑さ、CPU time をすべて回避する。要約止まりのフィードは生 URL を返して元サイトへ案内する
- 上記により**保持期間は無期限**。本文削除タイマー・再取得・書き戻しの仕組みは持たない
- 無料プランの D1 は **500MB 上限**（10GB は有料）。1記事数KB・年110MB程度の見込みで、4〜5年分の余裕がある。無限ではない

---

## 正常系

### 取得フロー（Cron）

Cron は `* * * * *`（毎分）を1本だけ登録し、1回の起動で処理するフィードを **1本に絞る**（`FEEDS_PER_TICK`、既定 1）。

1. `enabled = 1` かつ `next_fetch_at <= now()` のフィードを選ぶ
2. `ETag` / `If-Modified-Since` を付けて取得
3. `304 Not Modified` なら記事処理をスキップ（失敗として数えない）

> **両方を送る実装にしてあるのが効いている。** 実測した Cloudflare Blog の RSS は `ETag` を返さず `Last-Modified` だけを返した。片方しか見ていなければ毎回 327KB を取得し直すことになる。304 なら本文の受信もデコードもパースも走らないので、毎分の Cron は実質ゼロコストで回る（`diagnostics` も付かない）。2026-12 時点で購読している8本はすべて `ETag` を返し、うち5本は `Last-Modified` も返す。ただし2本は `ETag` を返すのに 304 にならず、毎回全文を取得している。
4. SAX パースで必要フィールドだけ抽出し、`dedup_key` で衝突を見て新規のみ ULID を発行して insert
5. 成功時は `consecutive_failures = 0`、`next_fetch_at = now + 取得間隔`

20フィードなら全周が20分程度で回る。

**設定値**は `cloudflare.config.ts` の `env`（`bindings.text()`）に置き、`infra/container.ts` で読んでポリシーに渡す。

| var | 既定 | 意味 |
|-----|------|------|
| `FETCH_INTERVAL_MIN` | 45 | 通常時の取得間隔（分）。`next_fetch_at` の基準 |
| `FEEDS_PER_TICK` | 1 | 1回の Cron で処理するフィード数 |

未設定・数値でない・1未満の場合は既定値に倒す。例外にはしない。設定ミスで取得が止まる、あるいは毎分叩きに行くよりは、既定に戻して動き続けるほうが害が小さいため。既定値は `domain/feed.ts` の `DEFAULT_POLICY` が持つ。

### CPU time の実測

実フィード（Cloudflare Blog、327KB / 20件）をローカルで取得した結果と、それに寄せた合成データでの内訳。

| 区間 | 初回（JIT 未ウォーム） | ウォーム後 | CPU time に含まれるか |
|------|---------------------|----------|-------------------|
| 本文の受信 | 492 ms | — | **含まれない**（I/O 待ち） |
| デコード | 0.3 ms | 0.08 ms | 含まれる |
| パース | 2.3 ms | 0.25 ms | 含まれる |
| タグ剥がし | 2.9 ms | 0.65 ms | 含まれる |
| **CPU の合計** | **5.5 ms** | **0.98 ms** | 予算 10ms と比べるのはこれ |

Cron の起動は毎回コールドに近いので、効くのは初回側の 5.5ms である。

> **受信待ちを CPU と混同しないこと。** 492ms は 327KB の受信待ちであって CPU ではない。

余裕が最も小さいのは**新規フィードの初回取得**である。上限50件まで取り込むとタグ剥がしが2.5倍になり、パースと合わせて 10ms に触りうる。

**本番の CPU time は Workers Logs の `cpuTimeMs` で見る。** コードの中では測れない。本番の Workers は Spectre 対策で I/O のときしか時計が進まず、`performance.now()` で計算を挟んでも差は常に 0 になる（ローカルでは進むので気付きにくい）。上の表がローカルの値なのはこのため。

本番の Cron の実測（2026-12、フィード8本、約7日・9,936回）では、10ms を超えたのが208回（約2%）、最大 33ms で、打ち切り（`exceededCpu`）は0回だった。`cpuTimeMs` は起動全体の値で、上の表に無い D1 や fetch の呼び出しの処理も含む。たまの超過は許されるが、超過が続くと打ち切られる。フィードを増やしたら見直すこと。

**この方式を採る理由**：Cron Trigger の CPU time は無料プランで 10ms。`fetch()` や D1 クエリの待ち時間は CPU time に含まれないが、XML パースは丸ごと乗る。20本を一括処理すると10msを大幅に超える。加えて Cron は失敗しても自動リトライされないが、1本ずつなら CPU 超過で落ちても `next_fetch_at` が進んでいないため次のティックが自然に拾い、リトライ不在を設計で埋められる。

**パーサは htmlparser2（xmlMode）を採用した。** 手書きのパーサより全サイズで速かったため。実測値（参考）:

| フィード全体 | デコード | パース（全件） | パース（定常） |
|---|---|---|---|
| 65KB | 0.27ms | 0.21ms | — |
| 212KB | 1.01ms | 0.48ms | — |
| 609KB | 2.85ms | 1.04ms | — |
| 825KB | 3.78ms | 1.49ms | 0.15ms |

デコードが支配的で、早期打ち切りはデコードには効かない。日本語の比率でデコード時間が変わる（同サイズで ASCII 0.19ms / 日本語 1.60ms）。

### Cron のログ

見るべき結果だけを残す。「変更なし」と「新着ゼロ」は出さない。

| 結果 | レベル |
|------|--------|
| 取得の失敗（理由つき） | `warn` |
| 文字コードが未対応で UTF-8 として読んだ（`encodingFellBack`） | `warn` |
| URL が取れず捨てた記事がある（`skipped`） | `warn` |
| フィードの無効化 | `warn` |
| 新着あり | `info` |

### パースの打ち切り

CPU time を守るため、パーサに2つの上限を置く。

- **既知記事が3件連続したら中断する。** 大半のティックは新着ゼロなので、ここで止まることで走査がほぼゼロコストになる（200件・520KB のフィードで全走査 1.3ms に対し 0.01ms）。1件で止めないのは、配信側が過去記事を後から挿し込む（バックフィル）ことがあるため
- **1ティックで取り込む新規記事は50件まで**（`MAX_NEW_ITEMS_PER_TICK`）。記事1件あたり本文のタグ剥がしに約0.05ms かかるので、上限が無いと大きなフィードの初回取得で10msを使い切り、ティックごと落ちて永久に再試行になる

### 新規購読時

初回取得で **新しい方から最大50件**を取り込み、**未読のまま積む**。

上限を超えた古い記事は取り込まれず、次のティックにも持ち越さない。既知3件連続の打ち切りが先に効くため、続きには到達しないからである。結果として「初回は新しい方から50件、以降は新着を追う」という挙動になる。

これは意図した割り切りである。RSS は元々直近N件しか配信せず、このアプリの中心は未読消化であってアーカイブではない。

> 分割取り込みで全件を追う案は検討して捨てた。既知キーは直近100件しか読まないため、打ち切り条件を緩めると窓の外の記事を毎ティック「新規」と誤認し、`INSERT OR IGNORE` で重複は防げるものの本文処理と D1 書き込みを永久に空回りさせる。全件アーカイブを要件にするなら、取り込み済み位置を `feeds` に持たせる必要がある。

### MCP ツール

| ツール | 引数 | 返却 |
|--------|------|------|
| `list_feeds` | — | フィード行（id, url, title, enabled, 失敗回数, 最終取得, 最終エラー） |
| `get_unread` | `feed_id?`, `limit?` | id / title / feed / published_at / fetched_at / starred_at（本文なし） |
| `search_articles` | `query`, `feed_id?`, `limit?` | 同上 |
| `get_article` | `id` | 本文を含む記事1件 |
| `mark_read` | `ids[]` または `feed_id` + `before_timestamp` | 更新件数 |
| `star_article` / `unstar_article` | `id` | 更新後の状態 |
| `check_feed_health` | — | 取得状況（`ok` / `degraded` / `stale`）、無効化・失敗中のフィード |

一覧系は本文を返さない。エージェントは「一覧で絞る → `get_article` で読む」という流れになる。未読が200件溜まった状態で本文込みを返すとコンテキストが破裂するため。

一覧の件数は `Limit` が既定20・最大50にクランプする。上限に達した場合は打ち切った旨を返す。

`check_feed_health` は受動監視の要である。個々のフィードの失敗だけでなく「全フィードの最終成功が6時間より古い」を見ることで、Cron ごと止まった場合も検知できる。自分から報告はできないが、聞かれたときには答えられる。

### 一括既読の対象範囲

フィード単位の一括を許可するが、全体一括は許可しない。フィード単位の場合 `before_timestamp` を必須とする。

```sql
UPDATE articles
   SET read_at = ?
 WHERE feed_id = ?
   AND read_at IS NULL
   AND starred_at IS NULL     -- スター済みはスキップ
   AND fetched_at <= ?
```

- **基準列は `fetched_at`**。配信側が `pubDate` に未来日付を入れることがあり、`published_at` 基準では範囲が壊れる
- `before_timestamp` はサーバー側で `min(渡された値, now())` にクランプする。LLM は `9999-12-31` のような値を渡してくる
- エージェントが未読リストを提示した後・実行するまでの間に Cron が入れた記事を巻き込まない
- スター済みをスキップするのは、一括既読で `read_at` が入るとスターを外しても未読に戻らなくなるため

### 検索

**「検索していない」と「検索したが0件」は区別して返す。** 空白のみのクエリは `SearchTerm` が検索とみなさないので、`searchArticles` は空の一覧ではなく「未検索」を返す。空配列に潰すとエージェントは「該当なし」と解釈して諦め、Web も案内文と0件表示を出し分けられない。MCP の `z.string().min(1)` は空白のみを通してしまうため、この区別は境界だけでは作れない。

`LIKE` で実装する。`body_text` 列（タグを剥がしたもの）を対象にする。`body_html` に対して LIKE を掛けると `class` や `img` がヒットして全記事が返るため。

**`body_text` は htmlparser2 に通して作る。** 正規表現で剥がすと2点破綻する。実体参照の対応表が有限になり `&hellip;` や `&eacute;` が生のまま残る（`doesn&rsquo;t` が保存され、`doesn't` で検索しても当たらない）。また `/<[^>]+>/` は属性値の中の `>` で切れ、属性の断片が本文に混入する。フィードの本文は CDATA 包みが大半で、CDATA 内の実体参照はパーサが触らないまま届くため、この処理は常時効いている。

---

## Web UI

人間向けの入口。Cloudflare Access を前段に置く。hono/jsx でサーバーレンダリングし、クライアント JS は既読／スターのトグルだけに留める。

### 画面

| パス | 内容 |
|------|------|
| `/` | 未読一覧。フィード絞り込み、検索フォーム、異常時の通知 |
| `/search?q=` | タイトルと本文の検索結果 |
| `/starred` | スターを付けた記事 |
| `/articles/:id` | 本文。配信が要約のみなら元サイトへ案内する |
| `/feeds` | フィード一覧、最終取得、状態（正常／失敗回数／停止と理由） |

### 更新API（クライアントの fetch 用）

| メソッド・パス | 内容 |
|---|---|
| `POST /api/articles/:id/read` | 既読にする。操作後の未読数を `{ unread }` で返す |
| `POST /api/articles/:id/star` | スターをトグルする。操作後の状態と未読数を `{ starred, unread }` で返す |
| `POST /api/feeds/:id/read-all?before=` | フィード単位の一括既読。`before` は必須 |

### 購読の追加

`/feeds` のフォームから `POST /feeds`。URL は必須、表示名は任意。

- **追加時にフィードを取りに行かない。** `next_fetch_at` を現在時刻にして登録するだけで、実際の取得は次の Cron ティック（最大1分）に任せる。Web ハンドラが外部への fetch を抱えないので層が薄いまま保てる
- **表示名を入力してもらう理由**：`feeds.title` を更新する経路が存在しない（取得しても埋まらない）。空欄なら `null` になり、一覧では URL が代わりに出る
- **URL は `FeedUrl` が受け止める。** http / https に限る。ここを開けると `file:` や `javascript:` が fetch とリンクの href に流れる。正規化はしない（購読先はユーザーの指定を尊重する。記事の重複判定に使う `normalizeUrl` とは目的が違う）
- **重複は例外にしない。** `INSERT OR IGNORE` の `changes` で判定し、`{ created: false, reason: "duplicate" }` を返す。先に `SELECT` して確認する方式は、確認と INSERT の間に別の実行が入ると UNIQUE 違反で落ちる（D1 にトランザクションが無いため、制約自体に判定させる）
- **不正な URL は 404 にしない。** 利用者の入力ミスなので `onError` へ流さず、フォームへ差し戻す
- 結果は POST/Redirect/GET で返す。再読み込みによる二重送信を避ける

MCP ツールには含めない。エージェントに購読先を増やさせる用途が無く、増やせると事故る。

### 設計上の決めごと

- **Web フォントを読み込まない。** Worker が静的配信を持たない構成なので、依存とリクエストを増やさない。本文は system stack、メタ情報（時刻・フィード名・件数）は等幅で役割を分ける
- **既読にすると行がその場で畳まれて消える。** 一覧が目に見えて減ることがこの道具の本質なので、動きはここに一点だけ置く。`prefers-reduced-motion` を尊重する
- **HTML はブラウザに保存させない（`Cache-Control: no-store`）。** 既読／スターのトグルは DOM を書き換えるだけなので、保存を許すとブラウザバックで操作前の一覧と未読数が出る。`no-cache` は履歴の移動では再検証されず、効かない
- **スターを付けると未読一覧からも消える。** MCP 側と同じ「未読 = `read_at IS NULL AND starred_at IS NULL`」の定義に従う
- **スター一覧で★を外しても、行はすぐ消さずに薄くする。** 押し直せばその場で戻せる。既読済みの記事は★を外すと未読一覧にも出ず、押し間違えると検索で探し直すことになるため。次に開いたときには消える
- **ヘッダの未読数は画面側で計算しない。** 更新 API が返した値を出す。★を外して未読に戻るかは既読済みかどうかで決まり、画面側では分からない
- **異常時の通知を未読一覧の先頭に出す。** 受動監視の弱点は「聞かないと気づかない」ことなので、閲覧のたびに目に入る場所へ置く
- **本文は sanitize していない。** 単一ユーザーかつ購読先を自分で選んでいる前提。不特定のフィードを扱うようになったら入れること
- ダークモードは `prefers-color-scheme` で切り替える

---

## 異常系・エラーハンドリング

| ケース | 挙動 | 返し方 |
|--------|------|--------|
| 存在しない `article_id` / `feed_id` | 該当なしとして扱う | `isError` ＋見つからなかった ID を明示 |
| `before_timestamp` が未来 | `now()` にクランプして続行 | 正常応答。クランプした事実を含める |
| `before_timestamp` 欠落（`feed_id` 指定時） | 拒否 | JSON-RPC `-32602` |
| `mark_read` の重複呼び出し | `read_at IS NULL` 条件で2回目は0件更新。冪等 | 正常応答（件数0） |
| `ids[]` が大量 | D1 のバインド変数上限（**100**。SQLite の999ではない）に当たるためチャンク分割 | 正常応答（合計件数） |
| 本文が空の記事を `get_article` | 生 URL を返して元サイトへ案内する | 正常応答 |
| フィードが 404 / 410 | `consecutive_failures += 3`（恒久的とみなす） | — |
| フィードがその他の HTTP エラー / タイムアウト / パース失敗 | `consecutive_failures += 1` | — |
| `consecutive_failures >= 10` | `enabled = 0` に落とす | — |
| 失敗中の再試行間隔 | `next_fetch_at = now + clamp(2^n × 30分, 45分, 24時間)`。`n` は累計の失敗重み | — |
| 無効化されたフィードの復帰 | 7日ごとに1回だけ再試行。成功したらカウンタをリセットして `enabled = 1` | — |
| Cron が CPU 超過で落ちた | `next_fetch_at` が未更新なので次のティックが拾う | — |
| 一覧の返却が大量 | サーバー側上限でクランプ。本文は含めない | 正常応答＋打ち切った旨 |
| Cron 中の部分失敗 | フィード単位で独立。1本の失敗が他をロールバックしない | — |

### エラーの返し方の方針

**失敗を3種類に分け、扱いを変える。**

| 種類 | 例 | 表現 | 理由 |
|------|----|------|------|
| **業務上の結果** | 記事が無い / 未検索 / 時点を丸めた | ユースケースが**型で返す** | 入口が2つあるので、HTTP にも JSON-RPC にも寄せられない。TypeScript が分岐を強制する。付帯データ（更新件数と `clamped` など）を同時に返せる |
| **呼び出し側の誤り** | ID が ULID でない | `InvalidValueError` を**投げる** | ID を取るユースケース全部の戻り値に「不正だった」を伝播させたくない。業務上の結果ではなく前提の違反なので、入口で一度だけ翻訳する |
| **想定外の障害** | D1 の障害 / 保存データの破損 | **投げる**。握り潰さない | 隠すと原因が追えなくなる |

「見つからない」はクエリの正常な結果であって例外ではない。一方「ID が ULID ですらない」は結果ではなく前提の違反である。この線引きが3分類の根拠になっている。

**入口ごとの受け皿**

| 入口 | 呼び出し側の誤り | 想定外 |
|------|----------------|-------|
| MCP | `guard()` が `isError: true` に翻訳。`kind` と違反理由を載せる | そのまま上へ（SDK が JSON-RPC エラーにする） |
| Web | `onError` が 404。`/api/*` は HTML でなくテキスト | `onError` が 500。`console.error` に残す |
| Cron | — | `console.error` に残して投げ直す。`next_fetch_at` が進まないので次のティックが拾う |

引数の型・必須違反は入口の zod が見る（MCP は JSON-RPC `-32602`）。zod が見るのは型と必須まで、値の規則（ULID であること等）はドメインが持つ、という分担になっている。

---

## 権限・認証

ドメイン全体を Cloudflare Access（Zero Trust）の内側に置く。人間もエージェントも Access で本人確認する。

- **Web UI**：Access の対話ログイン（ブラウザ）
- **`/mcp`**：Access の**マネージド OAuth**。Claude のようなブラウザを持たないクライアント向けに、Access 自身が OAuth 2.0 の認可サーバーになる

### マネージド OAuth を選んだ理由

claude.ai のカスタムコネクタは、未認証の `/mcp` が返す `401` + `WWW-Authenticate` を起点に、メタデータ（RFC 9728 / RFC 8414）→ 動的クライアント登録 → ブラウザでのログイン → トークン発行の順に辿る。マネージド OAuth を有効にすると、これを Access がすべて受け持つ。

Access はクライアントの不透明なトークンを本人の情報に解決し、ブラウザでログインしたときと同じ `Cf-Access-Jwt-Assertion` を付けて Worker に転送する。`aud` も Web UI と同じアプリの AUD タグになる（実際の接続で確認済み）。

- エンドポイント・トークンの保存・同意画面を Access が持つので、Worker は JWT を検証するだけで済む。KV も要らない
- Web UI と同じ Access ポリシーで判定される。認証の入口が1つにまとまり、Access の除外パスを管理しなくてよい
- Zero Trust の Free プラン（50ユーザーまで無料）で使える。2026-12 時点のドキュメントにプラン制限の記載は無い

claude.ai・Claude Desktop（claude.ai のコネクタをそのまま使う）・Claude Code から接続できることを確かめている（2026-12）。

**経緯。** 当初は `/mcp` を Access の対象外にして Worker 内の静的 Bearer トークンで守り、次に Access の Service Token + Service Auth ポリシーで守った。どちらも claude.ai のカスタムコネクタからは繋げなかったため、マネージド OAuth に一本化した。Worker 側で OAuth サーバーを持つ案（`@cloudflare/workers-oauth-provider` + KV + 自前の同意画面）も検討したが見送った。

**claude.ai で「Unknown client ID」になったら。** マネージド OAuth を有効にする前に連携を試していると、claude.ai に古いクライアント登録が残る。コネクタを削除して追加し直すと、登録がやり直される。

### Access の設定

この設定はリポジトリに残らない。

- カスタムドメイン（このリポジトリの本番では `rss.whyk.dev`）全体を Access アプリ1つで守る。`/mcp` 用の Bypass や Service Auth のアプリは置かない（より具体的なパスのアプリが優先されるため、残っていると `/mcp` だけそちらの判定になる）
- そのアプリの **Advanced settings** で **Managed OAuth** を有効にする
- **Allowed redirect URIs** に Claude のコールバック `https://claude.ai/api/mcp/auth_callback` を入れる。Claude Code や `mcp-remote` から繋ぐ場合は **Allow localhost clients** も有効にする。Allow loopback clients と Allow device authorization は使わないので無効のままにする
- **Access token lifetime** は短く（既定 15 分）、**Grant session duration** は長め（1〜2 週間）にする。アクセストークンが切れるたびに Access がポリシーを評価し直す

疎通で確かめる。

```bash
curl -sI -X POST https://rss.whyk.dev/mcp # → 401 + WWW-Authenticate（Access が返す。OAuth のディスカバリ先を指す）
curl -sI -X POST https://rss.whyk.dev/    # → 同じく 401（ブラウザで開けば Access のログイン画面へ飛ぶ）
```

`/mcp` や `/` が 200 なら Access が効いていない（Worker が JWT を検証するので実際には 403 になるが、Access を見直すこと）。302 なら Managed OAuth が効いていない。

見分け方として、Access が返す応答には `cf-access-domain` / `cf-access-aud` ヘッダが付き、Worker まで届いていないことが分かる。Worker が返した応答にはこれらが付かない。

### 実装要件

**`workers.dev` を閉じてカスタムドメインに固定する。** Access はカスタムドメインの手前に立つので、`workers.dev` のアドレスを開けたままにすると、そちらから Access を回避して全記事を読み書きできてしまう。URL は推測可能な形式なので、閉じるまでは公開されているのと変わらない。

```ts
// cloudflare.config.ts
workersDev: false,
domains: ["rss.whyk.dev"],
```

**`/mcp` では `Cf-Access-Jwt-Assertion` を Worker でも検証する**（`src/adapters/access-jwt.ts`、設定は `ACCESS_TEAM_DOMAIN` と `ACCESS_AUD`）。Cloudflare のドキュメントが、マネージド OAuth の背後にある MCP サーバーに求めている。Access の設定を誤って `/mcp` を素通りさせても閉じる。署名・`iss`（チームドメイン）・`aud`（Access アプリの AUD タグ）・`exp`/`nbf` を確かめる。`Cf-Access-Authenticated-User-Email` ヘッダは Access を通らない経路では誰でも付けられるので根拠にしない。設定が空なら `/mcp` は 500 を返す。

**Web UI では JWT を検証しない。** 入口をカスタムドメインに固定した時点で経路は1本になるため、JWT 検証はダッシュボード設定の事故に対する保険にとどまる。単一ユーザーで設定を触るのも本人だけという前提では割に合わないと判断した。ドメインを増やす、あるいは他人に設定を任せる場合は、`/mcp` と同じ検証を入れること。

- 単一ユーザー前提のため、ロール分岐・他者リソースアクセス制御は設けない。認可は Access のポリシーを通ったかどうかのみ
- `/mcp` 専用のトークンは持たない。`/mcp` も Access の内側にあるので、Access を通らないリクエストは Worker に届かない

---

## 未実装・未確認

作業の管理は GitHub の Issue で行う。ここには仕様に関わるものだけを挙げる。

### 未実装

- **購読の削除**。追加は Web UI から可能。削除はまだ無い（記事も消すか、外部キー制約をどう扱うかの判断が要る）
- **フィードごとの未読数**。`list_feeds` も `/feeds` 画面もフィードごとの未読数を返していない。全体の未読数（`countUnread`）だけが Web のヘッダに出る
- **Web UI のフィード単位の一括既読**。API（`POST /api/feeds/:id/read-all`）はあるが、画面に導線が無い
- **ページング**。一覧は `Limit` の上限で打ち切られ、続きを見る手段が無い

### 未確認

- **実在する Shift_JIS / EUC-JP のフィード**：購読中の8本はすべて UTF-8。合成したデータでは下記のとおり確認済み

### 解決済み

- ~~**MCP SDK**：`createMcpHandler` の API~~ → 確認済み。末尾に記載。`agents` ではなく `@modelcontextprotocol/server` の同名関数を使う
- ~~**CPU time の実測**~~ → 実測済み。「CPU time の実測」を参照。本番ではたまに 10ms を超えるが、打ち切りは起きていない
- ~~**他フィードの `ETag` 対応状況**~~ → 購読中の8本はすべて `ETag` を返す。「取得フロー（Cron）」を参照
- ~~**D1 batch の各文がクエリ数にカウントされるか**~~ → されない。`db.batch()` は中の文数によらず1クエリと数える（[D1 の制限](https://developers.cloudflare.com/d1/platform/limits/)）
- ~~**`TextDecoder` が Shift_JIS / EUC-JP を通すか**~~ → 通す。workerd で Shift_JIS・Windows-31J・EUC-JP・ISO-2022-JP を、XML 宣言と `Content-Type` の両方で確認した
- ~~**`FETCH_INTERVAL_MIN` が未配線**~~ → `container.ts` で読んで取得ポリシーに渡すよう修正済み

---

## 変えるときに注意する設計判断

理由があって決めたもの。詳細は各節を参照。変えるときはこの文書の該当箇所も直す。

- **記事の主キーは ULID**。`guid` を露出 ID にしない（「記事の同一性」）
- **重複判定は `dedup_key`**、URL 正規化は denylist 方式（「記事の同一性」）
- **実サイトの本文再取得はしない**。RSS に入っている分だけ保存する（「本文の扱い」）
- **一覧系ツールは本文を返さない**（「MCP ツール」）
- **フィード単位の一括既読は `before_timestamp` 必須**、全体一括は無し（「一括既読の対象範囲」）
- **スター済みは未読一覧・未読数から除外**し、一括既読でもスキップする
- **`/mcp` は Cloudflare Access のマネージド OAuth で守り、Worker でも JWT を検証する**。Bypass にしない（「権限・認証」）
- **規則は `src/domain/` に置く**。MCP と Web は薄いアダプタに留め、上限クランプ・`before_timestamp` の丸め・スター除外を入口ごとに実装しない
- **`src/domain/` は zod と `@std/ulid` 以外の外部ライブラリに依存させない**（「概要」）
- **`Limit` と `BeforeTimestamp` はスマートコンストラクタ経由でのみ作る**。生の number / string を直接渡す抜け道を作らない
- **SQL は `src/infra/d1-repositories.ts` にだけ書く**
- **Web UI に Web フォントを読み込まない**（「Web UI」）

## 確定した数値（Cloudflare 公式の制限より）

| 項目 | 無料プラン |
|------|-----------|
| Cron Trigger あたりの CPU time | 10 ms |
| サブリクエスト | 50 / リクエスト |
| D1 バウンドパラメータ | **100 / クエリ**（記事9列なら11行/文） |
| D1 データベースサイズ | 500 MB |
| D1 クエリ数 | 50 / Worker 実行（`batch()` は1回で1クエリ） |
| D1 SQL 文の最大長 | 100 KB |
| D1 への同時接続 | 6 / 実行 |
| Time Travel | 7 日 |

## MCP SDK の実 API

```ts
import { createMcpHandler, McpServer } from "@modelcontextprotocol/server";

function createServer(env: Env) {
  const server = new McpServer({ name: "rss-reader", version: "0.1.0" });
  server.registerTool(
    "get_unread",
    { description: "...", inputSchema: { feed_id: z.string().optional() } },
    async ({ feed_id }) => ({ content: [{ type: "text", text: "..." }] }),
  );
  return server;
}

// createMcpHandler はサーバの「ファクトリ」を取る（インスタンスではない）
const handler = createMcpHandler(() => createServer(env));
return handler.fetch(request);
```

要点3つ。

- **ファクトリを渡す。** インスタンスではない。リクエストごとに `env` を閉じ込めたサーバを作る
- **戻り値は `.fetch(Request)` を持つオブジェクト**で、関数そのものではない。Web 標準の face なので `ExecutionContext` を渡す必要がなく、hono と workers-types の `ExecutionContext` 型のズレも問題にならない
- **`agents` は使わない**（上記「構成」参照）

`McpAgent` は非推奨かつ機能凍結、SSE も非推奨。新規はステートレスな Streamable HTTP ハンドラを使う。このリポジトリでは Hono の `/mcp` ルートで Access の JWT を検証してから `c.req.raw` を渡している。

`Env` の型は `pnpm cf-typegen`（`cf workers types`）が `cloudflare.config.ts` から `.cloudflare/types/index.d.ts` に生成する。`bindings.text()` の値はリテラル型になる。Secrets は現在使っていない。使うときは `cloudflare.config.ts` で宣言し、値は `cf workers secrets update` で入れる。
