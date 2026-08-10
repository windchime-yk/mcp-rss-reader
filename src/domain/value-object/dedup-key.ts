/**
 * 記事の重複判定キー
 *
 * UNIQUE(feed_id, dedup_key) と対になる値。
 *
 * Identifier を継承しないのは、これが**採番した識別子ではない**ため。
 * 中身は配信側の guid（任意文字列。URL 丸ごとのこともある）か、
 * 正規化した link の FNV-1a ハッシュである。ULID の制約は当てはまらず、
 * 逆にこちらの緩い上限を Identifier に持ち込むと、ULID であるはずの
 * ArticleId が500文字の任意文字列を受け付けてしまう。
 *
 * 大文字化もしない。guid は大小を区別する任意文字列なので、
 * 揃えると別記事が同一視される方向の事故になる。
 */

import { z } from "zod";
import { ValueObject } from "./value-object.ts";

/** guid に URL 丸ごとが入ることがあるので長めに許容する */
const SCHEMA = z.string().min(1, "空にできません").max(500, "500文字以内であること");

export class DedupKey extends ValueObject<string> {
  private constructor(protected readonly raw: string) {
    super(raw);
  }

  protected schema() {
    return SCHEMA;
  }

  /** 不正なら InvalidValueError */
  static from(raw: string): DedupKey {
    return new DedupKey(raw.trim());
  }

  /** パース結果から決める。guid があればそれ、無ければ正規化 link のハッシュ。 */
  static derive(guid: string | null, normalizedUrlHash: string): DedupKey {
    return DedupKey.from(guid ?? normalizedUrlHash);
  }
}
