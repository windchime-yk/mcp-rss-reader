/**
 * 記事の識別子
 */

import { Identifier, trimId } from "./identifier.ts";

export class ArticleId extends Identifier {
  private constructor(protected readonly raw: string) {
    super(raw);
  }

  /** 不正なら InvalidValueError。生成経路をここ1本に絞るための唯一の入口 */
  static from(raw: string): ArticleId {
    return new ArticleId(trimId(raw));
  }
}
