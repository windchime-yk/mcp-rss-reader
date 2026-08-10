/**
 * フィードの文字コード判定とデコード
 *
 * response.text() は Content-Type の charset しか見ない。
 * 日本語フィードには charset を書かず XML宣言にだけ encoding を書くものが
 * 残っているため、そのままだと文字化けする。
 *
 * 判定順序（XML仕様と実運用の折衷）:
 *   1. BOM
 *   2. HTTP Content-Type の charset
 *   3. XML宣言の encoding 属性
 *   4. UTF-8（既定）
 */

/** TextDecoder が受け付ける形にラベルを寄せる。 */
function normalizeLabel(raw: string): string {
  const s = raw
    .trim()
    .toLowerCase()
    .replace(/^["']|["']$/g, "");
  const alias: Record<string, string> = {
    shift_jis: "shift-jis",
    "shift jis": "shift-jis",
    sjis: "shift-jis",
    "x-sjis": "shift-jis",
    ms_kanji: "shift-jis",
    "windows-31j": "shift-jis",
    cp932: "shift-jis",
    euc_jp: "euc-jp",
    "x-euc-jp": "euc-jp",
    ujis: "euc-jp",
    iso2022jp: "iso-2022-jp",
    utf8: "utf-8",
  };
  return alias[s] ?? s;
}

/** Content-Type ヘッダから charset を取り出す。 */
function charsetFromContentType(ct: string | null): string | null {
  if (!ct) return null;
  const charset = ct.match(/charset\s*=\s*("[^"]+"|'[^']+'|[^;\s]+)/i)?.[1];
  return charset === undefined ? null : normalizeLabel(charset);
}

/**
 * 先頭バイト列から XML宣言の encoding を読む。
 * まだ文字コードが分からない段階なので latin1 相当で読む。
 * XML宣言は ASCII 範囲なのでこれで足りる。
 */
function charsetFromXmlDecl(bytes: Uint8Array): string | null {
  const head = bytes.subarray(0, 512);
  let s = "";
  for (const b of head) s += String.fromCharCode(b);
  const encoding = s.match(/<\?xml[^>]*\sencoding\s*=\s*("[^"]+"|'[^']+')/i)?.[1];
  return encoding === undefined ? null : normalizeLabel(encoding);
}

export interface DecodeResult {
  text: string;
  /** 実際に使ったエンコーディング */
  encoding: string;
  /** 判定の根拠（ログ用） */
  source: "bom" | "content-type" | "xml-decl" | "default";
  /** 指定されたラベルが未対応で UTF-8 に落ちたか */
  fellBack: boolean;
}

export function decodeFeedBytes(buffer: ArrayBuffer, contentType: string | null): DecodeResult {
  const bytes = new Uint8Array(buffer);

  // 1. BOM
  if (bytes.length >= 3 && bytes[0] === 0xef && bytes[1] === 0xbb && bytes[2] === 0xbf) {
    return decodeWith(buffer, "utf-8", "bom");
  }
  if (bytes.length >= 2 && bytes[0] === 0xff && bytes[1] === 0xfe) {
    return decodeWith(buffer, "utf-16le", "bom");
  }
  if (bytes.length >= 2 && bytes[0] === 0xfe && bytes[1] === 0xff) {
    return decodeWith(buffer, "utf-16be", "bom");
  }

  // 2. Content-Type
  const fromHeader = charsetFromContentType(contentType);
  if (fromHeader) return decodeWith(buffer, fromHeader, "content-type");

  // 3. XML宣言
  const fromDecl = charsetFromXmlDecl(bytes);
  if (fromDecl) return decodeWith(buffer, fromDecl, "xml-decl");

  // 4. 既定
  return decodeWith(buffer, "utf-8", "default");
}

function decodeWith(
  buffer: ArrayBuffer,
  label: string,
  source: DecodeResult["source"],
): DecodeResult {
  try {
    const dec = new TextDecoder(label);
    return { text: dec.decode(buffer), encoding: dec.encoding, source, fellBack: false };
  } catch {
    // 未知のラベルは RangeError。UTF-8 に落として続行する。
    // ここで例外を投げるとフィード1本の設定ミスで取得が止まるため。
    const dec = new TextDecoder("utf-8");
    return { text: dec.decode(buffer), encoding: "utf-8", source, fellBack: true };
  }
}

/** fetch のレスポンスをそのまま渡す用のラッパ。 */
export async function decodeFeedResponse(res: Response): Promise<DecodeResult> {
  const buf = await res.arrayBuffer();
  return decodeFeedBytes(buf, res.headers.get("content-type"));
}
