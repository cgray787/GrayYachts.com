// Portal auth email guard paths (/portal-email/*) live in ./portal/auth-email-guard.ts.
import { handlePortalEmailGuard } from "./portal/auth-email-guard";

/**
 * Durable Object that reserves rate-limit quota atomically, and — through a
 * second, path-dispatched API — holds short-lived booking slot claims.
 *
 * **Rate limiting.** One object per `prefix:ip` (see `rateLimited` in
 * ./rate-limit.ts). A Durable Object processes its events one at a time, and
 * the whole read-check-write below runs inside `blockConcurrencyWhile`, so no
 * other request for the same visitor can interleave between reading the count
 * and storing the increment: N concurrent requests reserve exactly `limit`
 * slots, never more. This replaces a Workers KV counter, which is not atomic
 * and accepts only one write per key per second, so a concurrent burst could
 * pass every request through.
 *
 * **Slot claims.** One object, named `booking-claims` (see
 * ./booking/claim.ts). `POST /claim` takes a claim on a time range only if no
 * unexpired claim overlaps it, which is the lock that stops two simultaneous
 * /book requests both passing the free/busy re-check and both writing a
 * calendar event. CalDAV has no compare-and-set, so the serialization has to
 * live somewhere, and this object already exists — reusing it needs no new
 * binding, no new class and no new migration tag.
 *
 * The two APIs share the object class but never the same instance: the claim
 * methods use a `c:` key prefix and rate limiting uses `w`, and they are
 * reached through different object names. Dispatch is on pathname, and an
 * unknown path keeps the original reserve behaviour so the existing callers
 * (which post to https://rate-limiter/reserve) are byte-compatible.
 *
 * SQLite-backed (`new_sqlite_classes` in wrangler.jsonc), which is the class
 * type the Workers Free plan supports.
 *
 * Exported from the Worker entry (newsletter-worker.ts). Written against
 * minimal structural types rather than `cloudflare:workers` so unit tests can
 * construct it directly.
 */

export type RateLimiterState = {
  blockConcurrencyWhile<T>(fn: () => Promise<T>): Promise<T>;
  storage: {
    get<T>(key: string): Promise<T | undefined>;
    put<T>(key: string, value: T): Promise<void>;
    delete?(key: string): Promise<boolean>;
    list?<T>(options?: { prefix?: string }): Promise<Map<string, T>>;
    deleteAll(): Promise<void>;
    setAlarm(scheduledTime: number): Promise<void>;
  };
};

export type ReserveRequest = { limit: number; windowS: number };
export type ReserveResult = { allowed: boolean; count: number; retryAfterS: number };

export type ClaimRequest = {
  /** Slot start as epoch ms. */
  startMs: number;
  /** Slot length in ms. */
  durationMs: number;
  /** Padding applied to both ends when testing for an overlap, in ms. */
  bufferMs: number;
  /** How long the claim is held, in seconds. */
  ttlS: number;
};
export type ClaimResult = { claimed: boolean };
export type ReleaseRequest = { startMs: number };

type Window = { bucket: number; count: number };
/** A held slot. `expiresAtMs` is absolute so a restart cannot extend it. */
type Claim = { startMs: number; endMs: number; bufferMs: number; expiresAtMs: number };

/** Storage key prefix for claims; the rate-limit window uses the bare key "w". */
const CLAIM_PREFIX = "c:";
const RATE_WINDOW_KEY = "w";
/** Marks an object as a claim holder, so `alarm` knows not to deleteAll. */
const CLAIM_MODE_KEY = "claim-mode";

function claimKey(startMs: number): string {
  return `${CLAIM_PREFIX}${startMs}`;
}

export class RateLimiterDO {
  // The runtime also passes `env` as a second argument; this object does not need it.
  constructor(private readonly state: RateLimiterState) {}

  async fetch(request: Request): Promise<Response> {
    // Dispatch on pathname. Anything that is not a claim path keeps the
    // original reserve behaviour, so existing callers are unaffected.
    let pathname = "/reserve";
    try {
      pathname = new URL(request.url).pathname;
    } catch {
      // Not a URL we can read; fall through to reserve.
    }

    if (pathname === "/claim") return this.handleClaim(request);
    if (pathname === "/release") return this.handleRelease(request);
    if (pathname.startsWith("/portal-email/")) return handlePortalEmailGuard(this.state, pathname, request);

    let body: ReserveRequest;
    try {
      body = (await request.json()) as ReserveRequest;
    } catch {
      return Response.json({ error: "bad_request" }, { status: 400 });
    }
    const { limit, windowS } = body ?? ({} as ReserveRequest);
    if (!Number.isInteger(limit) || limit < 1 || !Number.isInteger(windowS) || windowS < 1) {
      return Response.json({ error: "bad_request" }, { status: 400 });
    }
    return Response.json(await this.reserve(limit, windowS));
  }

  private async handleClaim(request: Request): Promise<Response> {
    let body: ClaimRequest;
    try {
      body = (await request.json()) as ClaimRequest;
    } catch {
      return Response.json({ error: "bad_request" }, { status: 400 });
    }
    const { startMs, durationMs, bufferMs, ttlS } = body ?? ({} as ClaimRequest);
    if (
      !Number.isFinite(startMs) ||
      !Number.isFinite(durationMs) || durationMs <= 0 ||
      !Number.isFinite(bufferMs) || bufferMs < 0 ||
      !Number.isInteger(ttlS) || ttlS < 1
    ) {
      return Response.json({ error: "bad_request" }, { status: 400 });
    }
    return Response.json(await this.claim(startMs, durationMs, bufferMs, ttlS));
  }

