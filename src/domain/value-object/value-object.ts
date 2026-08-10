/**
 * 値オブジェクトの基底
 *
 * 単一のプリミティブを包む値オブジェクトが共有するもの
 * （不変条件の検査・`value`・`equals`・直列化）をここに集める。
 *
 * ## 不変条件は zod スキーマで書き、生成のたびに必ず走る
 *
 * `schema()` が返すスキーマを基底のコンストラクタで検査する。
 * 生成経路がどれだけ増えても、検査を通らないインスタンスは存在しえない。
 * 「検証関数を呼び忘れる」経路が塞がる。
 *
 * ドメイン層で外部ライブラリに依存するのは zod だけに限る。値の正しさを
 * 手書きの if で表すと条件の書き漏らしに気付けないため、ここは宣言的な
 * 記述に寄せる。zod は境界（MCP の inputSchema）で既に使っており、
 * バンドルにも既に載っているので追加コストは無い。
 *
 * ## 実装上の制約
 *
 * `schema()` は **メソッドでなければならない**。`super()` はサブクラスの
 * parameter property 代入より先に走るため、インスタンスフィールドとして
 * 持たせるとこの時点で `undefined` になる。メソッドはプロトタイプ上に
 * あるので先に使える。同じ理由で `schema()` と検査対象は `this` を
 * 参照してはならない（検査対象は引数で受ける）。
 *
 * スキーマ自体はモジュールレベルの定数として1度だけ組み立て、
 * `schema()` はその参照を返すだけにすること。生成のたびに
 * 組み立て直すと無駄が大きい。
 *
 * ## 正規化と検証の分担
 *
 * 正規化（trim・クランプ・書式の解釈）は静的ファクトリ `from` の仕事、
 * 不変条件の検査は `schema()` の仕事と分ける。
 * `from` は「外から来た雑な値をどう受け止めるか」を型ごとに決める
 * （丸める・null を返す）。したがってスキーマ違反で例外が飛ぶのは、
 * 外部入力が汚いときではなく正規化の実装が壊れているときである。
 *
 * ## 保持をサブクラスに宣言させる理由
 *
 * TypeScript は構造的部分型なので、「class である」だけでは区別されない。
 * これが無いと `ArticleId` と `FeedId` は同じ形になり、取り違えても
 * 型検査を通ってしまう（`private constructor` でも防げない。あれは静的側の
 * 性質で、インスタンス型の互換性には効かない）。
 *
 * private / protected メンバは「どの宣言に由来するか」で区別される。
 * そこで実データ `raw` を `protected abstract` として各サブクラスに
 * 宣言させる。判別のためだけの標識は持たず、保持そのものが
 * 名前的型付けを兼ねる。書き忘れは TS2515 で弾かれる。
 *
 * ## T の制約
 *
 * `equals` が `===` で足りる範囲に限るためプリミティブに制限している。
 * オブジェクトを包みたい場合はこの基底に乗せない（参照比較になる）。
 */

import type { ZodType } from "zod";

/**
 * 値オブジェクトの不変条件違反。
 *
 * ZodError をそのまま外へ出さない。zod を使っているのは domain の
 * 実装都合であって、呼び出し側が知るべきことではないため。
 */
export class InvalidValueError extends Error {
  readonly kind: string;
  readonly raw: unknown;
  /** zod が報告した違反理由 */
  readonly reasons: readonly string[];

  constructor(kind: string, raw: unknown, reasons: readonly string[]) {
    super(`${kind} として不正な値です: ${JSON.stringify(raw)}（${reasons.join(" / ")}）`);
    this.name = "InvalidValueError";
    this.kind = kind;
    this.raw = raw;
    this.reasons = reasons;
  }
}

export abstract class ValueObject<T extends string | number> {
  protected abstract readonly raw: T;

  protected constructor(value: T) {
    const result = this.schema().safeParse(value);
    if (!result.success) {
      throw new InvalidValueError(
        this.constructor.name,
        value,
        result.error.issues.map((i) => i.message),
      );
    }
  }

  /**
   * 不変条件。モジュールレベルの定数を返すこと（毎回組み立てない）。
   *
   * **検査だけを書く。変換を書いても効かない。** 保持する値はサブクラスの
   * parameter property が受け取った引数であり、`safeParse` の出力ではない。
   * `.trim()` や `.toUpperCase()` のような変換をスキーマに書いても
   * 捨てられる。正規化が要るなら `from` で行うこと。
   * （`.uppercase()` は変換ではなく「大文字であること」の検査なので問題ない）
   */
  protected abstract schema(): ZodType<T>;

  get value(): T {
    return this.raw;
  }

  equals(other: this): boolean {
    return this.raw === other.raw;
  }

  /**
   * JSON では中身だけを出す。
   *
   * 実装しないと保持フィールドがそのまま `{"raw": ...}` として出てしまい、
   * MCP のレスポンス形状が変わる。値オブジェクトは MCP の返却に
   * 広く載るので、基底に置いて取りこぼしを無くす。
   */
  toJSON(): T {
    return this.raw;
  }
}
