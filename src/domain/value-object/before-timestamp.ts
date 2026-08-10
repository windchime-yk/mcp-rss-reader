/**
 * フィード単位の一括既読で使う時点
 *
 * 現在時刻を超える値は必ず丸める。LLM は 9999-12-31 を渡してくるし、
 * Web UI 側もクライアントの時計がずれていれば未来を送ってくる。
 * 丸めを型の外に置くと呼び忘れるので、この型は丸め済みでしか存在しない。
 *
 * ValueObject を継承しないのは、包む値が Instant（オブジェクト）であり、
 * 基底の `===` による equals が参照比較になってしまうため。
 * 「丸めたか」という付随情報も持つので、単一値の器には収まらない。
 */

import { Instant } from "./instant.ts";

export class BeforeTimestamp {
  private constructor(
    private readonly at: Instant,
    /** 未来の値・不正な値だったので現在時刻に丸めた */
    readonly clamped: boolean,
  ) {}

  get value(): Instant {
    return this.at;
  }

  static from(raw: string, now: Date): BeforeTimestamp {
    const parsed = Instant.parse(raw);
    if (parsed === null || parsed.toEpochMs() > now.getTime()) {
      return new BeforeTimestamp(Instant.from(now), true);
    }
    return new BeforeTimestamp(parsed, false);
  }
}
