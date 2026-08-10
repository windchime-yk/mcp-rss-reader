/**
 * 検索語
 *
 * 空白のみは検索とみなさない。
 * LIKE のワイルドカードはここでは触らない（SQL の組み立て側の責務）。
 */

import { z } from "zod";
import { ValueObject } from "./value-object.ts";

const SCHEMA = z.string().min(1, "空にできません");

export class SearchTerm extends ValueObject<string> {
  private constructor(protected readonly raw: string) {
    super(raw);
  }

  protected schema() {
    return SCHEMA;
  }

  /**
   * 空白のみなら null。検索を実行しないという判断を呼び出し側に返す。
   *
   * 「空なら検索しない」は業務上の分岐なので例外にしない。
   * 例外はスキーマ側、つまり空の SearchTerm を作ろうとした実装ミスに限る。
   */
  static from(raw: string): SearchTerm | null {
    const t = raw.trim();
    return t.length === 0 ? null : new SearchTerm(t);
  }
}
