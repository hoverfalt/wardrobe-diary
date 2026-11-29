import {
  arrayRemove,
  arrayUnion,
  collection,
  deleteField,
  doc,
  FieldPath,
  onSnapshot,
  orderBy,
  query,
  runTransaction,
  serverTimestamp,
  setDoc,
  Timestamp,
  updateDoc,
  writeBatch,
} from "firebase/firestore";
import { useEffect, useState } from "react";
import { db, EMULATORS } from "../firebase";
import { fetchPublicData } from "../lib/firestoreRest";
import type { ComparisonItem } from "../lib/comparison";
import type { GarmentFields } from "../lib/garmentForm";
import { decodePublicData, withGarments, withoutGarment, type PublicData, type Wardrobe } from "../lib/publicData";
import type { IsoDate } from "../types";

/** Logs a day's worn garments (the app is the source of truth for wears since 2026-10-09). One batch
 *  writes days/{date} and the same day in the public data (as garment indexes), so public pages update
 *  at once. Batches work offline: the SDK queues them and syncs when back online. */
export function setDayWorn(uid: string, date: IsoDate, ids: string[], indexes: number[]): Promise<void> {
  const batch = writeBatch(db);
  const dayRef = doc(db, "users", uid, "days", date);
  if (ids.length > 0) batch.set(dayRef, { worn: ids });
  else batch.delete(dayRef);
  batch.update(doc(db, "users", uid, "public", "data"), new FieldPath("days", date), indexes.length > 0 ? indexes : deleteField());
  return batch.commit();
}

/** Whether local changes to the public data are still waiting to reach the server (e.g. offline). */
export function usePendingWrites(uid: string): boolean {
  const [pending, setPending] = useState(false);
  useEffect(
    () =>
      onSnapshot(doc(db, "users", uid, "public", "data"), { includeMetadataChanges: true }, (snap) =>
        setPending(snap.metadata.hasPendingWrites),
      ),
    [uid],
  );
  return pending;
}

/** The owner's public wardrobe; null while loading. Readable without signing in. The live listener keeps it up to
 *  date; one plain REST read alongside it gets the data where the listener's streaming connection doesn't work
 *  (Google's renderer never got past "Loading…", so the pages weren't indexed). An empty offline cache on a first
 *  visit reports no document: that is not taken as the answer. */
export function usePublicWardrobe(ownerUid: string): Wardrobe | null {
  const [wardrobe, setWardrobe] = useState<Wardrobe | null>(null);
  useEffect(() => {
    // Set once the listener has the server's version or the owner's unsent changes: newer than the REST read.
    let settled = false;
    let cancelled = false;
    if (!EMULATORS)
      fetchPublicData(ownerUid)
        .then((data) => !cancelled && !settled && setWardrobe(decodePublicData(data)))
        .catch(() => {}); // the listener still answers (or the cache, offline)
    const stop = onSnapshot(doc(db, "users", ownerUid, "public", "data"), (snap) => {
      if (snap.metadata.fromCache && !snap.exists()) return;
      if (!snap.metadata.fromCache || snap.metadata.hasPendingWrites) settled = true;
      setWardrobe(snap.exists() ? decodePublicData(snap.data() as PublicData) : { garments: [], days: [], comparison: [] });
    });
    return () => {
      cancelled = true;
      stop();
    };
  }, [ownerUid]);
  return wardrobe;
}

/** Saves garments' details (decision D-4: Firestore is the source of truth) in one transaction: each
 *  previous version goes to garments/{id}/history, each garment is replaced, and their entries in the
 *  public data document are updated so public pages show the change immediately. Used for single edits
 *  and bulk edits (≤ 240 garments per call: two writes each, Firestore allows 500 per transaction). */
export async function saveGarments(uid: string, updates: { id: string; fields: GarmentFields; note?: string }[]): Promise<void> {
  return updateGarments(uid, updates.map((u) => ({ id: u.id, update: () => u.fields, note: u.note })));
}

/** Bulk edits: each garment's new fields are computed from its stored version inside the transaction,
 *  so a change never overwrites a garment from a stale copy. */
