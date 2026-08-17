import { defineConfig } from "vite";
import react from "@vitejs/plugin-react";
import { viteSingleFile } from "vite-plugin-singlefile";

/**
 * ビルドは2系統ある。
 *
 * 1. 通常ビルド（npm run build）
 *    GitHub Pages で公開する。JS・CSSを別ファイルに分割する。
 *    公開URLが /<リポジトリ名>/ 配下になるため base を切り替える。
 *
 * 2. 単一ファイルビルド（npm run build:standalone）
 *    JS・CSSをすべてHTMLへ埋め込む。ブラウザで直接開けるため、
 *    Node.js環境がない相手にファイル1つを渡して見てもらえる。
 */
const standalone = process.env.STANDALONE === "true";

export default defineConfig({
  plugins: [react(), ...(standalone ? [viteSingleFile()] : [])],
  base: standalone ? "./" : process.env.GITHUB_PAGES === "true" ? "/lumina-ec-design/" : "/",
  build: standalone
    ? { outDir: "standalone", assetsInlineLimit: 100000000, cssCodeSplit: false, emptyOutDir: true }
    : { outDir: "dist" },
});
