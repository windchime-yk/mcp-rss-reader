import { defineConfig } from "@mizchi/mutator";

// 対象は既定の src 配下すべて。隣接するテストが無いファイルも、抜けとして見えるように外さない。
// しきい値は置かず、生き残りがあっても失敗にしない（結果を見るためのもの）。
export default defineConfig({
  runner: "vitest",
  vitestConfig: "vitest.config.ts",
  // text は一覧を途中で省略するので、全件は .mutator/report の HTML で見る
  reporters: ["text", "html", "json"],
});
