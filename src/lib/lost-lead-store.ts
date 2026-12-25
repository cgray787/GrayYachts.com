/**
 * Private R2 copy of a /sell lead that the lead database failed to save.
 *
 * Layout, all under one folder per submission:
 *   lost-leads/valuation/<received_at>-<uuid>/lead.json
 *   lost-leads/valuation/<received_at>-<uuid>/photo-<n>.jpg
 *
 * The bucket is publicly readable through /api/listings/photos, which blocks
 * this prefix. It is deliberately not under inquiries/, because
 * /api/internal/listing-metrics counts every .json there as an inquiry.
 */
import { photoBucket } from "@/lib/yacht-photo-store";

export const LOST_LEAD_PREFIX = "lost-leads/";

const BUCKET_TIMEOUT_MS = 3_000;
const PUT_TIMEOUT_MS = 8_000;

/** `partial` means at least one object was written but not all of them. */
export type LostLeadCopy = "complete" | "partial" | "failed";

/** R2 and binding lookups take no AbortSignal, so race them against a timer. */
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

const STANDARD_ERROR_NAMES = new Set([
  "Error", "TypeError", "RangeError", "SyntaxError", "AbortError", "TimeoutError", "DOMException",
]);

/** An error's name is an arbitrary string, so only known ones may reach the logs. */
export function safeErrorName(err: unknown): string {
  return err instanceof Error && STANDARD_ERROR_NAMES.has(err.name) ? err.name : "unknown error";
}

/** Never throws, and logs standard error names only: the lead must not reach the logs. */
export async function saveLostLead(
  lead: Record<string, unknown>,
  photos: { filename: string; content: string }[],
  received: Date,
): Promise<LostLeadCopy> {
  try {
    const bucket = await withTimeout(photoBucket(), BUCKET_TIMEOUT_MS);
    const receivedAt = received.toISOString();
    const id = crypto.randomUUID();
    const folder = `${LOST_LEAD_PREFIX}valuation/${receivedAt}-${id}`;
    // Named by position: seller-supplied filenames may repeat.
    const stored = photos.map((photo, i) => ({ key: `${folder}/photo-${i + 1}.jpg`, ...photo }));
    const record = {
      id,
      received_at: receivedAt,
      ...lead,
      photos: stored.map(({ key, filename }) => ({ key, filename })),
    };

    const put = (key: string, bytes: ArrayBuffer, contentType: string) =>
      withTimeout(bucket.put(key, bytes, { httpMetadata: { contentType } }), PUT_TIMEOUT_MS);

    // In parallel, so one slow or bad photo cannot keep the contact details out.
    const results = await Promise.allSettled([
      put(`${folder}/lead.json`, new TextEncoder().encode(JSON.stringify(record)).buffer, "application/json"),
      ...stored.map(async ({ key, content }) =>
        put(key, Uint8Array.from(atob(content), (c) => c.charCodeAt(0)).buffer, "image/jpeg"),
      ),
    ]);

    const failures = results.filter((r) => r.status === "rejected");
    if (!failures.length) return "complete";
    console.error(
      "[valuation] private lead copy incomplete",
      failures.length,
      safeErrorName(failures[0].reason),
    );
    return failures.length === results.length ? "failed" : "partial";
  } catch (err) {
    console.error("[valuation] private lead copy failed", safeErrorName(err));
    return "failed";
  }
}
