/**
 * 文字コード判定のテスト
 *
 * 判定を1つ間違えると本文が丸ごと文字化けするが、
 * 例外は出ないので気付きにくい。判定順序を押さえておく。
 */

import { describe, expect, it } from "vitest";
import { decodeFeedBytes } from "./decode-feed.ts";

/** ASCII 文字列をバイト列にする（XML宣言の組み立て用） */
function ascii(s: string): ArrayBuffer {
  const a = new Uint8Array(s.length);
  for (let i = 0; i < s.length; i++) a[i] = s.charCodeAt(i);
  return a.buffer;
}

function withBom(bom: number[], rest: string): ArrayBuffer {
  const body = new Uint8Array(ascii(rest));
  const out = new Uint8Array(bom.length + body.length);
  out.set(bom, 0);
  out.set(body, bom.length);
  return out.buffer;
}

describe("判定順序", () => {
  it("BOM を最優先する", () => {
    // Content-Type が別の指定をしていても BOM が勝つ
    const r = decodeFeedBytes(withBom([0xef, 0xbb, 0xbf], "<rss/>"), "text/xml; charset=euc-jp");
    expect(r.source).toBe("bom");
    expect(r.encoding).toBe("utf-8");
  });

  it("BOM が無ければ Content-Type を見る", () => {
    const r = decodeFeedBytes(ascii("<rss/>"), "application/rss+xml; charset=Shift_JIS");
    expect(r.source).toBe("content-type");
    expect(r.encoding).toBe("shift_jis");
  });

  it("Content-Type に charset が無ければ XML宣言を見る", () => {
    const r = decodeFeedBytes(
      ascii(`<?xml version="1.0" encoding="EUC-JP"?><rss/>`),
      "application/xml",
    );
    expect(r.source).toBe("xml-decl");
    expect(r.encoding).toBe("euc-jp");
  });

  it("どこにも無ければ UTF-8", () => {
    const r = decodeFeedBytes(ascii("<rss/>"), null);
    expect(r.source).toBe("default");
    expect(r.encoding).toBe("utf-8");
  });
});

describe("ラベルの正規化", () => {
  it("別名を TextDecoder が解る形に寄せる", () => {
    for (const label of ["Shift_JIS", "sjis", "windows-31j", "cp932"]) {
      const r = decodeFeedBytes(ascii("<rss/>"), `text/xml; charset=${label}`);
      expect(r.encoding).toBe("shift_jis");
      expect(r.fellBack).toBe(false);
    }
  });

  it("引用符付きの charset も読む", () => {
    const r = decodeFeedBytes(ascii("<rss/>"), 'text/xml; charset="utf-8"');
    expect(r.source).toBe("content-type");
    expect(r.fellBack).toBe(false);
  });
});

describe("実際のデコード", () => {
  it("EUC-JP の日本語を復元する", () => {
    // 「日本語」の EUC-JP バイト列
    const bytes = new Uint8Array([
      0x3c, 0x74, 0x3e, 0xc6, 0xfc, 0xcb, 0xdc, 0xb8, 0xec, 0x3c, 0x2f, 0x74, 0x3e,
    ]);
    const r = decodeFeedBytes(bytes.buffer, "text/xml; charset=euc-jp");
    expect(r.text).toBe("<t>日本語</t>");
  });
});

describe("未知のラベル", () => {
  it("例外にせず UTF-8 に落として続行する", () => {
    // フィード1本の設定ミスで取得全体が止まらないようにする
    const r = decodeFeedBytes(ascii("<rss/>"), "text/xml; charset=x-nonexistent-999");
    expect(r.fellBack).toBe(true);
    expect(r.encoding).toBe("utf-8");
    expect(r.text).toBe("<rss/>");
  });
});
