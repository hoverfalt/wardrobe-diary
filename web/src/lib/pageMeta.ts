// Titles, descriptions and canonical addresses of the app's pages, for search engines and link previews.
// The build writes one HTML file per public page (`PRERENDERED`, vite.config.ts) with these in its head and a short
// text in #root, since the app shell alone looks the same on every page until JavaScript runs; App.tsx sets the
// same tags when moving between pages. Pure (no React or Firebase imports), so vite.config.ts can use it.
import { CATEGORY_ORDER, categoryFromSlug, categorySlug } from "./categories";
import type { Route } from "./route";
import { tagsOf, TAGS } from "./tags";
import type { Garment } from "../types";

export const SITE = "https://wardrobediary.io";
const SUFFIX = " – The Wardrobe Diary Project";

export interface PageMeta {
  title: string;
  description: string;
  /** Path of the canonical address; absent for pages that shouldn't be indexed (owner-only, not found). */
  canonical?: string;
  /** Link-preview image (a garment's photo). */
  image?: string;
}

const eur = new Intl.NumberFormat("fi-FI", { style: "currency", currency: "EUR", maximumFractionDigits: 2 });

/** A garment's photo in the public bucket (the same URL as firebase.ts' photoUrl, without the SDK's config). */
export const garmentPhotoUrl = (g: Pick<Garment, "photo" | "photoVersion">) =>
  g.photo
    ? `https://firebasestorage.googleapis.com/v0/b/threddit-297417.appspot.com/o/${encodeURIComponent(`${g.photo}.png`)}?alt=media` +
      (g.photoVersion ? `&v=${encodeURIComponent(g.photoVersion)}` : "")
    : undefined;

/** Garment ids the build writes a page for (also safe as file names); others get the app shell. */
export const prerenderableGarmentId = (id: string) => /^[A-Za-z0-9_-]+$/.test(id);

/** `garment` is the garment shown on a garment page, once known (its name, facts and photo). */
export function pageMeta(route: Route, garment?: Garment): PageMeta {
  switch (route.page) {
    case "dashboard":
      return {
        title: `Wardrobe dashboard${SUFFIX}`,
        description:
          "Every garment worn since 1 January 2018, by category: active items, inventory value, cost per wear, days used, yearly cost and turnover, with charts over time.",
        canonical: "/dashboard",
      };
    case "materials":
      return {
        title: `Materials${SUFFIX}`,
        description:
          "The fibres the wardrobe is made of: fibre mass owned and worn, the fibre mix of each category, and the monthly outfit weight and synthetic share.",
        canonical: "/materials",
      };
    case "category": {
      const category = categoryFromSlug(route.slug);
      if (!category) return pageMeta({ page: "notFound" });
      return {
        title: `${category}${SUFFIX}`,
        description: `Every item in ${category.toLowerCase()} since 2018: times worn, wears per month and cost per wear of each, with charts of use and cost.`,
        canonical: `/category/${route.slug}`,
      };
    }
    case "garment": {
      const canonical = `/garment/${encodeURIComponent(route.id)}`;
      if (!garment) {
        return {
          title: `Garment${SUFFIX}`,
          description: "A garment: price, dates, materials, times worn, cost per wear and wears per month, from a daily wardrobe log since 2018.",
          canonical,
        };
      }
      const bought = [garment.purchased && `bought ${garment.purchased}`, garment.price != null && `for ${eur.format(garment.price)}`]
        .filter(Boolean)
        .join(" ");
      const facts = [garment.category, bought, garment.divested && `divested ${garment.divested}`].filter(Boolean).join(", ");
      return {
        title: `${garment.item}${SUFFIX}`,
        description: `${garment.item} (${facts}): materials, times worn, cost per wear and wears per month, from a daily wardrobe log since 2018.`,
        canonical,
        image: garmentPhotoUrl(garment),
      };
    }
    case "log":
      return { title: `Log${SUFFIX}`, description: "Daily logging (owner only)." };
    case "manage":
      return { title: `Manage${SUFFIX}`, description: "Garment management (owner only)." };
    case "notFound":
      return { title: `Page not found${SUFFIX}`, description: "There is no page at this address." };
  }
}

/** The public app pages listed in the sitemap, each built as its own HTML file (see firebase.json rewrites). */
export const PRERENDERED: Route[] = [
  { page: "dashboard" },
  { page: "materials" },
  ...CATEGORY_ORDER.map((c): Route => ({ page: "category", slug: categorySlug(c) })),
];

