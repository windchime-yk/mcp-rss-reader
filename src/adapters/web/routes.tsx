/**
 * Web アダプタ
 *
 * ハンドラは app/reading.ts を呼ぶだけの薄い層に留める。
 * 業務ルールはドメインとユースケースが持つので、ここには書かない。
 *
 * この配下は Cloudflare Access の対話ログインを前段に置く前提。
 * /mcp も同じ Access アプリの内側にあり、マネージド OAuth で認可される
 * （src/index.ts、docs/SPEC.md「権限・認証」）。
 */

import { Hono } from "hono";
import type { FC } from "hono/jsx";
import { FAVICON_SVG } from "./favicon.ts";
import { Layout } from "./layout.tsx";
import { noStoreHtml } from "./no-store-html.ts";
import * as reading from "../../app/reading.ts";
import { addFeed } from "../../app/subscribing.ts";
import type { ArticleSummary } from "../../domain/article.ts";
import type { Feed, Health } from "../../domain/feed.ts";
import type { Instant } from "../../domain/value-object/instant.ts";
import { Limit } from "../../domain/value-object/limit.ts";
import { InvalidValueError } from "../../domain/value-object/value-object.ts";
import { readingDeps, subscribeDeps } from "../../infra/container.ts";

const web = new Hono<{ Bindings: Env }>();

web.use(noStoreHtml);

/**
 * 例外の受け皿。
 *
 * 「見つからない」のような業務上の結果はユースケースが型で返すので
 * ここには来ない。ここに来るのは2種類だけ:
 *
 *  - InvalidValueError … 呼び出し側が壊れた ID を寄越した。404 相当
 *  - それ以外 … 想定外（D1 の障害、保存データの破損など）。500
 *
 * 不正な ID を例外にしているのは、ID を取るユースケース全部の戻り値に
 * 「不正だった」を伝播させないため。業務上の結果ではなく前提の違反なので、
 * 入口で一度だけ翻訳する。
 */
web.onError((err, c) => {
  // /api/* はクライアントの fetch から呼ばれるので HTML を返さない
  const isApi = c.req.path.startsWith("/api/");

  if (err instanceof InvalidValueError) {
    if (isApi) return c.text("Not found", 404);
    return c.html(
      <Layout title="見つかりません">
        <div class="empty">
          <p>指定された ID は形式が正しくありません。</p>
          <p>
            <a href="/">未読に戻る</a>
          </p>
        </div>
      </Layout>,
      404,
    );
  }

  // 想定外は握り潰さない。pnpm tail（cf observability tail）で追えるように残す
  console.error(err);
  if (isApi) return c.text("Internal error", 500);
  return c.html(
    <Layout title="エラー">
      <div class="empty">
        <p>処理できませんでした。時間をおいて試してください。</p>
        <p>
          <a href="/">未読に戻る</a>
        </p>
      </div>
    </Layout>,
    500,
  );
});

function timeLabel(at: Instant | null): string {
  if (!at) return "";
  const t = at.toEpochMs();
  const diff = (Date.now() - t) / 1000;
  if (diff < 3600) return `${Math.max(1, Math.floor(diff / 60))}分前`;
  if (diff < 86400) return `${Math.floor(diff / 3600)}時間前`;
  if (diff < 86400 * 7) return `${Math.floor(diff / 86400)}日前`;
  return new Date(t).toISOString().slice(0, 10);
}

/**
 * 記事1行。
 *
 * showRead を false にすると既読ボタンを出さない。
 * スター一覧は残しておくための場所なので、押し間違いで消えると困る。
 */
const Row: FC<{ a: ArticleSummary; showRead?: boolean }> = ({ a, showRead = true }) => (
  <li class="row">
    <div class="row-title">
      <a href={`/articles/${a.id.value}`}>{a.title}</a>
    </div>
    <div class="row-meta">
      <span>{a.feedTitle ?? "（無題のフィード）"}</span>
      <span>{timeLabel(a.publishedAt ?? a.fetchedAt)}</span>
    </div>
    <div class="row-actions">
      <button
        type="button"
        data-act="star"
        data-id={a.id.value}
        aria-pressed={a.starredAt ? "true" : "false"}
        aria-label="スター"
        title="スター"
      >
        ★
      </button>
      {showRead && (
        <button type="button" data-act="read" data-id={a.id.value} title="既読にする">
          既読
        </button>
      )}
    </div>
  </li>
);

const SearchForm: FC<{ q?: string }> = ({ q }) => (
  <form class="search" action="/search" method="get">
    <input
      type="search"
      name="q"
      value={q ?? ""}
      placeholder="タイトルと本文を検索"
      aria-label="検索"
    />
    <button type="submit">検索</button>
  </form>
);

