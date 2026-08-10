/**
 * このアプリが採番する識別子の基底
 *
 * ArticleId と FeedId が該当する。どちらも ULID で、26文字固定の
 * Crockford Base32（紛らわしい I / L / O / U を含まない）。
 *
 * ULID を選んだ理由は SPEC の「記事の同一性」にある通り。26文字固定で
 * LLM が壊しにくく、配信側が guid を変えても内部 ID が動かないので
 * 既読状態が保たれる。
 *
 * **DedupKey はここに含めない。** あれは guid（任意文字列、URL 丸ごとの
 * こともある）か正規化 link のハッシュであって、採番した識別子ではない。
 * 一緒にすると上限を DedupKey 側に合わせざるを得ず、ULID であるはずの
 * ArticleId が500文字の任意文字列を受け付けてしまう。
 *
 * **`raw` はここに置けない。** protected メンバは「どの宣言に由来するか」で
 * 区別されるため、保持を基底へ集約すると ArticleId と FeedId が構造的に
 * 同じ型になり、取り違えを検出できなくなる。保持だけは各クラスが宣言する。
 */

import { ulid } from "@std/ulid";
import { z } from "zod";
import { ValueObject } from "./value-object.ts";

const SCHEMA = z.ulid("26文字の ULID であること").uppercase();

export abstract class Identifier extends ValueObject<string> {
  protected schema() {
    return SCHEMA;
  }

  /**
   * 新しい ID を採番する。
   *
   * 採番の方式（ULID であること）はドメインの決めごとなので、
   * 永続化層が `ulid()` を直接呼ぶのではなくここを通す。
   *
   * 静的メソッドの `this` 型でサブクラスの `from` を要求しているため、
   * `ArticleId.generate()` の戻り値は `ArticleId` になる。
   */
  static generate<T>(this: { from(raw: string): T }): T {
    return this.from(ulid());
  }
}

/**
 * 前後の空白を落とすだけ。**大文字化はしない。**
 *
 * 小文字の ULID は正規形ではないので、直さずに弾く。ここで大文字に
 * 変換すると、スキーマの `.uppercase()` が絶対に発火しなくなり、
 * 「大文字であること」という規則が宣言だけの飾りになる。
 *
 * ID はこのアプリが採番して呼び出し側へ渡した不透明な値であり、
 * 大小の揺れは呼び出し側が壊した証拠である。黙って直すと、
 * ID を書き換えている実装の存在に気付けない。
 *
 * 空白を落とすのは、値の表記ではなく転送経路の混入だから。
 */
export function trimId(raw: string): string {
  return raw.trim();
}
