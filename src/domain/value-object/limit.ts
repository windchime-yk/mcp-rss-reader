/**
 * 一覧の件数上限
 *
 * LLM のコンテキストと画面の両方を守るため、一覧系は必ずここを通す。
 */

import { z } from "zod";
import { ValueObject } from "./value-object.ts";

const MAX = 50;
const DEFAULT = 20;

const SCHEMA = z
  .number()
  .int("整数であること")
  .min(1, "1以上であること")
  .max(MAX, `${MAX}以下であること`);

export class Limit extends ValueObject<number> {
  static readonly MAX = MAX;
  static readonly DEFAULT = DEFAULT;

  private constructor(protected readonly raw: number) {
    super(raw);
  }

  protected schema() {
    return SCHEMA;
  }

  /**
   * 不正値・未指定は既定値に丸め、例外にはしない
   * （エージェントは平気で 10000 を渡してくる。拒否するより丸めるほうが実用的）。
   *
   * 丸めるのはここまで。スキーマを通らない値が残っていれば、
   * それは外から来た値の問題ではなく丸め処理の実装ミスである。
   */
  static from(raw?: number | null): Limit {
    if (raw === undefined || raw === null || !Number.isFinite(raw)) {
      return new Limit(DEFAULT);
    }
    return new Limit(Math.min(Math.max(Math.trunc(raw), 1), MAX));
  }

  /** 上限ちょうどなら、続きがある可能性がある */
  reached(count: number): boolean {
    return count === this.value;
  }
}
