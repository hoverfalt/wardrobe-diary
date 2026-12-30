import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";
import { embeddedGarment, embedGarment, garmentPhotoUrl, headTags, pageMeta, prerenderableGarmentId, prerenderBody, prerenderFile, PRERENDERED } from "./pageMeta";
import type { Garment } from "../types";

const root = new URL("../../../", import.meta.url);
const sitemap = [...readFileSync(new URL("web/public/sitemap.xml", root), "utf8").matchAll(/<loc>https:\/\/wardrobediary\.io([^<]*)<\/loc>/g)].map((m) => m[1]);
const firebase = JSON.parse(readFileSync(new URL("firebase.json", root), "utf8"));
const rewrites = new Map<string, string>(firebase.hosting.rewrites.map((r: { source: string; destination?: string }) => [r.source, r.destination]));
const STATIC = ["/", "/glossary", "/model", "/data", "/evals"]; // landing page and generated semantic pages

describe("page metadata and prerendered pages", () => {
  const paths = PRERENDERED.map((r) => pageMeta(r).canonical!);

  it("prerenders exactly the sitemap's app pages", () => {
    expect(paths.sort()).toEqual(sitemap.filter((p) => !STATIC.includes(p)).sort());
  });

  it("has a Hosting rewrite to each prerendered file, before the catch-all", () => {
    const sources = [...rewrites.keys()];
    for (const p of paths) {
      expect(rewrites.get(p)).toBe(`/${prerenderFile(p)}`);
      expect(sources.indexOf(p)).toBeLessThan(sources.indexOf("**"));
    }
  });

  it("gives every page its own title and description", () => {
    const metas = PRERENDERED.map((r) => pageMeta(r));
    expect(new Set(metas.map((m) => m.title)).size).toBe(metas.length);
    expect(new Set(metas.map((m) => m.description)).size).toBe(metas.length);
    expect(pageMeta({ page: "category", slug: "knits" })).toMatchObject({ title: "Knits – The Wardrobe Diary Project", canonical: "/category/knits" });
  });

  it("leaves unknown, owner-only and missing pages without a canonical address", () => {
    expect(pageMeta({ page: "category", slug: "hats" }).canonical).toBeUndefined();
    expect(pageMeta({ page: "log" }).canonical).toBeUndefined();
    expect(pageMeta({ page: "notFound" }).canonical).toBeUndefined();
  });

  describe("garment pages (R-54)", () => {
    const g: Garment = {
      id: "Shoes-026", category: "Shoes", item: "Delta boots <black>", details: "43", photo: "Shoes-026", photoVersion: "2",
      tags: ["second-hand"], price: 10.5, purchased: "2019-05-01", divested: null, timesUsedInit: 0, materials: "Leather", weightG: 1450,
    };
    const route = { page: "garment" as const, id: g.id };

    it("has its own title, description, canonical address and photo", () => {
      const meta = pageMeta(route, g);
      expect(meta.title).toBe("Delta boots <black> – The Wardrobe Diary Project");
      expect(meta.description).toContain("(Shoes, bought 2019-05-01 for 10,50 €)");
      expect(meta.canonical).toBe("/garment/Shoes-026");
      expect(meta.image).toBe(garmentPhotoUrl(g));
      expect(garmentPhotoUrl(g)).toBe("https://firebasestorage.googleapis.com/v0/b/threddit-297417.appspot.com/o/Shoes-026.png?alt=media&v=2");
      expect(headTags(meta)).toContain('<meta property="og:image" content="https://firebasestorage.googleapis.com/v0/b/threddit-297417.appspot.com/o/Shoes-026.png?alt=media&amp;v=2" />');
      expect(pageMeta(route, { ...g, divested: "2024-01-02", price: null }).description).toContain("(Shoes, bought 2019-05-01, divested 2024-01-02)");
    });

    it("keeps its canonical address before the data has loaded", () => {
      expect(pageMeta(route)).toMatchObject({ title: "Garment – The Wardrobe Diary Project", canonical: "/garment/Shoes-026" });
    });

    it("lists the garment's facts, escaped, with a link to its category", () => {
      const body = prerenderBody(route, g);
      expect(body).toContain("<h1>Delta boots &lt;black&gt;</h1>");
      expect(body).toContain('<dt>Category</dt><dd><a href="/category/shoes">Shoes</a></dd>');
      expect(body).toContain("<dt>Divested</dt><dd>Still in use</dd>");
      expect(body).toContain("<dt>Tags</dt><dd>Second hand</dd>");
      expect(body).toContain("<dt>Weight</dt><dd>1450 g</dd>");
    });

    it("embeds the garment so the app can show it before the data has loaded (R-55)", () => {
      const tricky = { ...g, details: "</script><b>" };
      const html = embedGarment(tricky);
      expect(html.match(/<\/script>/g)).toHaveLength(1);
      const textContent = html.replace(/^<script[^>]*>/, "").replace(/<\/script>$/, "");
      expect(embeddedGarment({ getElementById: () => ({ textContent }) as HTMLElement })).toEqual(tricky);
      expect(embeddedGarment({ getElementById: () => null })).toBeUndefined();
    });

    it("prerenders only ids that are safe file names", () => {
      expect(prerenderableGarmentId("Jackets_and_hoodies-006")).toBe(true);
      expect(prerenderableGarmentId("../x")).toBe(false);
      expect(prerenderableGarmentId("a b")).toBe(false);
    });
  });

  it("serves garment pages through cleanUrls", () => {
    expect(firebase.hosting.cleanUrls).toBe(true);
  });

  it("escapes text in the HTML", () => {
    expect(headTags({ title: 'A & "B" <c>', description: "d" })).toContain("<title>A &amp; &quot;B&quot; &lt;c&gt;</title>");
    expect(prerenderBody({ page: "dashboard" })).toContain('<a href="/category/t-shirts-and-tanks">T-shirts and tanks</a>');
  });
});
