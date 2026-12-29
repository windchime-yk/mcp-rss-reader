/**
 * Web UI のシェル
 *
 * 方針:
 *  - Web フォントを読み込まない（Worker が静的配信を持たないため、
 *    依存とリクエストを増やさない）。本文は system stack、
 *    メタ情報（時刻・フィード名・件数）は等幅で役割を分ける
 *  - クライアント JS は既読/スターのトグルだけ。ページ遷移させない
 *  - 既読にすると行がその場で畳まれて消える。一覧が目に見えて減るのが
 *    この道具の本質なので、そこに一点だけ動きを置く
 */

import type { FC, PropsWithChildren } from "hono/jsx";

const CSS = `
:root {
  --ink: #16181d;
  --muted: #6b7280;
  --faint: #9aa1ac;
  --rule: #e6e8ec;
  --bg: #ffffff;
  --surface: #f7f8fa;
  --accent: #3730a3;
  --warn: #b45309;
  --mono: ui-monospace, SFMono-Regular, "SF Mono", Menlo, Consolas, monospace;
  --sans: system-ui, -apple-system, "Hiragino Kaku Gothic ProN", "Noto Sans JP", sans-serif;
}
@media (prefers-color-scheme: dark) {
  :root {
    --ink: #e8eaed; --muted: #9aa1ac; --faint: #6b7280;
    --rule: #2a2e37; --bg: #101216; --surface: #171a20;
    --accent: #a5b4fc; --warn: #f59e0b;
  }
}
* { box-sizing: border-box; }
body {
  margin: 0; background: var(--bg); color: var(--ink);
  font-family: var(--sans); font-size: 15px; line-height: 1.65;
  -webkit-text-size-adjust: 100%;
}
a { color: var(--accent); text-decoration: none; }
a:hover { text-decoration: underline; }
:focus-visible { outline: 2px solid var(--accent); outline-offset: 2px; }

.wrap { max-width: 820px; margin: 0 auto; padding: 0 16px 64px; }

header.bar {
  position: sticky; top: 0; z-index: 5;
  background: var(--bg); border-bottom: 1px solid var(--rule);
  padding: 12px 0; margin-bottom: 20px;
}
.bar-inner { max-width: 820px; margin: 0 auto; padding: 0 16px;
  display: flex; gap: 16px; align-items: baseline; flex-wrap: wrap; }
.brand { font-weight: 620; letter-spacing: -0.01em; }
.count { font-family: var(--mono); font-size: 12px; color: var(--muted); }
nav.links { margin-left: auto; display: flex; gap: 14px; font-size: 13px; }

form.search { display: flex; gap: 8px; margin: 0 0 20px; }
form.search input {
  flex: 1; padding: 8px 10px; font: inherit;
  background: var(--surface); color: var(--ink);
  border: 1px solid var(--rule); border-radius: 6px;
}
form.search button {
  padding: 8px 14px; font: inherit; cursor: pointer;
  background: var(--surface); color: var(--ink);
  border: 1px solid var(--rule); border-radius: 6px;
}

/* 購読の追加。URL を主役にし、表示名は補助に見せる */
form.add-feed {
  display: flex; flex-wrap: wrap; gap: 8px; margin: 0 0 20px;
}
form.add-feed input {
  padding: 8px 10px; font: inherit;
  background: var(--surface); color: var(--ink);
  border: 1px solid var(--rule); border-radius: 6px;
}
form.add-feed input[name="url"] { flex: 1 1 320px; }
form.add-feed input[name="title"] { flex: 0 1 180px; }
form.add-feed button {
  padding: 8px 14px; font: inherit; cursor: pointer;
  background: var(--surface); color: var(--ink);
  border: 1px solid var(--rule); border-radius: 6px;
}
form.add-feed .note {
  flex-basis: 100%; margin: 0; font-size: 13px; color: var(--muted);
}

.rows { list-style: none; margin: 0; padding: 0; }
.row {
  display: grid; grid-template-columns: 1fr auto; gap: 4px 12px;
  padding: 12px 0; border-bottom: 1px solid var(--rule);
  overflow: hidden;
}
.row-title { font-weight: 520; }
.row-meta {
  grid-column: 1; font-family: var(--mono); font-size: 12px; color: var(--muted);
  display: flex; gap: 10px; flex-wrap: wrap;
}
.row-actions { grid-row: 1 / span 2; grid-column: 2; display: flex; gap: 6px; align-items: start; }
.row button {
  font: inherit; font-size: 12px; cursor: pointer; padding: 4px 9px;
  background: transparent; color: var(--muted);
  border: 1px solid var(--rule); border-radius: 999px;
}
.row button:hover { color: var(--ink); border-color: var(--faint); }
.row button[aria-pressed="true"] { color: var(--warn); border-color: var(--warn); }

/* 既読にすると行が畳まれて消える */
.row.leaving {
  transition: height 180ms ease, opacity 140ms ease,
              padding 180ms ease, border-width 180ms ease;
  height: 0 !important; opacity: 0; padding-top: 0; padding-bottom: 0;
  border-bottom-width: 0;
}
@media (prefers-reduced-motion: reduce) {
  .row.leaving { transition: none; }
}

/* スター一覧で★を外した行。取り消せるよう、ボタンは薄くしない */
.row.unstarred .row-title, .row.unstarred .row-meta { opacity: 0.45; }

.empty { padding: 48px 0; color: var(--muted); }
.empty p { margin: 0 0 8px; }

.notice {
  border: 1px solid var(--warn); border-radius: 8px;
  padding: 10px 12px; margin: 0 0 20px;
  font-size: 13px; color: var(--warn);
}
.notice a { color: inherit; text-decoration: underline; }

article.body { margin-top: 8px; }
article.body h1 { font-size: 22px; line-height: 1.35; margin: 0 0 6px; letter-spacing: -0.01em; }
article.body .src { font-family: var(--mono); font-size: 12px; color: var(--muted); margin-bottom: 24px; }
article.body .content { overflow-wrap: anywhere; }
article.body .content img, article.body .content video { max-width: 100%; height: auto; }
article.body .content pre {
  overflow-x: auto; background: var(--surface); padding: 12px;
  border-radius: 6px; font-family: var(--mono); font-size: 13px;
}
article.body .content code { font-family: var(--mono); font-size: 0.92em; }
article.body .content blockquote {
  margin: 0 0 1em; padding-left: 14px; border-left: 2px solid var(--rule); color: var(--muted);
}

table.feeds { width: 100%; border-collapse: collapse; font-size: 14px; }
table.feeds th, table.feeds td {
  text-align: left; padding: 9px 8px; border-bottom: 1px solid var(--rule);
}
table.feeds th { font-size: 12px; font-weight: 560; color: var(--muted); }
table.feeds td.num { font-family: var(--mono); text-align: right; }
table.feeds tr.off td { color: var(--muted); }
`;

