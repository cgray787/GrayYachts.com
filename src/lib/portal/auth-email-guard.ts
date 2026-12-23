/**
 * Durable Object side of the portal auth email hook: duplicate claims and send caps.
 *
 * Runs inside the existing RateLimiterDO class, only for paths under
 * /portal-email/, and only on objects named `portal-email:*`. It never shares
 * an object with rate limiting or booking claims.
 *
 *  - /portal-email/claim   take the claim for one email (token hash + type), 15 minutes
 *  - /portal-email/status  read the claim: pending, sent or none
 *  - /portal-email/finish  mark the claim sent (kept until it expires)
 *  - /portal-email/release drop the claim after a definite failure
 *  - /portal-email/caps    count one send against 30/hour, 100/day and 5/hour per recipient,
 *                          and against 20/hour and 70/day for its class (welcome or reset),
 *                          so neither class can use up the other's share
 *  - /portal-email/refund  give a counted slot back after a definite send failure
 */

import type { RateLimiterState } from "../rate-limiter-do";

export const CLAIM_TTL_MS = 15 * 60 * 1000;
export const CAP_HOUR_TOTAL = 30;
export const CAP_DAY_TOTAL = 100;
export const CAP_HOUR_RECIPIENT = 5;
/**
 * Each class of email, welcome or reset, may use at most this much of the
 * overall caps, so each class always keeps at least 10/hour and 30/day.
 */
export const CAP_HOUR_CLASS = 20;
export const CAP_DAY_CLASS = 70;
/** Old names, kept for anything that imported them. */
export const CAP_HOUR_RECOVERY = CAP_HOUR_CLASS;
export const CAP_DAY_RECOVERY = CAP_DAY_CLASS;

export type EmailClass = "welcome" | "reset";
type ClaimRecord = { state: "pending" | "sent" | "failed"; expiresAtMs: number };
/** Old stamps stored kind invite or recovery; new ones store welcome or reset. */
type Stamp = { t: number; kind: string; recipient: string; id: string };

/**
 * Class of a stamp or a request. welcome: a Supabase invite, or a recovery that
 * carries the welcome wording. reset: an ordinary reset. Old stored values:
 * invite counts as welcome, recovery as reset. Anything unknown counts as reset.
 */
export function emailClassOf(kind: unknown): EmailClass {
  return kind === "welcome" || kind === "invite" ? "welcome" : "reset";
}

const CLAIM_KEY = "pe:claim";
const HOUR_MS = 60 * 60 * 1000;
const DAY_MS = 24 * HOUR_MS;

function json(body: unknown, status = 200): Response {
  return Response.json(body, { status });
}

export async function handlePortalEmailGuard(state: RateLimiterState, pathname: string, request: Request): Promise<Response> {
  if (request.method !== "POST") return json({ error: "method_not_allowed" }, 405);

  if (pathname === "/portal-email/caps" || pathname === "/portal-email/refund") {
    let body: { recipient?: unknown; kind?: unknown; id?: unknown };
    try {
      body = (await request.json()) as typeof body;
    } catch {
      return json({ error: "bad_request" }, 400);
    }
    const recipient = typeof body?.recipient === "string" && /^[0-9a-f]{16,64}$/.test(body.recipient) ? body.recipient : null;
    if (!recipient) return json({ error: "bad_request" }, 400);
    if (pathname === "/portal-email/refund") {
      const id = typeof body?.id === "string" && /^[0-9a-f-]{8,64}$/.test(body.id) ? body.id : null;
      if (!id) return json({ error: "bad_request" }, 400);
      return json(await state.blockConcurrencyWhile(() => refundCaps(state, recipient, id)));
    }
    const cls = emailClassOf(body?.kind);
    return json(await state.blockConcurrencyWhile(() => countCaps(state, recipient, cls)));
  }

  return json(
    await state.blockConcurrencyWhile(async () => {
      const now = Date.now();
      const stored = await state.storage.get<ClaimRecord>(CLAIM_KEY);
      const live = stored && stored.expiresAtMs > now ? stored : undefined;
      switch (pathname) {
        case "/portal-email/claim":
          if (live && live.state !== "failed") return { result: live.state };
          await state.storage.put<ClaimRecord>(CLAIM_KEY, { state: "pending", expiresAtMs: now + CLAIM_TTL_MS });
          await state.storage.setAlarm(now + CLAIM_TTL_MS + 1000);
          return { result: "claimed" };
        case "/portal-email/status":
          return { result: live ? live.state : "none" };
        case "/portal-email/finish":
          if (live) await state.storage.put<ClaimRecord>(CLAIM_KEY, { state: "sent", expiresAtMs: live.expiresAtMs });
          return { result: "sent" };
        case "/portal-email/release":
          // Record the definite failure, so a duplicate waiting on this attempt
          // learns it failed and can answer 500. A later attempt may claim again.
          if (live && live.state === "pending") {
            await state.storage.put<ClaimRecord>(CLAIM_KEY, { state: "failed", expiresAtMs: live.expiresAtMs });
          }
          return { result: "released" };
        default:
          return { error: "not_found" };
      }
    }),
  );
}

async function loadStamps(state: RateLimiterState, now: number): Promise<Stamp[]> {
  return ((await state.storage.get<Stamp[]>("pe:stamps")) ?? []).filter((x) => x && x.t > now - DAY_MS);
}

async function countCaps(
  state: RateLimiterState,
  recipient: string,
  cls: EmailClass,
): Promise<{ allowed: boolean; reason?: string; id?: string }> {
  const now = Date.now();
  const all = await loadStamps(state, now);
  const hour = all.filter((x) => x.t > now - HOUR_MS);
  const rcpt = hour.filter((x) => x.recipient === recipient);
  if (hour.length >= CAP_HOUR_TOTAL) return { allowed: false, reason: "hour" };
  if (all.length >= CAP_DAY_TOTAL) return { allowed: false, reason: "day" };
  if (rcpt.length >= CAP_HOUR_RECIPIENT) return { allowed: false, reason: "recipient" };
  if (hour.filter((x) => emailClassOf(x.kind) === cls).length >= CAP_HOUR_CLASS) return { allowed: false, reason: `${cls}_hour` };
  if (all.filter((x) => emailClassOf(x.kind) === cls).length >= CAP_DAY_CLASS) return { allowed: false, reason: `${cls}_day` };
  const id = crypto.randomUUID();
  all.push({ t: now, kind: cls, recipient, id });
  await state.storage.put<Stamp[]>("pe:stamps", all);
  await state.storage.setAlarm(now + DAY_MS + 1000);
  return { allowed: true, id };
}

async function refundCaps(state: RateLimiterState, recipient: string, id: string): Promise<{ refunded: boolean }> {
  const now = Date.now();
  const all = await loadStamps(state, now);
  const left = all.filter((x) => !(x.id === id && x.recipient === recipient));
  await state.storage.put<Stamp[]>("pe:stamps", left);
  return { refunded: left.length < all.length };
}