  private async handleRelease(request: Request): Promise<Response> {
    let body: ReleaseRequest;
    try {
      body = (await request.json()) as ReleaseRequest;
    } catch {
      return Response.json({ error: "bad_request" }, { status: 400 });
    }
    if (!Number.isFinite(body?.startMs)) {
      return Response.json({ error: "bad_request" }, { status: 400 });
    }
    await this.release(body.startMs);
    return Response.json({ released: true });
  }

  /** Atomically take one slot from the current fixed window, if one is left. */
  async reserve(limit: number, windowS: number): Promise<ReserveResult> {
    return this.state.blockConcurrencyWhile(async () => {
      const nowS = Math.floor(Date.now() / 1000);
      const bucket = Math.floor(nowS / windowS);
      const retryAfterS = windowS - (nowS % windowS);
      const stored = await this.state.storage.get<Window>(RATE_WINDOW_KEY);
      const count = stored && stored.bucket === bucket ? stored.count : 0;
      if (count >= limit) return { allowed: false, count, retryAfterS };
      await this.state.storage.put<Window>(RATE_WINDOW_KEY, { bucket, count: count + 1 });
      // Clean up after the window ends; a later reservation just re-arms it.
      await this.state.storage.setAlarm((bucket + 2) * windowS * 1000);
      return { allowed: true, count: count + 1, retryAfterS };
    });
  }

  /**
   * Hold [start - buffer, end + buffer) if nothing unexpired already overlaps
   * it.
   *
   * All of read-check-write runs inside `blockConcurrencyWhile`, so two
   * requests racing for the same slot are serialized and exactly one wins: the
   * second sees the first's claim and is turned down before it ever reads
   * free/busy or writes to the calendar.
   *
   * The buffer is included so an adjacent booking conflicts too, matching the
   * 15 minute buffer the slot rules apply to calendar events.
   */
  async claim(startMs: number, durationMs: number, bufferMs: number, ttlS: number): Promise<ClaimResult> {
    return this.state.blockConcurrencyWhile(async () => {
      const now = Date.now();
      const wantStart = startMs - bufferMs;
      const wantEnd = startMs + durationMs + bufferMs;

      const existing = await this.listClaims();
      for (const [key, claim] of existing) {
        if (claim.expiresAtMs <= now) {
          await this.deleteKey(key);
          continue;
        }
        // Compare against each side's own buffer, so a claim taken under a
        // different buffer still conflicts correctly.
        const heldStart = claim.startMs - claim.bufferMs;
        const heldEnd = claim.endMs + claim.bufferMs;
        if (wantStart < heldEnd && heldStart < wantEnd) return { claimed: false };
      }

      const expiresAtMs = now + ttlS * 1000;
      await this.state.storage.put<Claim>(claimKey(startMs), {
        startMs,
        endMs: startMs + durationMs,
        bufferMs,
        expiresAtMs,
      });
      // Remember this object holds claims, so `alarm` prunes instead of
      // wiping: a deleteAll here would drop every other live claim.
      await this.state.storage.put<boolean>(CLAIM_MODE_KEY, true);
      // Wake up a little after this claim lapses to clear it out.
      await this.state.storage.setAlarm(expiresAtMs + 1000);
      return { claimed: true };
    });
  }

  /**
   * Drop the claim on a slot.
   *
   * Used when a booking fails after the claim was taken — an upstream error, or
   * the slot turning out to be taken — so the slot becomes available again at
   * once instead of staying blocked for the whole TTL. A successful booking
   * deliberately does *not* release: the claim keeps covering the slot until
   * the calendar event is certain to be visible to the next free/busy read.
   */
  async release(startMs: number): Promise<void> {
    await this.state.blockConcurrencyWhile(async () => {
      await this.deleteKey(claimKey(startMs));
    });
  }

  private async listClaims(): Promise<Map<string, Claim>> {
    if (!this.state.storage.list) return new Map();
    const all = await this.state.storage.list<Claim>({ prefix: CLAIM_PREFIX });
    const out = new Map<string, Claim>();
    for (const [key, value] of all) {
      if (value && typeof value.expiresAtMs === "number") out.set(key, value);
    }
    return out;
  }

  private async deleteKey(key: string): Promise<void> {
    if (this.state.storage.delete) await this.state.storage.delete(key);
  }

  /**
   * A rate-limit object stores one record and can be wiped wholesale. A claim
   * object holds several independent claims, so it only prunes the expired
   * ones — a deleteAll would release live claims early and reopen slots that
   * are mid-booking.
   */
  async alarm(): Promise<void> {
    const isClaimObject = await this.state.storage.get<boolean>(CLAIM_MODE_KEY);
    if (!isClaimObject) {
      await this.state.storage.deleteAll();
      return;
    }

    const now = Date.now();
    let next: number | null = null;
    for (const [key, claim] of await this.listClaims()) {
      if (claim.expiresAtMs <= now) await this.deleteKey(key);
      else next = next === null ? claim.expiresAtMs : Math.min(next, claim.expiresAtMs);
    }
    if (next !== null) await this.state.storage.setAlarm(next + 1000);
    // No claims left: drop the marker too, so the object is empty again.
    else await this.state.storage.deleteAll();
  }
}