/** フィード一覧に出す状態のラベル */
function feedLabel(f: Feed): string {
  if (!f.enabled) return `停止（${f.lastError ?? "理由不明"}）`;
  return f.consecutiveFailures > 0 ? `失敗 ${f.consecutiveFailures}` : "正常";
}

/**
 * 購読の追加フォーム。
 *
 * 追加してもその場では取得しない。次の Cron ティック（最大1分）で入る。
 * 待たされる理由が分からないと壊れて見えるので、その旨を書いておく。
 */
const AddFeedForm: FC<{ notice?: string }> = ({ notice }) => (
  <form class="add-feed" action="/feeds" method="post">
    <input
      type="url"
      name="url"
      required
      placeholder="https://example.com/feed.xml"
      aria-label="フィードの URL"
    />
    <input type="text" name="title" placeholder="表示名（任意）" aria-label="表示名" />
    <button type="submit">追加</button>
    {notice === "ok" && <p class="note">追加しました。最大1分で記事が入ります。</p>}
    {notice === "duplicate" && <p class="note">そのフィードは既に購読しています。</p>}
    {notice === "invalid" && <p class="note">URL の形式が正しくありません。</p>}
  </form>
);

const HealthNotice: FC<{ h: Health }> = ({ h }) => {
  if (h.status === "ok") return null;
  return (
    <div class="notice">
      {h.status === "stale"
        ? h.note
        : `${h.disabled.length}件のフィードが取得に失敗して停止しています。`}{" "}
      <a href="/feeds">フィード一覧を見る</a>
    </div>
  );
};

// ------------------------------------------------------------ ファビコン

// 中身が変わるのは自分が図形をいじったときだけなので、長めに持たせる
web.get("/favicon.svg", (c) =>
  c.body(FAVICON_SVG, 200, {
    "content-type": "image/svg+xml",
    "cache-control": "public, max-age=86400",
  }),
);

// ---------------------------------------------------------------- 未読

web.get("/", async (c) => {
  const d = readingDeps(c.env);
  const feedId = c.req.query("feed") ?? null;
  const [page, total, health] = await Promise.all([
    reading.listUnread(d, { feedId }),
    reading.countUnread(d),
    reading.inspectHealth(d),
  ]);

  return c.html(
    <Layout title="未読" unread={total} view="unread">
      <HealthNotice h={health} />
      <SearchForm />
      {page.items.length === 0 ? (
        <div class="empty">
          <p>未読はありません。</p>
          <p>
            新しい記事は毎分の取得で入ります。<a href="/feeds">フィードを確認する</a>
          </p>
        </div>
      ) : (
        <>
          <ul class="rows">
            {page.items.map((a) => (
              <Row a={a} />
            ))}
          </ul>
          {page.truncated && <p class="count">上限 {page.limit} 件で打ち切っています。</p>}
        </>
      )}
    </Layout>,
  );
});

// ---------------------------------------------------------------- 検索

web.get("/search", async (c) => {
  const d = readingDeps(c.env);
  const q = c.req.query("q") ?? "";
  const [result, total] = await Promise.all([
    reading.searchArticles(d, { query: q }),
    reading.countUnread(d),
  ]);

  return c.html(
    <Layout title={result.searched ? `「${q}」の検索結果` : "検索"} unread={total} view="search">
      <SearchForm q={q} />
      {!result.searched ? (
        <div class="empty">
          <p>タイトルと本文から探します。</p>
        </div>
      ) : result.page.items.length === 0 ? (
        <div class="empty">
          <p>「{q}」に一致する記事はありません。</p>
          <p>別の語で試すか、フィードが取得できているか確認してください。</p>
        </div>
      ) : (
        <ul class="rows">
          {result.page.items.map((a) => (
            <Row a={a} />
          ))}
        </ul>
      )}
    </Layout>,
  );
});

// ---------------------------------------------------------------- スター

web.get("/starred", async (c) => {
  const d = readingDeps(c.env);
  const [page, total] = await Promise.all([
    reading.listStarred(d, { limit: Limit.MAX }),
    reading.countUnread(d),
  ]);

  return c.html(
    <Layout title="スター" unread={total} view="starred">
      {page.items.length === 0 ? (
        <div class="empty">
          <p>スターを付けた記事はここに残ります。</p>
        </div>
      ) : (
        <ul class="rows">
          {page.items.map((a) => (
            <Row a={a} showRead={false} />
          ))}
        </ul>
      )}
    </Layout>,
  );
});

// ---------------------------------------------------------------- 本文

