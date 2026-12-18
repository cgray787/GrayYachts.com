import { getCloudflareContext } from "@opennextjs/cloudflare";

export type ListingSyncAuthResult =
  | { ok: true }
  | { ok: false; status: 401 | 503; error: string };

/** Constant-time string comparison over UTF-8 bytes. */
export function constantTimeEqual(a: string, b: string): boolean {
  const enc = new TextEncoder();
  const ab = enc.encode(a);
  const bb = enc.encode(b);
  if (ab.length !== bb.length) return false;
  let diff = 0;
  for (let i = 0; i < ab.length; i++) {
    diff |= ab[i] ^ bb[i];
  }
  return diff === 0;
}

async function readSecret(names: string[]): Promise<string | null> {
  try {
    const { env } = await getCloudflareContext({ async: true });
    const record = env as unknown as Record<string, unknown>;
    for (const name of names) {
      const val = record?.[name];
      if (typeof val === "string" && val.trim()) return val.trim();
    }
  } catch {
    // Outside Cloudflare runtime (local dev / Vitest) — fall through to process.env.
  }
  for (const name of names) {
    const val = process.env[name];
    if (typeof val === "string" && val.trim()) return val.trim();
  }
  return null;
}

/**
 * Verifies a Command Center -> grayyachts.com internal listing sync request.
 * Fails closed (503) when no shared secret is configured in the environment.
 */
export async function verifyListingSyncAuth(
  request: Request,
  options?: { allowRevalidateHeader?: boolean }
): Promise<ListingSyncAuthResult> {
  const secretNames = options?.allowRevalidateHeader
    ? ["LISTING_SYNC_SECRET", "REVALIDATE_SECRET"]
    : ["LISTING_SYNC_SECRET"];
  const expected = await readSecret(secretNames);
  if (!expected) {
    return {
      ok: false,
      status: 503,
      error: "Listing sync secret is not configured.",
    };
  }

  const authHeader = request.headers.get("authorization") ?? "";
  let provided = "";
  if (/^Bearer\s+/i.test(authHeader)) {
    provided = authHeader.replace(/^Bearer\s+/i, "").trim();
  } else if (options?.allowRevalidateHeader) {
    provided = (request.headers.get("x-revalidate-secret") ?? "").trim();
  }

  if (!provided || !constantTimeEqual(provided, expected)) {
    return { ok: false, status: 401, error: "Unauthorized" };
  }
  return { ok: true };
}