/** Where the build writes a prerendered page, relative to dist/: "/category/knits" → "pages/category/knits.html". */
export const prerenderFile = (path: string) => `pages${path}.html`;

const escape = (s: string) => s.replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;").replace(/"/g, "&quot;");

/** The head tags for a page (title, description, canonical and link preview). */
export function headTags(meta: PageMeta): string {
  const url = meta.canonical && `${SITE}${meta.canonical}`;
  return [
    `<title>${escape(meta.title)}</title>`,
    `<meta name="description" content="${escape(meta.description)}" />`,
    url && `<link rel="canonical" href="${url}" />`,
    `<meta property="og:title" content="${escape(meta.title)}" />`,
    `<meta property="og:description" content="${escape(meta.description)}" />`,
    url && `<meta property="og:url" content="${url}" />`,
    meta.image && `<meta property="og:image" content="${escape(meta.image)}" />`,
  ]
    .filter(Boolean)
    .join("\n    ");
}

/** The facts a garment's prerendered page lists (the app shows them, and its wear statistics, once loaded). */
function garmentFacts(g: Garment): string {
  const rows: [string, string | null][] = [
    ["Category", `<a href="/category/${categorySlug(g.category)}">${escape(g.category)}</a>`],
    ["Details", g.details ? escape(g.details) : null],
    ["Price", g.price != null ? escape(eur.format(g.price)) : null],
    ["Purchased", g.purchased],
    ["Divested", g.divested ?? "Still in use"],
    ["Materials", g.materials ? escape(g.materials) : null],
    ["Weight", g.weightG != null ? `${g.weightG} g` : null],
    ["Tags", tagsOf(g).map((t) => TAGS[t].label).join(", ") || null],
  ];
  return `<dl>${rows
    .filter(([, v]) => v)
    .map(([k, v]) => `<dt>${k}</dt><dd>${v}</dd>`)
    .join("")}</dl>`;
}

const EMBEDDED_ID = "garment-data";

/** A garment's details embedded in its prerendered page, so the app shows them (and keeps the page's title) at once
 *  instead of "Loading…" until the whole wardrobe has been read: to a crawler whose snapshot comes before that,
 *  every garment page looked the same (R-55). */
export const embedGarment = (g: Garment) =>
  `<script type="application/json" id="${EMBEDDED_ID}">${JSON.stringify(g).replace(/</g, "\\u003c")}</script>`;

/** The garment embedded in this page's HTML, if any. */
export function embeddedGarment(doc: Pick<Document, "getElementById">): Garment | undefined {
  const text = doc.getElementById(EMBEDDED_ID)?.textContent;
  return text ? (JSON.parse(text) as Garment) : undefined;
}

/** The text a prerendered page shows until the app has loaded (and what crawlers see without JavaScript):
 *  its heading and description (a garment's facts), and links to the other public pages. */
export function prerenderBody(route: Route, garment?: Garment): string {
  const meta = pageMeta(route, garment);
  const heading = meta.title.replace(SUFFIX, "");
  const links = [
    ["/", "The Wardrobe Diary Project"],
    ["/dashboard", "Wardrobe dashboard"],
    ["/materials", "Materials"],
    ...CATEGORY_ORDER.map((c) => [`/category/${categorySlug(c)}`, c]),
    ["/glossary", "Glossary"],
    ["/model", "Semantic model"],
    ["/data", "Data catalog"],
  ];
  // Minimal inline style: the app's stylesheet loads with its JavaScript, and this shows only until then.
  const style =
    "<style>.prerender{font-family:system-ui,sans-serif;max-width:46em;margin:24px auto;padding:0 16px;line-height:1.5}" +
    ".prerender ul{list-style:none;padding:0;display:flex;flex-wrap:wrap;gap:4px 14px;font-size:14px}" +
    ".prerender dl{display:grid;grid-template-columns:auto 1fr;gap:2px 12px}.prerender dd{margin:0}</style>";
  return [
    style,
    `<div class="prerender">`,
    `<h1>${escape(heading)}</h1>`,
    garment ? garmentFacts(garment) : `<p>${escape(meta.description)}</p>`,
    `<p>Loading the data…</p>`,
    `<nav><ul>${links.map(([href, text]) => `<li><a href="${href}">${escape(text)}</a></li>`).join("")}</ul></nav>`,
    `</div>`,
  ].join("");
}
