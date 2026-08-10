/**
 * 記事のドメインのテスト
 *
 * 「未読とは何か」は未読一覧・未読件数・一括既読の3箇所で効く規則なので、
 * スター済みの扱いを含めてここで固定する。
 */

import { describe, expect, it } from "vitest";
import { displayTitle, hasBody, isBulkReadTarget, isUnread } from "./article.ts";
import { Instant } from "./value-object/instant.ts";

const NOW = new Date("2026-08-08T12:00:00.000Z");
const instant = (iso: string) => Instant.from(new Date(iso));

describe("isUnread", () => {
  it("未読", () => {
    expect(isUnread({ readAt: null, starredAt: null })).toBe(true);
  });

  it("既読は未読でない", () => {
    expect(isUnread({ readAt: Instant.from(NOW), starredAt: null })).toBe(false);
  });

  it("スター済みは未読から外れる", () => {
    expect(isUnread({ readAt: null, starredAt: Instant.from(NOW) })).toBe(false);
  });
});

describe("displayTitle", () => {
  it("タイトル空はフォールバック", () => {
    expect(displayTitle("  ")).toBe("(no title)");
  });
});

describe("isBulkReadTarget", () => {
  const before = instant("2026-08-08T11:00:00.000Z");
  const old = instant("2026-08-08T10:00:00.000Z");
  const recent = instant("2026-08-08T11:30:00.000Z");

  it("時点以前の未読は一括既読の対象", () => {
    expect(isBulkReadTarget({ readAt: null, starredAt: null, fetchedAt: old }, before)).toBe(true);
  });

  it("時点より後は対象外", () => {
    expect(isBulkReadTarget({ readAt: null, starredAt: null, fetchedAt: recent }, before)).toBe(
      false,
    );
  });

  it("スター済みは対象外", () => {
    expect(
      isBulkReadTarget({ readAt: null, starredAt: Instant.from(NOW), fetchedAt: old }, before),
    ).toBe(false);
  });
});

describe("hasBody", () => {
  // 要約のみ配信のフィードを見分ける。get_article はこれで
  // 「元サイトへ案内する」かどうかを決める
  it("本文があれば true", () => {
    expect(hasBody({ bodyHtml: "<p>本文</p>" })).toBe(true);
  });

  it("null は false", () => {
    expect(hasBody({ bodyHtml: null })).toBe(false);
  });

  it("空文字も false", () => {
    expect(hasBody({ bodyHtml: "" })).toBe(false);
  });
});
