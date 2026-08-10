/**
 * 時点
 *
 * 保持するのは必ず ISO8601（UTC）。生成経路を絞ることで、
 * 「どの列がどの書式か」を呼び出し側が覚えなくて済むようにする。
 *
 * 入口を3つに分けているのは、不正値に対して取るべき態度が違うため:
 *  - from     : Date から。失敗しない
 *  - restore  : このアプリが書いた列から。壊れていたら例外（黙って隠さない）
 *  - parse    : 外から来た値・フィード由来の値から。読めなければ null
 *
 * フィードの pubDate は RFC 822（"Mon, 08 Aug 2026 12:00:00 GMT"）で来る。
 * parse はそれも受けて ISO に正規化する。
 */

import { z } from "zod";
import { ValueObject } from "./value-object.ts";

/**
 * ISO8601（UTC）そのものであることを見る。
 *
 * `z.iso.datetime()` では足りない。あれは "2026-08-08T12:00:00Z" のような
 * 正規化前の表記も通してしまう。RFC 822 や秒精度違いのまま保持されると
 * 文字列比較（isSameOrBefore）と SQL の範囲指定が壊れるため、
 * toISOString() の出力と一致するかを往復で確かめる。
 */
const SCHEMA = z.string().refine((s) => {
  const t = Date.parse(s);
  return Number.isFinite(t) && new Date(t).toISOString() === s;
}, "ISO8601(UTC) に正規化済みであること");

export class Instant extends ValueObject<string> {
  private constructor(protected readonly raw: string) {
    super(raw);
  }

  protected schema() {
    return SCHEMA;
  }

  static from(d: Date): Instant {
    return new Instant(d.toISOString());
  }

  /**
   * このアプリが書いた列（fetched_at, next_fetch_at など）から復元する。
   * 読めなければデータ破損なので例外を投げる。
   */
  static restore(raw: string): Instant {
    const i = Instant.parse(raw);
    if (i === null) throw new RangeError(`Instant として不正な値です: ${JSON.stringify(raw)}`);
    return i;
  }

  /** 読めれば ISO に正規化して返す。読めなければ null。 */
  static parse(raw: string): Instant | null {
    const t = Date.parse(raw);
    return Number.isFinite(t) ? new Instant(new Date(t).toISOString()) : null;
  }

  /** 読めなければ null を通す。null 許容列の復元用。 */
  static parseNullable(raw: string | null): Instant | null {
    return raw === null ? null : Instant.parse(raw);
  }

  toDate(): Date {
    return new Date(this.value);
  }

  toEpochMs(): number {
    return Date.parse(this.value);
  }

  plusMinutes(minutes: number): Instant {
    return Instant.from(new Date(this.toEpochMs() + minutes * 60_000));
  }

  isSameOrBefore(other: Instant): boolean {
    return this.value <= other.value;
  }

  isBefore(other: Instant): boolean {
    return this.value < other.value;
  }

  /** this から other までの経過時間（時間単位）。other が後なら正。 */
  hoursUntil(other: Instant): number {
    return (other.toEpochMs() - this.toEpochMs()) / 3_600_000;
  }
}
