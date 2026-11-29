import { describe, expect, it } from "vitest";
import {
  applyBulk,
  changedFields,
  checkPhoto,
  duplicateFields,
  duplicateName,
  nextPhotoId,
  parseGarmentForm,
  planDuplicates,
  toForm,
  type GarmentFields,
} from "./garmentForm";

const vest: GarmentFields = {
  category: "Jackets and hoodies",
  item: "North Bend black vest",
  details: "",
  photo: "Jackets_and_hoodies-006",
  price: 50,
  purchased: "2017-07-01",
  divested: null,
  timesUsedInit: 2,
  materials: "Shell: 100% polyamide",
  weightG: 305,
};

describe("garment form", () => {
  it("round-trips a garment unchanged", () => {
    const r = parseGarmentForm(toForm(vest), vest);
    expect(r).toEqual({ ok: true, fields: vest });
  });

  it("normalises Finnish decimals, whitespace and empty values", () => {
    const r = parseGarmentForm(
      { ...toForm(vest), item: "  Vest ", price: "49,905", weightG: "", timesUsedInit: "", divested: "2026-10-09" },
      vest,
    );
    expect(r.ok && r.fields).toMatchObject({ item: "Vest", price: 49.91, weightG: null, timesUsedInit: 0, divested: "2026-10-09" });
  });

  it("reports invalid values", () => {
    const r = parseGarmentForm(
      { ...toForm(vest), item: " ", category: "Hats", price: "abc", divested: "2017-01-01", timesUsedInit: "1,5", weightG: "-3" },
      vest,
    );
    expect(r.ok).toBe(false);
    if (!r.ok) expect(Object.keys(r.errors).sort()).toEqual(["category", "divested", "item", "price", "timesUsedInit", "weightG"]);
  });

  it("keeps the photo version through edits", () => {
    const withVersion = { ...vest, photoVersion: "2026-10-10T05:00:00Z" };
    const r = parseGarmentForm({ ...toForm(withVersion), item: "Renamed" }, withVersion);
    expect(r.ok && r.fields.photoVersion).toBe("2026-10-10T05:00:00Z");
    expect(changedFields(vest, withVersion)).toEqual([]); // shown as "Photo replaced", not as a field
  });

  it("lists changed fields", () => {
    expect(changedFields(vest, { ...vest, price: 55, divested: "2026-10-09" })).toEqual(["price", "divested"]);
  });
});

describe("new garment photos", () => {
  it("picks the next free Photo id in the category", () => {
    const ids = ["Jackets_and_hoodies-006", "Jackets_and_hoodies-034", "Socks-146", "T-shirts_and_tanks-017"];
    expect(nextPhotoId("Jackets and hoodies", ids)).toBe("Jackets_and_hoodies-035");
    expect(nextPhotoId("T-shirts and tanks", ids)).toBe("T-shirts_and_tanks-018");
    expect(nextPhotoId("Knits", ids)).toBe("Knits-001");
  });

  it("matches the Photo id pattern the Storage rules accept", () => {
    expect(`${nextPhotoId("T-shirts and tanks", [])}.png`).toMatch(/^[A-Za-z_-]+-[0-9]{3}[.]png$/);
  });

  it("checks the type and size of the file to upload", () => {
    expect(checkPhoto({ type: "image/png", size: 70_000 })).toEqual([]);
    expect(checkPhoto({ type: "image/jpeg", size: 6 * 1024 * 1024 })).toHaveLength(2);
  });
});

describe("details can't be completed", () => {
  it("is kept for divested garments and cleared for active ones", () => {
    const divested = { ...vest, divested: "2020-01-01", detailsUnavailable: true };
    expect(parseGarmentForm(toForm(divested), divested)).toEqual({ ok: true, fields: divested });
    const r = parseGarmentForm({ ...toForm(divested), divested: "" }, divested);
    expect(r.ok && r.fields.detailsUnavailable).toBeUndefined();
  });

  it("can be set in bulk, only on divested garments", () => {
    expect(applyBulk({ ...vest, divested: "2020-01-01" }, { type: "unavailable", value: true })).toMatchObject({ detailsUnavailable: true });
    expect(applyBulk(vest, { type: "unavailable", value: true })).toBe("still active");
    expect(applyBulk({ ...vest, divested: "2020-01-01", detailsUnavailable: true }, { type: "unavailable", value: false })).not.toHaveProperty("detailsUnavailable");
    expect(applyBulk({ ...vest, divested: "2020-01-01", detailsUnavailable: true }, { type: "activate" })).not.toHaveProperty("detailsUnavailable");
  });
});

