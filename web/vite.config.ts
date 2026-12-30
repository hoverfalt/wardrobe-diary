import { defineConfig, type Connect, type Plugin, type ResolvedConfig } from "vite";
import react from "@vitejs/plugin-react";
import { existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { dirname, resolve } from "node:path";
import { fetchPublicData } from "./src/lib/firestoreRest";
import { embedGarment, headTags, pageMeta, prerenderableGarmentId, prerenderBody, prerenderFile, PRERENDERED, SITE } from "./src/lib/pageMeta";
import type { Route } from "./src/lib/route";
import type { Garment } from "./src/types";

/** Two pages (R-16): index.html = the static landing page at "/", app.html = the app for every other path.
 *  Firebase Hosting does this with a rewrite (firebase.json); this plugin does the same in dev and preview. */
function appFallback(): Plugin {
  const rewrite = (outDir?: string): Connect.NextHandleFunction => (req, _res, next) => {
    const path = (req.url ?? "/").split("?")[0];
    const isFile = /\.[a-z0-9]+$/i.test(path) || path.startsWith("/@") || path.startsWith("/src/") || path.startsWith("/node_modules/");
    if (["/glossary", "/model", "/data", "/evals"].includes(path)) req.url = `${path}.html`; // generated semantic pages
    else if (outDir && !isFile && existsSync(resolve(outDir, prerenderFile(path)))) req.url = `/${prerenderFile(path)}`; // preview: built pages
    else if (outDir && path.startsWith("/garment/") && existsSync(resolve(outDir, `.${path}.html`))) req.url = `${path}.html`; // as cleanUrls
    else if (path !== "/" && !isFile) req.url = "/app.html";
    next();
  };
  return {
    name: "app-fallback",
    configureServer: (server) => void server.middlewares.use(rewrite()),
    configurePreviewServer: (server) => void server.middlewares.use(rewrite(server.config.build.outDir)),
  };
}

/** One HTML file per public app page (lib/pageMeta.ts): the app shell with the page's own title, description and
 *  canonical address, and a short text in #root until the app has loaded. Without them search engines see the
 *  same empty shell on every page (Search Console: "Discovered - currently not indexed", "Duplicate").
 *  Garment pages too (R-54): one per garment in the public data as read at build time, written as
 *  garment/<id>.html (served at /garment/<id> by Hosting's cleanUrls) and added to dist/sitemap.xml. A garment
 *  added after the deploy gets the app shell until the next one. Not in emulator mode (local data). */
function prerenderPages(): Plugin {
  let config: ResolvedConfig;
  return {
    name: "prerender-pages",
    apply: "build",
    configResolved: (c) => void (config = c),
    async closeBundle() {
      const outDir = resolve(config.root, config.build.outDir);
      const shell = readFileSync(resolve(outDir, "app.html"), "utf8");
      if (!shell.includes("<title>Wardrobe Diary</title>") || !shell.includes('<div id="root"></div>')) {
        throw new Error("prerender-pages: app.html no longer has the expected <title> and #root");
      }
      const write = (path: string, route: Route, garment?: Garment) => {
        const html = shell
          .replace("<title>Wardrobe Diary</title>", () => headTags(pageMeta(route, garment)))
          .replace('<div id="root"></div>', () => `<div id="root">${prerenderBody(route, garment)}</div>${garment ? embedGarment(garment) : ""}`);
        const file = resolve(outDir, path);
        mkdirSync(dirname(file), { recursive: true });
        writeFileSync(file, html);
      };
      for (const route of PRERENDERED) write(prerenderFile(pageMeta(route).canonical!), route);

      if (config.mode === "emulator") return;
      const garments = (await fetchPublicData()).garments.filter((g) => prerenderableGarmentId(g.id));
      if (garments.length === 0) throw new Error("prerender-pages: the public data has no garments");
      for (const g of garments) write(`garment/${g.id}.html`, { page: "garment", id: g.id }, g);
      const sitemap = resolve(outDir, "sitemap.xml");
      const entries = garments.map((g) => `  <url><loc>${SITE}/garment/${g.id}</loc></url>\n`).join("");
      writeFileSync(sitemap, readFileSync(sitemap, "utf8").replace("</urlset>", `${entries}</urlset>`));
      config.logger.info(`prerender-pages: ${PRERENDERED.length} pages, ${garments.length} garment pages`);
    },
  };
}

export default defineConfig({
  plugins: [react(), appFallback(), prerenderPages()],
  // The selection model's worker (R-50) loads transformers.js in parts, which needs module workers.
  worker: { format: "es" },
  appType: "mpa",
  build: {
    // The firebase chunk (~625 kB, ~185 kB gzipped: Auth + Firestore) is needed by every visit, so splitting it
    // further would not load less; it is cached across deploys.
    chunkSizeWarningLimit: 700,
    rollupOptions: {
      input: { index: "index.html", app: "app.html", glossary: "glossary.html", model: "model.html", data: "data.html", evals: "evals.html" },
      output: {
        // Libraries in their own files (R-18): they change rarely, so browsers keep them cached across deploys
        // of the app's own code. Pages are split separately by the lazy imports in App.tsx.
        manualChunks(id) {
          if (!id.includes("node_modules")) return undefined;
          // Storage is only for uploads (loaded on demand in firebase.ts), so it gets its own file.
          if (/node_modules\/(@firebase\/storage|firebase\/storage)\//.test(id)) return "firebase-storage";
          if (/node_modules\/(@firebase|firebase|idb|re2js)\//.test(id)) return "firebase";
          if (/node_modules\/(@observablehq|d3-|d3\/|internmap|delaunator|robust-predicates|interval-tree-1d|isoformat|binary-search-bounds)/.test(id)) return "plot";
          if (/node_modules\/(react|react-dom|scheduler)\//.test(id)) return "react";
          return "vendor";
        },
      },
    },
  },
});