web.get("/articles/:id", async (c) => {
  const d = readingDeps(c.env);
  const [result, total] = await Promise.all([
    reading.getArticle(d, c.req.param("id")),
    reading.countUnread(d),
  ]);

  if (!result.found) {
    return c.html(
      <Layout title="記事が見つかりません" unread={total}>
        <div class="empty">
          <p>この記事は存在しません。削除されたか、URL が誤っています。</p>
          <p>
            <a href="/">未読に戻る</a>
          </p>
        </div>
      </Layout>,
      404,
    );
  }

  const a = result.article;
  return c.html(
    <Layout title={a.title} unread={total} view="article">
      <article class="body">
        <h1>{a.title}</h1>
        <div class="src">
          {timeLabel(a.publishedAt ?? a.fetchedAt)} ・{" "}
          <a href={a.url} target="_blank" rel="noreferrer noopener">
            元記事
          </a>
        </div>
        {result.bodyAvailable ? (
          // フィードが配信した HTML をそのまま出す。
          // 単一ユーザーかつ購読先を自分で選んでいる前提。
          // 不特定のフィードを扱うようになったら sanitize を入れること。
          <div class="content" dangerouslySetInnerHTML={{ __html: a.bodyHtml ?? "" }} />
        ) : (
          <div class="empty">
            <p>このフィードは本文を配信していません。</p>
            <p>
              <a href={a.url} target="_blank" rel="noreferrer noopener">
                元サイトで読む
              </a>
            </p>
          </div>
        )}
      </article>
    </Layout>,
  );
});

// ---------------------------------------------------------------- フィード

web.get("/feeds", async (c) => {
  const d = readingDeps(c.env);
  const [feeds, total] = await Promise.all([reading.listFeeds(d), reading.countUnread(d)]);

  return c.html(
    <Layout title="フィード" unread={total} view="feeds">
      <AddFeedForm notice={c.req.query("added")} />
      {feeds.length === 0 ? (
        <div class="empty">
          <p>フィードがまだありません。</p>
          <p>上の欄に RSS / Atom の URL を入れると購読が始まります。</p>
        </div>
      ) : (
        <table class="feeds">
          <thead>
            <tr>
              <th>フィード</th>
              <th>最終取得</th>
              <th>状態</th>
            </tr>
          </thead>
          <tbody>
            {feeds.map((f) => (
              <tr class={f.enabled ? "" : "off"}>
                <td>
                  <a href={`/?feed=${f.id.value}`}>{f.title ?? f.url}</a>
                </td>
                <td class="num">{timeLabel(f.lastSuccessAt)}</td>
                <td>{feedLabel(f)}</td>
              </tr>
            ))}
          </tbody>
        </table>
      )}
    </Layout>,
  );
});

/**
 * 購読の追加。
 *
 * フォーム送信なので、結果は文字列ではなくリダイレクトで返す。
 * 再読み込みで二重送信になるのを避ける（POST/Redirect/GET）。
 *
 * URL の不正は FeedUrl が例外を投げるが、ここは利用者の入力ミスであって
 * 404 ではないので、onError に流さずフォームへ差し戻す。
 */
web.post("/feeds", async (c) => {
  const form = await c.req.formData();
  // FormData.get は File も返しうる。ファイルが来たら空として扱う
  const field = (name: string): string => {
    const v = form.get(name);
    return typeof v === "string" ? v : "";
  };
  const url = field("url");
  const title = field("title");

  let result;
  try {
    result = await addFeed(subscribeDeps(c.env), { url, title });
  } catch (e) {
    if (e instanceof InvalidValueError) return c.redirect("/feeds?added=invalid", 303);
    throw e;
  }

  return c.redirect(result.created ? "/feeds?added=ok" : "/feeds?added=duplicate", 303);
});

// ---------------------------------------------------------------- 更新API
// クライアントの fetch から呼ぶ。ページ遷移させないための最小 API。

web.post("/api/articles/:id/read", async (c) => {
  const d = readingDeps(c.env);
  const r = await reading.markRead(d, [c.req.param("id")]);
  if (r.notFound.length > 0) return c.text("Not found", 404);
  return c.json({ unread: await reading.countUnread(d) });
});

web.post("/api/articles/:id/star", async (c) => {
  const d = readingDeps(c.env);
  const r = await reading.toggleStar(d, c.req.param("id"));
  if (!r.found) return c.text("Not found", 404);
  return c.json({ starred: r.starred, unread: await reading.countUnread(d) });
});

web.post("/api/feeds/:id/read-all", async (c) => {
  const before = c.req.query("before");
  if (!before) {
    // 一括既読は時点指定を必須にする。
    // 直前に表示した一覧の範囲だけを既読にするため。
    return c.json({ error: "before は必須です（表示していた時点の ISO8601）" }, 400);
  }
  const r = await reading.markReadInFeed(readingDeps(c.env), {
    feedId: c.req.param("id"),
    before,
  });
  return c.json(r);
});

export default web;
