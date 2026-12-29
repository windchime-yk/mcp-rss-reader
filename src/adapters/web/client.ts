/**
 * 画面で動く JS。既読/スターのトグルだけを受け持つ
 *
 * 文字列のまま <script> に埋め込む（Worker が静的配信を持たないため）。
 *
 *  - 状態は応答の値で決める。画面が古いこともあるので、押す前の見た目から
 *    反転させない。未読数も増減を計算せず、サーバが数えた値を出す
 *  - 未読一覧では行を畳んで消す。スター一覧では消さずに薄くし、
 *    押し間違えてもその場で戻せるようにする
 */
export const CLIENT = `
document.addEventListener("click", async (ev) => {
  const btn = ev.target.closest("button[data-act]");
  if (!btn) return;
  const row = btn.closest(".row");
  const view = document.body.dataset.view;
  btn.disabled = true;
  try {
    const res = await fetch("/api/articles/" + btn.dataset.id + "/" + btn.dataset.act, {
      method: "POST",
    });
    if (!res.ok) throw new Error(await res.text());
    const result = await res.json();
    showUnread(result.unread);

    if (btn.dataset.act === "read") {
      collapse(row);
      return;
    }
    btn.setAttribute("aria-pressed", String(result.starred));
    // スター済みは未読から外れる仕様なので、未読一覧では行も消す
    if (result.starred && view === "unread") {
      collapse(row);
      return;
    }
    if (view === "starred") row.classList.toggle("unstarred", !result.starred);
    btn.disabled = false;
  } catch (e) {
    btn.disabled = false;
    alert("更新できませんでした: " + e.message);
  }
});

function collapse(row) {
  // 高さを固定してから畳む（auto からは遷移できない）
  row.style.height = row.offsetHeight + "px";
  requestAnimationFrame(() => row.classList.add("leaving"));
  setTimeout(() => row.remove(), 400);
}

function showUnread(n) {
  const el = document.querySelector("[data-unread-count]");
  if (!el) return;
  el.dataset.unreadCount = String(n);
  el.textContent = n + " unread";
}
`;
