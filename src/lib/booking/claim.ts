/**
 * The booking slot lock.
 *
 * Two visitors confirming the same slot in the same second both passed the
 * free/busy re-check and both wrote a calendar event: CalDAV has no
 * compare-and-set across the check and the `PUT`, so the serialization has to
 * live somewhere else. It lives in a Durable Object, which processes its events
 * one at a time.
 *
 * The object is the **existing** `RATE_LIMITER` namespace (src/lib/rate-limit.ts
 * uses it per visitor for quota), reached under one fixed name so every booking
 * request serializes against every other. That means no new binding, no new DO
 * class and no new migration tag — only the extended DO code, which ships with
 * the first deploy after this change.
 *
 * The claim is taken **before** the free/busy re-read, so the loser is turned
 * away before it reads the calendar or writes anything.
 *
 * Failure handling mirrors `rateLimited`: no Cloudflare context outside a
 * production build (`next dev`, unit tests) is a no-op, because there is no
 * Worker to serialize against and nothing to race. In a production build a
 * missing context, a missing binding or a failed call **fails closed** — a 503
 * and no calendar write. A lock we cannot take is not permission to skip it.
 */

import { getCloudflareContext } from "@opennextjs/cloudflare";
import type { ClaimResult } from "../rate-limiter-do";
import { BUFFER_MINUTES, SLOT_MINUTES } from "./slots";

/** One object for every booking, so all requests serialize against each other. */
export const CLAIM_OBJECT_NAME = "booking-claims";

/**
 * How long a claim is held, in seconds.
 *
 * Long enough that the calendar event it protects has certainly become visible
 * to the next free/busy read (iCloud is not read-your-writes consistent), and
 * short enough that a Worker killed mid-request cannot block a slot for long.
 */
export const CLAIM_TTL_S = 15 * 60;

const MS_PER_MINUTE = 60_000;

export type ClaimOutcome =
  /** The slot is ours; proceed. */
  | { ok: true; claimed: true; via: string }
  /** Someone else holds it; answer 409. */
  | { ok: true; claimed: false; via: string }
  /** The lock itself is unavailable; answer 503 and write nothing. */
  | { ok: false; via: string };

/** The slice of DurableObjectNamespace this module uses. */
export type ClaimNamespace = {
  idFromName(name: string): unknown;
  get(id: unknown): { fetch(input: string, init?: RequestInit): Promise<Response> };
};

const TAG = "[booking:claim]";

async function namespace(): Promise<
  { ok: true; ns: ClaimNamespace } | { ok: false; via: string } | { ok: true; ns: null }
> {
  let env: Record<string, unknown>;
  try {
    env = (await getCloudflareContext({ async: true })).env as unknown as Record<string, unknown>;
  } catch (e) {
    // `next dev` and unit tests run without a Worker: there is no concurrency
    // to serialize, so there is nothing to lock. A production build always
    // runs in a Worker, so there a missing context is a real failure.
    if (process.env.NODE_ENV !== "production") return { ok: true, ns: null };
    console.error(`${TAG} no cf context in production`, e);
    return { ok: false, via: "no-context" };
  }
  const ns = env.RATE_LIMITER as ClaimNamespace | undefined;
  if (!ns) {
    console.error(`${TAG} RATE_LIMITER binding missing`);
    return { ok: false, via: "no-binding" };
  }
  return { ok: true, ns };
}

/**
 * Take the claim on a slot, or report why not.
 *
 * The claimed range is the slot plus `BUFFER_MINUTES` at each end, so a
 * booking adjacent enough to violate the buffer conflicts here too, exactly as
 * it would against a calendar event.
 */
export async function claimSlot(slotStartMs: number): Promise<ClaimOutcome> {
  const resolved = await namespace();
  if (!resolved.ok) return { ok: false, via: resolved.via };
  if (!resolved.ns) return { ok: true, claimed: true, via: "no-context" };

  try {
    const stub = resolved.ns.get(resolved.ns.idFromName(CLAIM_OBJECT_NAME));
    const res = await stub.fetch("https://rate-limiter/claim", {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({
        startMs: slotStartMs,
        durationMs: SLOT_MINUTES * MS_PER_MINUTE,
        bufferMs: BUFFER_MINUTES * MS_PER_MINUTE,
        ttlS: CLAIM_TTL_S,
      }),
    });
    if (!res.ok) throw new Error(`claim store answered ${res.status}`);
    const body = (await res.json()) as ClaimResult;
    if (typeof body.claimed !== "boolean") throw new Error("claim store answered without a decision");
    return { ok: true, claimed: body.claimed, via: "do" };
  } catch (e) {
    console.error(`${TAG} claim failed`, e);
    return { ok: false, via: "claim-error" };
  }
}

/**
 * Give a claim back.
 *
 * Called when the booking fails after the claim succeeded, so the slot reopens
 * immediately instead of sitting blocked for the full TTL. Never called after a
 * successful calendar write: there the claim must keep covering the slot until
 * the event is certainly visible to the next free/busy read.
 *
 * Failure is logged and swallowed. The claim expires on its own, so the worst
 * case is one slot unavailable for the TTL — which is strictly better than
 * turning a failed booking into a second error for the visitor.
 */
export async function releaseSlot(slotStartMs: number): Promise<void> {
  const resolved = await namespace();
  if (!resolved.ok || !resolved.ns) return;

  try {
    const stub = resolved.ns.get(resolved.ns.idFromName(CLAIM_OBJECT_NAME));
    await stub.fetch("https://rate-limiter/release", {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ startMs: slotStartMs }),
    });
  } catch (e) {
    console.error(`${TAG} release failed; the claim will expire on its own`, e);
  }
}