describe("tags", () => {
  it("round-trips tags and reports them as changed fields", () => {
    const sh = { ...vest, tags: ["second-hand"] };
    expect(parseGarmentForm(toForm(sh), sh)).toEqual({ ok: true, fields: sh });
    expect(changedFields(vest, sh)).toEqual(["tags"]);
    const r = parseGarmentForm({ ...toForm(sh), tags: [] }, sh);
    expect(r.ok && r.fields.tags).toBeUndefined();
  });

  it("turns (SH) typed in a name into the tag", () => {
    const r = parseGarmentForm({ ...toForm(vest), item: "Old jacket (SH)" }, vest);
    expect(r.ok && [r.fields.item, r.fields.tags]).toEqual(["Old jacket", ["second-hand"]]);
  });

  it("adds and removes a tag in bulk", () => {
    expect(applyBulk(vest, { type: "tag", tag: "second-hand", value: true })).toMatchObject({ tags: ["second-hand"] });
    expect(applyBulk({ ...vest, tags: ["second-hand"] }, { type: "tag", tag: "second-hand", value: false })).not.toHaveProperty("tags");
  });
});

describe("bulk changes", () => {
  it("divests, reactivates and recategorises", () => {
    expect(applyBulk(vest, { type: "divest", date: "2026-10-09" })).toMatchObject({ divested: "2026-10-09" });
    expect(applyBulk({ ...vest, divested: "2020-01-01" }, { type: "activate" })).toMatchObject({ divested: null });
    expect(applyBulk(vest, { type: "category", category: "Knits" })).toMatchObject({ category: "Knits" });
  });

  it("explains what can't be applied", () => {
    expect(applyBulk(vest, { type: "divest", date: "2017-01-01" })).toContain("after the divest date");
    expect(typeof applyBulk(vest, { type: "category", category: "Hats" })).toBe("string");
  });
});

describe("duplicates", () => {
  it("names a duplicate with the next number, keeping its zero-padding", () => {
    expect(duplicateName("Sloggi 01", [])).toBe("Sloggi 02");
    expect(duplicateName("Sloggi 09", [])).toBe("Sloggi 10");
    expect(duplicateName("Win Win black 3", [])).toBe("Win Win black 4");
    expect(duplicateName("Polo 099", [])).toBe("Polo 100");
  });

  it("appends 02 to a name without a number", () => {
    expect(duplicateName("North Bend black vest", [])).toBe("North Bend black vest 02");
  });

  it("counts on past names already in use", () => {
    expect(duplicateName("Sloggi 01", ["Sloggi 01", "sloggi 02", "Sloggi 03"])).toBe("Sloggi 04");
    expect(duplicateName("Vest", ["Vest", "Vest 02"])).toBe("Vest 03");
  });

  it("copies the fields, active and with no wears before tracking, sharing the photo", () => {
    const divested = { ...vest, divested: "2020-01-01", detailsUnavailable: true, photoVersion: "v2", tags: ["second-hand"] };
    expect(duplicateFields(divested, "North Bend black vest 02")).toEqual({
      ...vest,
      item: "North Bend black vest 02",
      divested: null,
      timesUsedInit: 0,
      photoVersion: "v2",
      tags: ["second-hand"],
    });
  });

  it("plans several duplicates with distinct ids and names", () => {
    const original = { id: "Jackets_and_hoodies-006", ...vest, item: "Vest 01" };
    const existing = [
      { id: "Jackets_and_hoodies-006", category: vest.category, item: "Vest 01" },
      { id: "Jackets_and_hoodies-034", category: vest.category, item: "Other jacket" },
      { id: "Knits-002", category: "Knits", item: "Vest 02" },
    ];
    const plan = planDuplicates([original, original], existing);
    expect(plan.map((p) => [p.id, p.fields.item, p.fields.photo, p.from])).toEqual([
      ["Jackets_and_hoodies-035", "Vest 02", "Jackets_and_hoodies-006", "Jackets_and_hoodies-006"],
      ["Jackets_and_hoodies-036", "Vest 03", "Jackets_and_hoodies-006", "Jackets_and_hoodies-006"],
    ]);
    // The stored fields never carry an id: a copied id would give the public data two garments with one id.
    expect(plan.every((p) => !("id" in p.fields))).toBe(true);
  });
});
