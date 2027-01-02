/**
 * Backup copies of /sell leads in R2, for when the database is not answering:
 * either it never took the lead, or it took it and never released it from
 * "held" (the seller would wait forever). Both keep the whole lead, photos
 * included. The auto-reply worker calls restoreLeadBackups on its hourly
 * check. A copy is removed only after the lead is saved, its photos attached
 * and the database confirmed the release. The lead's id is chosen before the
 * first save, so two restores at once can only ever make one lead.
 *
 * releaseStrandedLeads runs on the same check, for a lead left "held" with no
 * backup either.
 */
import {
  attachPhotos,
  findLeadById,
  findRecentLead,
  insertLead,
  LeadRefusedError,
  listStrandedLeads,
  listUploadedPhotos,
  settleStrandedLead,
  uploadPhoto,
  wasSentAgain,
  type StoredPhoto,
} from "@/lib/valuation-store";
import { buildPriceGoal } from "@/lib/price-goal";
import { photoBucket, type PhotoBucket } from "@/lib/yacht-photo-store";

export const BACKUP_PREFIX = "valuation-leads/";
/** Copies the database will never take. Kept for a person, out of the queue. */
export const REFUSED_PREFIX = "valuation-leads-refused/";
const MAX_PER_RUN = 10;
/** After this long, a seller waiting matters more than a photo that will not upload. */
const PHOTO_PATIENCE_MS = 24 * 60 * 60 * 1000;
/** The slowest possible request ends in about 5 minutes, so nothing this old is still being saved. */
const STRANDED_AFTER_MS = 30 * 60 * 1000;
const UUID = /[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}/i;

/** R2 and binding lookups take no AbortSignal, so they are raced against a timer. */
const BUCKET_TIMEOUT_MS = 3_000;
/** One object holds the whole lead, photos included. */
const PUT_TIMEOUT_MS = 15_000;

export async function withTimeout<T>(work: Promise<T>, ms: number): Promise<T> {
  let timer: ReturnType<typeof setTimeout> | undefined;
  try {
    return await Promise.race([
      work,
      new Promise<never>((_, reject) => {
        timer = setTimeout(() => reject(new DOMException("timed out", "TimeoutError")), ms);
      }),
    ]);
  } finally {
    clearTimeout(timer);
  }
}

const SAFE_ERROR_NAMES = new Set([
  "Error", "TypeError", "RangeError", "SyntaxError", "AbortError", "TimeoutError", "DOMException", "GmailSendError",
]);

/** An error's name is an arbitrary string, so only known ones may reach the logs. */
export function safeErrorName(err: unknown): string {
  return err instanceof Error && SAFE_ERROR_NAMES.has(err.name) ? err.name : "unknown error";
}

type BackupBucket =PhotoBucket & { delete?(key: string): Promise<void> };

export type LeadBackup = {
  /** Copies from before Dec 28, 2026 have this only in their file name. */
  saved_at?: string;
  lead_id?: string;
  name?: string;
  email?: string;
  phone?: string;
  answers?: Record<string, string>;
  attribution?: Record<string, string>;
  parsed?: Record<string, unknown> | null;
  photos?: { filename: string; content: string }[];
  [extra: string]: unknown;
};

/** Never throws, never logs who the seller is. */
export async function saveLeadBackup(record: Omit<LeadBackup, "saved_at">): Promise<boolean> {
  try {
    const bucket = await withTimeout(photoBucket(), BUCKET_TIMEOUT_MS);
    const saved_at = new Date().toISOString();
    // The lead's id is in the name so releaseStrandedLeads can see it has a backup.
    const id = String(record.lead_id ?? "").match(UUID)?.[0] ?? crypto.randomUUID();
    const key = `${BACKUP_PREFIX}${saved_at}-${id}.json`;
    await withTimeout(
      bucket.put(key, new TextEncoder().encode(JSON.stringify({ ...record, saved_at })).buffer, {
        httpMetadata: { contentType: "application/json" },
      }),
      PUT_TIMEOUT_MS,
    );
    console.error("[valuation] database did not finish saving the lead; backup written to R2");
    return true;
  } catch (err) {
    console.error("[valuation] lead backup failed", safeErrorName(err));
    return false;
  }
}

