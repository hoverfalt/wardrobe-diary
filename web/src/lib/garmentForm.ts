// Garment edit form (R-27): form values are strings as typed; parseGarmentForm validates and normalises
// them into the stored fields (Sheet columns A–K). Photo is not editable in phase (a).
import type { Garment } from "../types";
import { CATEGORY_ORDER } from "./categories";
import { tagsFromName, TAG_IDS, type Tag } from "./tags";

export type GarmentFields = Omit<Garment, "id">;

export interface GarmentForm {
  category: string;
  item: string;
  details: string;
  price: string;
  purchased: string;
  divested: string;
  timesUsedInit: string;
  materials: string;
  weightG: string;
  /** Only offered for divested garments. */
  detailsUnavailable: boolean;
  tags: string[];
}

export type FormErrors = Partial<Record<keyof GarmentForm, string>>;

const num = (v: number | null) => (v == null ? "" : String(v).replace(".", ","));

export function toForm(g: GarmentFields): GarmentForm {
  return {
    category: g.category,
    item: g.item,
    details: g.details,
    price: num(g.price),
    purchased: g.purchased ?? "",
    divested: g.divested ?? "",
    timesUsedInit: String(g.timesUsedInit),
    materials: g.materials,
    weightG: num(g.weightG),
    detailsUnavailable: !!g.detailsUnavailable,
    tags: g.tags ?? [],
  };
}

const ISO = /^\d{4}-\d{2}-\d{2}$/;
const isIsoDate = (v: string) => ISO.test(v) && !Number.isNaN(Date.parse(v));

/** "49,90" or "49.90" → 49.9; "" → null; anything else → NaN. */
function parseNumber(v: string): number | null {
  const t = v.trim().replace(/\s/g, "").replace(",", ".");
  if (t === "") return null;
  return /^\d+(\.\d+)?$/.test(t) ? Number(t) : NaN;
}

export function parseGarmentForm(
  form: GarmentForm,
  base: { photo: string; photoVersion?: string | null },
): { ok: true; fields: GarmentFields } | { ok: false; errors: FormErrors } {
  const errors: FormErrors = {};
  // "(SH)" or "(Hanko)" typed in a name becomes the tag.
  const fromName = tagsFromName(form.item.trim());
  const item = fromName.item;
  const formTags = [...form.tags, ...fromName.tags.filter((t) => !form.tags.includes(t))];
  if (!item) errors.item = "Name is required.";
  if (!CATEGORY_ORDER.includes(form.category)) errors.category = "Choose a category.";

  const price = parseNumber(form.price);
  if (Number.isNaN(price)) errors.price = "Enter a price in euros, e.g. 49,90.";

  const purchased = form.purchased.trim() || null;
  const divested = form.divested.trim() || null;
  if (purchased && !isIsoDate(purchased)) errors.purchased = "Enter a valid date.";
  if (divested && !isIsoDate(divested)) errors.divested = "Enter a valid date.";
  if (purchased && divested && !errors.purchased && !errors.divested && divested < purchased)
    errors.divested = "Divested can't be before purchased.";

  const init = parseNumber(form.timesUsedInit);
  if (init != null && (Number.isNaN(init) || !Number.isInteger(init)))
    errors.timesUsedInit = "Enter a whole number (0 if none).";

  const weight = parseNumber(form.weightG);
  if (Number.isNaN(weight)) errors.weightG = "Enter a weight in grams, or leave empty.";

  if (Object.keys(errors).length > 0) return { ok: false, errors };
  return {
    ok: true,
    fields: {
      category: form.category,
      item,
      details: form.details.trim(),
      photo: base.photo,
      ...(base.photoVersion ? { photoVersion: base.photoVersion } : {}),
      price: price == null ? null : Math.round(price * 100) / 100,
      purchased,
      divested,
      timesUsedInit: init ?? 0,
      materials: form.materials.trim(),
      weightG: weight,
      // Meaningful only for divested garments; cleared when the garment is active again.
      ...(form.detailsUnavailable && divested ? { detailsUnavailable: true } : {}),
      ...(formTags.length ? { tags: TAG_IDS.filter((t) => formTags.includes(t)) } : {}),
    },
  };
}

/** Field names that differ between two versions (for the history list; the photo version is shown
 *  as the "Photo replaced" note instead). */
export function changedFields(before: GarmentFields, after: GarmentFields): (keyof GarmentFields)[] {
  const keys = new Set([...Object.keys(before), ...Object.keys(after)] as (keyof GarmentFields)[]);
  const same = (a: unknown, b: unknown) => JSON.stringify(a ?? null) === JSON.stringify(b ?? null);
  return [...keys].filter((k) => k !== "photoVersion" && !same(before[k], after[k]));
}

