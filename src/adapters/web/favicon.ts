/**
 * ファビコン
 *
 * 方針:
 *  - Worker が静的配信を持たないので、SVG を文字列で持ってルートから返す。
 *    画像ファイルを置くために assets の設定を足すほどのものではない
 *  - 色は layout.tsx の --accent（#3730a3）に合わせる。RSS 記号の定番である
 *    橙は使わない。タブに並んだとき、他のサイトと違う色のほうが見つけやすい
 *  - 記号は塗り分けず単色。16px では階調が潰れるので、形だけで持たせる
 *  - 線幅 3.6/32 は 16px 表示で 1.8px。これ以上細くすると点と弧が繋がって見える
 *  - 図形は 32 の枠に対して余白 6.8 で上下左右とも揃えてある（点の左端と
 *    外弧の右端・上端が基準）。数値を動かすときはこの釣り合いを崩さないこと
 */

export const FAVICON_SVG =
  `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 32 32" width="32" height="32">` +
  `<rect width="32" height="32" rx="7" fill="#3730a3"/>` +
  `<g fill="none" stroke="#ffffff" stroke-width="3.6" stroke-linecap="round">` +
  `<path d="M10 14.8A7.2 7.2 0 0 1 17.2 22"/>` +
  `<path d="M10 8.8A13.2 13.2 0 0 1 23.2 22"/>` +
  `</g>` +
  `<circle cx="10" cy="22" r="3.2" fill="#ffffff"/>` +
  `</svg>`;