const CLIENT = `
// 既読/スターのトグル。ページ遷移させない。
document.addEventListener("click", async (ev) => {
  const btn = ev.target.closest("button[data-act]");
  if (!btn) return;
  const row = btn.closest(".row");
  const id = btn.dataset.id;
  const act = btn.dataset.act;
  btn.disabled = true;
  try {
    const res = await fetch("/api/articles/" + id + "/" + act, { method: "POST" });
    if (!res.ok) throw new Error(await res.text());
    const result = await res.json();
    showUnread(result.unread);
    if (act === "read" && row) {
      // 高さを固定してから畳む（auto からは遷移できない）
      row.style.height = row.offsetHeight + "px";
      requestAnimationFrame(() => row.classList.add("leaving"));
      row.addEventListener("transitionend", () => row.remove(), { once: true });
      setTimeout(() => row.remove(), 400);
    } else if (act === "star") {
      const on = result.starred;
      btn.setAttribute("aria-pressed", String(on));
      // スター済みは未読から外れる仕様なので、未読一覧では行も消す
      if (on && row && document.body.dataset.view === "unread") {
        row.style.height = row.offsetHeight + "px";
        requestAnimationFrame(() => row.classList.add("leaving"));
        setTimeout(() => row.remove(), 400);
      } else {
        // スター一覧では消さずに薄くする。押し直せば戻せる
        if (row && document.body.dataset.view === "starred") {
          row.classList.toggle("unstarred", !on);
        }
        btn.disabled = false;
      }
    }
  } catch (e) {
    btn.disabled = false;
    alert("更新できませんでした: " + e.message);
  }
});

function showUnread(n) {
  const el = document.querySelector("[data-unread-count]");
  if (!el) return;
  el.dataset.unreadCount = String(n);
  el.textContent = n + " unread";
}
`;

export const Layout: FC<
  PropsWithChildren<{
    title: string;
    unread?: number;
    view?: string;
  }>
> = ({ title, unread, view, children }) => (
  <html lang="ja">
    <head>
      <meta charset="utf-8" />
      <meta name="viewport" content="width=device-width, initial-scale=1" />
      <meta name="color-scheme" content="light dark" />
      <link rel="icon" href="/favicon.svg" type="image/svg+xml" />
      <title>{title}</title>
      <style dangerouslySetInnerHTML={{ __html: CSS }} />
    </head>
    <body data-view={view ?? ""}>
      <header class="bar">
        <div class="bar-inner">
          <a href="/" class="brand">
            RSS
          </a>
          {unread !== undefined && (
            <span class="count" data-unread-count={String(unread)}>
              {unread} unread
            </span>
          )}
          <nav class="links">
            <a href="/">未読</a>
            <a href="/starred">スター</a>
            <a href="/feeds">フィード</a>
          </nav>
        </div>
      </header>
      <main class="wrap">{children}</main>
      <script dangerouslySetInnerHTML={{ __html: CLIENT }} />
    </body>
  </html>
);