/** Puts one copy back. Throws, keeping the copy, until every step is confirmed. */
async function restoreOne(backup: LeadBackup, key: string): Promise<void> {
  const { name, email, phone } = backup;
  if (!name || !email || !phone) throw new LeadRefusedError("Backup has no contact details");
  const answers = backup.answers ?? {};
  const savedAt = backup.saved_at ?? key.slice(BACKUP_PREFIX.length).match(/^\d{4}-\d\d-\d\dT[\d:.]+Z/)?.[0];
  if (!savedAt) throw new LeadRefusedError("Backup has no time");
  // A copy that knows its lead is about that lead only: the same seller may
  // have sent the same boat before. Older copies can only go by the details.
  const known = backup.lead_id ? await findLeadById(backup.lead_id) : await findRecentLead(email, answers.year_make_model ?? null, savedAt);
  if (known && known.status !== "held") return;
  const id =
    known?.id ??
    (await insertLead({
      // Copies from before leads had a chosen id use the one in their file name.
      id: backup.lead_id ?? key.match(UUID)?.[0],
      name,
      email,
      phone,
      answers,
      attribution: { ...backup.attribution, restored_from_backup: "true" },
      parsed: backup.parsed ?? buildPriceGoal(answers),
      createdAt: savedAt,
    }));
  if (!id) throw new LeadRefusedError("Database refused the lead");
  const photos = backup.photos ?? [];
  const stored: StoredPhoto[] = [];
  for (const [i, photo] of photos.entries()) {
    const saved = await uploadPhoto(id, i, photo.content).catch(() => null);
    if (saved) stored.push(saved);
  }
  if (stored.length < photos.length && Date.now() - Date.parse(savedAt) < PHOTO_PATIENCE_MS) throw new Error("Photos are not uploaded yet");
  if (!(await attachPhotos(id, stored))) throw new Error("Lead is not released yet");
}

export async function restoreLeadBackups(): Promise<{ restored: number; waiting: number; refused: number }> {
  const bucket = (await photoBucket()) as BackupBucket;
  if (!bucket.list || !bucket.delete) throw new Error("Backup storage cannot be listed");
  const { objects } = await bucket.list({ prefix: BACKUP_PREFIX, limit: 100 });
  let restored = 0;
  let refused = 0;
  for (const { key } of objects.slice(0, MAX_PER_RUN)) {
    try {
      const object = await bucket.get(key);
      if (!object) continue;
      const bytes = await object.arrayBuffer();
      try {
        let backup: LeadBackup;
        try {
          backup = JSON.parse(new TextDecoder().decode(bytes)) as LeadBackup;
        } catch {
          throw new LeadRefusedError("Backup is not readable");
        }
        await restoreOne(backup, key);
        restored++;
      } catch (err) {
        // One bad copy must not hold up the sellers behind it.
        if (!(err instanceof LeadRefusedError)) throw err;
        console.error("[valuation] backup set aside", err.message);
        await bucket.put(key.replace(BACKUP_PREFIX, REFUSED_PREFIX), bytes, { httpMetadata: { contentType: "application/json" } });
        refused++;
      }
      await bucket.delete(key);
    } catch (err) {
      console.error("[valuation] backup not restored yet", err instanceof Error ? err.message : "unknown error");
    }
  }
  return { restored, waiting: objects.length - restored - refused, refused };
}

/** Ids of every lead with a backup still in the queue. Throws rather than return part of the list. */
async function queuedLeadIds(): Promise<Set<string>> {
  const bucket = await photoBucket();
  if (!bucket.list) throw new Error("Backup storage cannot be listed");
  const ids = new Set<string>();
  let cursor: string | undefined;
  do {
    const page = await bucket.list({ prefix: BACKUP_PREFIX, cursor });
    for (const { key } of page.objects) {
      const id = key.match(UUID)?.[0];
      if (id) ids.add(id.toLowerCase());
    }
    if (page.truncated && !page.cursor) throw new Error("Backup list is incomplete");
    cursor = page.truncated ? page.cursor : undefined;
  } while (cursor);
  return ids;
}

/**
 * Releases leads that were saved but never released and have no backup to
 * finish the job. A lead with a backup is left to restoreLeadBackups, whose copy
 * may hold photos that storage does not. Run it after restoreLeadBackups.
 */
export async function releaseStrandedLeads(): Promise<{ released: number; superseded: number; waiting: number }> {
  const counts = { released: 0, superseded: 0, waiting: 0 };
  const held = await listStrandedLeads(new Date(Date.now() - STRANDED_AFTER_MS));
  if (!held.length) return counts;
  const queued = await queuedLeadIds();
  const stranded = held.filter((lead) => !queued.has(lead.id.toLowerCase()));
  counts.waiting = Math.max(0, stranded.length - MAX_PER_RUN);
  for (const lead of stranded.slice(0, MAX_PER_RUN)) {
    try {
      const outcome = (await wasSentAgain(lead)) ? "superseded" : "release";
      const onRow = lead.photos ?? [];
      const uploaded = await listUploadedPhotos(lead.id);
      const photos = [...onRow, ...uploaded.filter((photo) => !onRow.some((known) => known.path === photo.path))];
      if (!(await settleStrandedLead(lead.id, photos, outcome))) continue;
      counts[outcome === "release" ? "released" : "superseded"]++;
      console.error(`[valuation] held lead ${outcome === "release" ? "released" : "kept on hold, the seller sent it again"}`, lead.id);
    } catch (err) {
      counts.waiting++;
      // Never the message: a failed lookup can quote its URL, which has the seller's email.
      console.error("[valuation] held lead not released yet", lead.id, safeErrorName(err));
    }
  }
  return counts;
}