/** Photo id prefix of a category, as in the Sheet: "T-shirts and tanks" → "T-shirts_and_tanks". */
export function photoPrefix(category: string): string {
  return category.replaceAll(" ", "_");
}

/** The next free Photo id in a category: one above the highest number in use, three digits
 *  ("Jackets_and_hoodies-035"). Garment ids are their Photo ids. */
export function nextPhotoId(category: string, existingIds: string[]): string {
  const prefix = `${photoPrefix(category)}-`;
  const used = existingIds
    .filter((id) => id.startsWith(prefix))
    .map((id) => Number(id.slice(prefix.length)))
    .filter((n) => Number.isInteger(n));
  return `${prefix}${String(Math.max(0, ...used) + 1).padStart(3, "0")}`;
}

/** A duplicate's name: the number at the end of the name plus one, zero-padded as before ("Sloggi 01" →
 *  "Sloggi 02"), or " 02" appended when there is none; counting on while the name is taken (`taken`, compared
 *  ignoring case: the names in the same category). */
export function duplicateName(item: string, taken: Iterable<string>): string {
  const used = new Set([...taken].map((n) => n.trim().toLowerCase()));
  const m = item.trim().match(/^(.*?)(\d+)$/);
  const [base, width, start] = m ? [m[1], m[2].length, Number(m[2]) + 1] : [`${item.trim()} `, 2, 2];
  for (let n = start; ; n++) {
    const name = `${base}${String(n).padStart(width, "0")}`;
    if (!used.has(name.toLowerCase())) return name;
  }
}

/** A duplicate's fields: the garment's own, with the new name, active (no divest date) and no wears before
 *  tracking. It shares the original's photo file (`photo`, `photoVersion`) until its own photo is uploaded. */
export function duplicateFields(g: GarmentFields, item: string): GarmentFields {
  const { detailsUnavailable: _, ...rest } = g;
  return { ...rest, item, divested: null, timesUsedInit: 0 };
}

/** Duplicates of several garments: each gets the next free Photo id in its category and the next free name,
 *  counting the duplicates planned before it, so two copies of one garment become 02 and 03. */
export function planDuplicates(
  originals: (GarmentFields & { id: string })[],
  existing: { id: string; category: string; item: string }[],
): { id: string; fields: GarmentFields; from: string }[] {
  const all = [...existing];
  return originals.map((g) => {
    const id = nextPhotoId(g.category, all.map((x) => x.id));
    const item = duplicateName(g.item, all.filter((x) => x.category === g.category).map((x) => x.item));
    const { id: from, ...original } = g; // the stored fields never include the id
    const fields = duplicateFields(original, item);
    all.push({ id, category: g.category, item });
    return { id, fields, from };
  });
}

export const PHOTO_MAX_BYTES = 5 * 1024 * 1024; // also enforced by storage.rules

/** Problems that block uploading a photo file (the framed PNG, see lib/photoFrame.ts). */
export function checkPhoto(file: { type: string; size: number }): string[] {
  const errors: string[] = [];
  if (file.type !== "image/png") errors.push("The photo must be a PNG file.");
  if (file.size >= PHOTO_MAX_BYTES) errors.push("The photo must be smaller than 5 MB.");
  return errors;
}

export type BulkAction =
  | { type: "divest"; date: string }
  | { type: "activate" }
  | { type: "category"; category: string }
  | { type: "unavailable"; value: boolean }
  | { type: "tag"; tag: Tag; value: boolean };

/** One bulk change applied to one garment: the new fields, or why it can't be applied to this one. */
export function applyBulk(g: GarmentFields, action: BulkAction): GarmentFields | string {
  switch (action.type) {
    case "divest":
      if (!isIsoDate(action.date)) return "Enter a valid date.";
      if (g.purchased && action.date < g.purchased) return `purchased ${g.purchased}, after the divest date`;
      return { ...g, divested: action.date };
    case "activate": {
      const { detailsUnavailable: _, ...rest } = g;
      return { ...rest, divested: null };
    }
    case "tag": {
      const rest = (g.tags ?? []).filter((t) => t !== action.tag);
      const tags = action.value ? TAG_IDS.filter((t) => t === action.tag || rest.includes(t)) : rest;
      const { tags: _, ...without } = g;
      return tags.length ? { ...without, tags } : without;
    }
    case "unavailable": {
      if (!g.divested) return "still active";
      const { detailsUnavailable: _, ...rest } = g;
      return action.value ? { ...rest, detailsUnavailable: true } : rest;
    }
    case "category":
      if (!CATEGORY_ORDER.includes(action.category)) return "Choose a category.";
      return { ...g, category: action.category };
  }
}
