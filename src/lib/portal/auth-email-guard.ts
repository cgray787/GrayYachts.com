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
 *  - /portal-email/caps    count one send against 30/hour, 100/day and 5/hour per recipient
 */

import type { RateLimiterState } from "../rate-limiter-do";

export const CLAIM_TTL_MS = 15 * 60 * 1000;
export const CAP_HOUR_TOTAL = 30;
export const CAP_DAY_TOTAL = 100;
export const CAP_HOUR_RECIPIENT = 5;

type ClaimRecord = { state: "pending" | "sent"; expiresAtMs: number };
type Stamps = number[];

const CLAIM_KEY = "pe:claim";
const HOUR_MS = 60 * 60 * 1000;
const DAY_MS = 24 * HOUR_MS;

function json(body: unknown, status = 200): Response {
  return Response.json(body, { status });
}

export async function handlePortalEmailGuard(state: RateLimiterState, pathname: string, request: Request): Promise<Response> {
  if (request.method !== "POST") return json({ error: "method_not_allowed" }, 405);

  if (pathname === "/portal-email/caps") {
    let body: { recipient?: unknown };
    try {
      body = (await request.json()) as { recipient?: unknown };
    } catch {
      return json({ error: "bad_request" }, 400);
    }
    const recipient = typeof body?.recipient === "string" && /^[0-9a-f]{16,64}$/.test(body.recipient) ? body.recipient : null;
    if (!recipient) return json({ error: "bad_request" }, 400);
    return json(await state.blockConcurrencyWhile(() => countCaps(state, recipient)));
  }

  return json(
    await state.blockConcurrencyWhile(async () => {
      const now = Date.now();
      const stored = await state.storage.get<ClaimRecord>(CLAIM_KEY);
      const live = stored && stored.expiresAtMs > now ? stored : undefined;
      switch (pathname) {
        case "/portal-email/claim":
          if (live) return { result: live.state };
          await state.storage.put<ClaimRecord>(CLAIM_KEY, { state: "pending", expiresAtMs: now + CLAIM_TTL_MS });
          await state.storage.setAlarm(now + CLAIM_TTL_MS + 1000);
          return { result: "claimed" };
        case "/portal-email/status":
          return { result: live ? live.state : "none" };
        case "/portal-email/finish":
          if (live) await state.storage.put<ClaimRecord>(CLAIM_KEY, { state: "sent", expiresAtMs: live.expiresAtMs });
          return { result: "sent" };
        case "/portal-email/release":
          if (state.storage.delete) await state.storage.delete(CLAIM_KEY);
          return { result: "released" };
        default:
          return { error: "not_found" };
      }
    }),
  );
}

async function countCaps(state: RateLimiterState, recipient: string): Promise<{ allowed: boolean; reason?: string }> {
  const now = Date.now();
  const hour = ((await state.storage.get<Stamps>("pe:hour")) ?? []).filter((t) => t > now - HOUR_MS);
  const day = ((await state.storage.get<Stamps>("pe:day")) ?? []).filter((t) => t > now - DAY_MS);
  const rcptKey = `pe:rcpt:${recipient}`;
  const rcpt = ((await state.storage.get<Stamps>(rcptKey)) ?? []).filter((t) => t > now - HOUR_MS);
  if (hour.length >= CAP_HOUR_TOTAL) return { allowed: false, reason: "hour" };
  if (day.length >= CAP_DAY_TOTAL) return { allowed: false, reason: "day" };
  if (rcpt.length >= CAP_HOUR_RECIPIENT) return { allowed: false, reason: "recipient" };
  hour.push(now);
  day.push(now);
  rcpt.push(now);
  await state.storage.put<Stamps>("pe:hour", hour);
  await state.storage.put<Stamps>("pe:day", day);
  await state.storage.put<Stamps>(rcptKey, rcpt);
  await state.storage.setAlarm(now + DAY_MS + 1000);
  return { allowed: true };
}