export async function updateGarments(
  uid: string,
  updates: { id: string; update: (current: GarmentFields) => GarmentFields; note?: string }[],
): Promise<void> {
  if (updates.length > 240) throw new Error("Too many garments in one save (max 240)");
  const publicRef = doc(db, "users", uid, "public", "data");
  await runTransaction(db, async (tx) => {
    const pub = await tx.get(publicRef);
    const refs = updates.map((u) => doc(db, "users", uid, "garments", u.id));
    const current = await Promise.all(refs.map((r) => tx.get(r)));
    current.forEach((c, i) => {
      if (!c.exists()) throw new Error(`Garment ${updates[i].id} not found`);
    });
    const next = updates.map((u, i) => u.update(current[i].data() as GarmentFields));
    updates.forEach((u, i) => {
      const history = doc(collection(db, "users", uid, "garments", u.id, "history"));
      tx.set(history, { savedAt: serverTimestamp(), before: current[i].data(), after: next[i], ...(u.note ? { note: u.note } : {}) });
      tx.set(refs[i], next[i]);
    });
    if (pub.exists()) {
      const updated = withGarments(pub.data() as PublicData, updates.map((u, i) => ({ ...next[i], id: u.id })));
      tx.update(publicRef, { garments: updated.garments });
    }
  });
}

export function saveGarment(uid: string, id: string, fields: GarmentFields, note?: string): Promise<void> {
  return saveGarments(uid, [{ id, fields, note }]);
}

/** Deletes a garment that has never been worn (R-27 phase c), in one transaction: refuses if any day in
 *  the public data lists it or it has pre-tracking wears; keeps a record in deletedGarments/{id} (so the
 *  Sheet sync won't re-create it from an old row, and as an audit trail); removes it from the public data,
 *  shifting the day indexes. The photo file stays in Storage (deletes are not allowed there). */
export async function deleteGarment(uid: string, id: string): Promise<void> {
  const garmentRef = doc(db, "users", uid, "garments", id);
  const publicRef = doc(db, "users", uid, "public", "data");
  const deletedRef = doc(db, "users", uid, "deletedGarments", id);
  await runTransaction(db, async (tx) => {
    const [current, pub] = [await tx.get(garmentRef), await tx.get(publicRef)];
    if (!current.exists()) throw new Error(`Garment ${id} not found`);
    const fields = current.data() as GarmentFields;
    if (fields.timesUsedInit > 0) throw new Error("This garment has wears from before tracking began; divest it instead.");
    if (pub.exists()) {
      const data = pub.data() as PublicData;
      const i = data.garments.findIndex((g) => g.id === id);
      if (i >= 0 && Object.values(data.days).some((worn) => worn.includes(i)))
        throw new Error("This garment has logged wears; divest it instead.");
      tx.set(publicRef, withoutGarment(data, id));
    }
    tx.set(deletedRef, { deletedAt: serverTimestamp(), garment: fields });
    tx.delete(garmentRef);
  });
}

export interface HistoryEntry {
  id: string;
  savedAt: Date | null;
  /** null when the garment was created in the app. */
  before: GarmentFields | null;
  /** e.g. "Photo replaced" */
  note?: string;
  after: GarmentFields;
}

/** A garment's saved versions, newest first. */
export function useGarmentHistory(uid: string, id: string): HistoryEntry[] | null {
  const [entries, setEntries] = useState<HistoryEntry[] | null>(null);
  useEffect(
    () =>
      onSnapshot(
        query(collection(db, "users", uid, "garments", id, "history"), orderBy("savedAt", "desc")),
        (snap) =>
          setEntries(
            snap.docs.map((d) => {
              const v = d.data();
              return { id: d.id, savedAt: (v.savedAt as Timestamp | null)?.toDate() ?? null, before: v.before, after: v.after, note: v.note };
            }),
          ),
      ),
    [uid, id],
  );
  return entries;
}

/** One garment as stored (the authoritative copy, not the public one). */
export function useGarment(uid: string, id: string): GarmentFields | null | undefined {
  const [garment, setGarment] = useState<GarmentFields | null | undefined>(undefined);
  useEffect(
    () => onSnapshot(doc(db, "users", uid, "garments", id), (snap) => setGarment(snap.exists() ? (snap.data() as GarmentFields) : null)),
    [uid, id],
  );
  return garment;
}

/** Creates a garment (R-27 phase b) in one transaction: the garment doc (refused if the id is taken),
 *  a history entry with no previous version, and its entry appended to the public data document. */
export function createGarment(uid: string, id: string, fields: GarmentFields): Promise<void> {
  return createGarments(uid, [{ id, fields }]);
}

/** Creates garments in one transaction (adding, duplicating), each with a history entry; refuses if any id is
 *  already in use. */
