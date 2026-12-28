/**
 * Backup copies of /sell leads in R2, for when the database is not answering.
 *
 * Two kinds: a whole lead the database never took, and a marker for a lead it
 * took but never released from "held" (the seller would wait forever). The
 * auto-reply worker calls restoreLeadBackups on its hourly check. A copy is
 * removed only after the database confirms the lead, and a seller already on
 * file from the same submission is never added twice.
 */
import { attachPhotos, findRecentLead, insertLead, LeadRefusedError, releaseLead, uploadPhoto, type StoredPhoto } from "@/lib/valuation-store";
import { buildPriceGoal } from "@/lib/price-goal";
import { photoBucket, type PhotoBucket } from "@/lib/yacht-photo-store";

export const BACKUP_PREFIX = "valuation-leads/";
/** Copies the database will never take. Kept for a person, out of the queue. */
export const REFUSED_PREFIX = "valuation-leads-refused/";
const MAX_PER_RUN = 10;

type BackupBucket = PhotoBucket & { delete?(key: string): Promise<void> };

export type LeadBackup = {
  saved_at: string;
  held_lead_id?: string;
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
    const bucket = await photoBucket();
    const saved_at = new Date().toISOString();
    const key = `${BACKUP_PREFIX}${saved_at}-${crypto.randomUUID()}.json`;
    await bucket.put(key, new TextEncoder().encode(JSON.stringify({ ...record, saved_at })).buffer, {
      httpMetadata: { contentType: "application/json" },
    });
    console.error("[valuation] database did not finish saving the lead; backup written to R2");
    return true;
  } catch (err) {
    console.error("[valuation] lead backup failed", err instanceof Error ? err.message : "unknown error");
    return false;
  }
}

/** Puts one copy back. Throws while the database is still not answering. */
async function restoreOne(backup: LeadBackup): Promise<void> {
  if (backup.held_lead_id) {
    await releaseLead(backup.held_lead_id);
    return;
  }
  const { name, email, phone } = backup;
  if (!name || !email || !phone) throw new LeadRefusedError("Backup has no contact details");
  const answers = backup.answers ?? {};
  const known = await findRecentLead(email, answers.year_make_model ?? null, backup.saved_at);
  if (known && known.status !== "held") return;
  // Still "held": the first save went in but was never confirmed. Finish it.
  const id = known?.id ?? await insertLead({
    name,
    email,
    phone,
    answers,
    attribution: { ...backup.attribution, restored_from_backup: "true" },
    parsed: backup.parsed ?? buildPriceGoal(answers),
    createdAt: backup.saved_at,
  });
  if (!id) throw new LeadRefusedError("Database refused the lead");
  const stored: StoredPhoto[] = [];
  for (const [i, photo] of (backup.photos ?? []).entries()) {
    try {
      const saved = await uploadPhoto(id, i, photo.content);
      if (saved) stored.push(saved);
    } catch {
      console.error("[valuation] one backup photo did not upload; keeping the lead");
    }
  }
  if (!(await attachPhotos(id, stored))) {
    // On file now, so a retry of this copy would be skipped as a repeat. Leave
    // a marker that releases it instead.
    if (!(await saveLeadBackup({ held_lead_id: id }))) throw new Error("Restored lead is not released");
  }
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
        await restoreOne(backup);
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
