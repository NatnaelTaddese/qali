import { readFile, writeFile } from "node:fs/promises";
import path from "node:path";

import tailwindcss from "@tailwindcss/vite";
import { tanstackRouter } from "@tanstack/router-plugin/vite";
import react from "@vitejs/plugin-react";
import { defineConfig, type Plugin } from "vite";

import { PAGES, headTags, pageFor } from "./src/seo";

const SEO_BLOCK = /<!--seo-->[\s\S]*?<!--\/seo-->/;

/** Writes each page's title, description and link-preview tags (src/seo.ts)
 * into the served HTML, where crawlers that don't run JavaScript can read
 * them. index.html carries the homepage's; the build also writes one
 * <page>.html per other path, which Cloudflare serves at the bare path. The
 * dev server fills index.html for whichever path was asked for. */
function seoPages(): Plugin {
  let outDir = "dist";
  const block = (pagePath: string) =>
    `<!--seo-->\n    ${headTags(pageFor(pagePath))}\n    <!--/seo-->`;
  return {
    name: "qali-seo-pages",
    configResolved(config) {
      outDir = path.resolve(config.root, config.build.outDir);
    },
    transformIndexHtml(html, ctx) {
      if (!ctx.filename.endsWith("index.html")) return html;
      const pagePath = ctx.server ? (ctx.originalUrl ?? "/").split(/[?#]/)[0]!.replace(/\/$/, "") || "/" : "/";
      return html.replace(SEO_BLOCK, block(pagePath));
    },
    async writeBundle() {
      const index = await readFile(path.join(outDir, "index.html"), "utf8");
      for (const page of PAGES) {
        if (page.path === "/") continue;
        await writeFile(
          path.join(outDir, `${page.path.slice(1)}.html`),
          index.replace(SEO_BLOCK, block(page.path)),
        );
      }
    },
  };
}

export default defineConfig({
  server: {
    port: 3002,
  },
  resolve: {
    tsconfigPaths: true,
  },
  plugins: [
    tailwindcss(),
    tanstackRouter({
      target: "react",
      autoCodeSplitting: true,
    }),
    react(),
    seoPages(),
  ],
});