export async function createGarments(
  uid: string,
  garments: { id: string; fields: GarmentFields; note?: string }[],
): Promise<void> {
  if (garments.length > 240) throw new Error("Too many garments in one save (max 240)");
  const publicRef = doc(db, "users", uid, "public", "data");
  await runTransaction(db, async (tx) => {
    const refs = garments.map((g) => doc(db, "users", uid, "garments", g.id));
    const pub = await tx.get(publicRef);
    const existing = await Promise.all(refs.map((r) => tx.get(r)));
    existing.forEach((e, i) => {
      if (e.exists()) throw new Error(`Photo id ${garments[i].id} is already in use`);
    });
    garments.forEach((g, i) => {
      const historyRef = doc(collection(db, "users", uid, "garments", g.id, "history"));
      tx.set(refs[i], g.fields);
      tx.set(historyRef, { savedAt: serverTimestamp(), before: null, after: g.fields, ...(g.note ? { note: g.note } : {}) });
    });
    if (pub.exists()) {
      const data = pub.data() as PublicData;
      tx.update(publicRef, { garments: [...data.garments, ...garments.map((g) => ({ ...g.fields, id: g.id }))] });
    }
  });
}

/** The comparison items as stored (users/{uid}/settings/comparison, R-26); [] when none, undefined while loading. */
export function useComparison(uid: string): ComparisonItem[] | undefined {
  const [items, setItems] = useState<ComparisonItem[] | undefined>(undefined);
  useEffect(
    () =>
      onSnapshot(doc(db, "users", uid, "settings", "comparison"), (snap) =>
        setItems(snap.exists() ? ((snap.data().items ?? []) as ComparisonItem[]) : []),
      ),
    [uid],
  );
  return items;
}

/** Changes the comparison items in one transaction: the new list is computed from the stored one and
 *  written both to settings/comparison (backed up with the settings) and to the public data. */
export async function updateComparison(uid: string, update: (items: ComparisonItem[]) => ComparisonItem[]): Promise<void> {
  const ref = doc(db, "users", uid, "settings", "comparison");
  const publicRef = doc(db, "users", uid, "public", "data");
  await runTransaction(db, async (tx) => {
    const [current, pub] = [await tx.get(ref), await tx.get(publicRef)];
    const items = update(current.exists() ? ((current.data().items ?? []) as ComparisonItem[]) : []);
    tx.set(ref, { items });
    if (pub.exists()) tx.update(publicRef, { comparison: items });
  });
}

/** The rotation series the owner has marked (users/{uid}/settings/app.rotationSeries, keys from lib/rotation.ts);
 *  [] when none or while loading. */
export function useRotationSeries(uid: string): string[] {
  const [keys, setKeys] = useState<string[]>([]);
  useEffect(
    () =>
      onSnapshot(doc(db, "users", uid, "settings", "app"), (snap) =>
        setKeys(snap.exists() ? ((snap.data().rotationSeries ?? []) as string[]) : []),
      ),
    [uid],
  );
  return keys;
}

/** Marks or unmarks a rotation series (queued offline, like logging). */
export function setRotationSeries(uid: string, key: string, on: boolean): Promise<void> {
  return setDoc(doc(db, "users", uid, "settings", "app"), { rotationSeries: on ? arrayUnion(key) : arrayRemove(key) }, { merge: true });
}

/** One dictated description on the Log page (R-44): what was said, what the matcher proposed, and what the owner
 *  chose. Kept (owner-only) to measure how well the matching works and to compare matchers later. */
export interface VoiceLogEntry {
  at: string; // ISO time
  date: IsoDate; // the day being logged
  text: string;
  /** Proposed garment ids, best first. */
  proposals: string[];
  /** The garment added, or null if none was. */
  chosen: string | null;
  /** Position of the chosen garment in the proposals (0 = best), or null. */
  rank: number | null;
  /** "match" (best matches) or "browse" (a type's garments by photo). */
  mode: "match" | "browse";
  matcher: string;
}

/** Records a dictation and returns its id at once; the write is queued (works offline, like logging). */
export function logVoiceQuery(uid: string, entry: Omit<VoiceLogEntry, "chosen" | "rank">): string {
  const ref = doc(collection(db, "users", uid, "voiceLog"));
  void setDoc(ref, { ...entry, chosen: null, rank: null }).catch(() => {});
  return ref.id;
}

export function recordVoiceChoice(uid: string, id: string, chosen: string, rank: number): void {
  void updateDoc(doc(db, "users", uid, "voiceLog", id), { chosen, rank }).catch(() => {});
}
