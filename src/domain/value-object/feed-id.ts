/**
 * フィードの識別子
 */

import { Identifier, trimId } from "./identifier.ts";

export class FeedId extends Identifier {
  private constructor(protected readonly raw: string) {
    super(raw);
  }

  /** 不正なら InvalidValueError */
  static from(raw: string): FeedId {
    return new FeedId(trimId(raw));
  }
}
