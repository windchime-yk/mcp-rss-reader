import { describe, expect, it } from "vitest";
import { SearchTerm } from "./search-term.ts";

describe("SearchTerm.from", () => {
  it("空白のみは検索とみなさない", () => {
    expect(SearchTerm.from("   ")).toBeNull();
  });

  it("前後の空白は落とす", () => {
    expect(SearchTerm.from("  Workers  ")?.value).toBe("Workers");
  });

  it("LIKE のワイルドカードには触らない（SQL 組み立て側の責務）", () => {
    expect(SearchTerm.from("100%")?.value).toBe("100%");
  });
});
