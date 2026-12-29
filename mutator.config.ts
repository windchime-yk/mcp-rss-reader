import { defineConfig } from "@mizchi/mutator";

// 対象は既定の src 配下すべて。隣接するテストが無いファイルも、抜けとして見えるように外さない。
// しきい値は置かず、critical 以外は生き残りがあっても失敗にしない（結果を見るためのもの）。
export default defineConfig({
  runner: "vitest",
  vitestConfig: "vitest.config.ts",
  // /mcp の本人確認はここだけが頼りなので、検出できない変異が1件でもあれば失敗にする。
  // 書き換えても結果が変わらない変異は、理由を付けて mutator accept で記録する
  critical: ["src/adapters/access-jwt.ts"],
  // text は一覧を途中で省略するので、全件は .mutator/report の HTML で見る
  reporters: ["text", "html", "json"],
});
