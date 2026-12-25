/**
 * Supabase Auth "Send Email" hook receiver for the client portal.
 *
 * Supabase calls this hook instead of sending its own auth emails. This module
 * checks the Standard Webhooks signature, sends only the two approved portal
 * emails (first password and reset password) through the Gmail API as
 * connor@grayyachts.com, and refuses everything else.
 *
 * Off by default. It does nothing unless ALL of these Worker settings exist:
 *   PORTAL_AUTH_EMAIL_HOOK_ENABLED = "on"
 *   PORTAL_AUTH_EMAIL_HOOK_SECRET  = the hook secret Supabase generates (v1,whsec_...)
 *   GMAIL_OAUTH_CLIENT_ID, GMAIL_OAUTH_CLIENT_SECRET, GMAIL_REFRESH_TOKEN_GRAYYACHTS
 * With any of them missing it answers 503 "not_configured" and sends nothing.
 *
 * Logs carry only a fixed event name, the email type and an HTTP status.
 * Never a token, token hash, address, link, secret or message body.
 *
 * Nothing here is wired to Supabase. Turning the hook on in Supabase is a
 * separate production setting that needs Connor's yes.
 */

import { gmailCredsFromEnv, type GmailCreds, type GmailEnvLike } from "@/lib/gmail-send";
import { buildPortalAuthEmail, type PortalEmailKind } from "@/lib/portal/auth-email-templates";
import { duplicateKey, recipientHash, type ClaimState, type EmailGuard } from "@/lib/portal/auth-email-guard-client";

type ClaimStateLike = ClaimState;

export const HOOK_PATH = "/api/portal/auth/send-email-hook";
/** Standard Webhooks recommends a five minute tolerance. */
export const TIMESTAMP_TOLERANCE_SEC = 5 * 60;
/** Largest hook body accepted. Real payloads are a few KB. */
export const MAX_BODY_BYTES = 64 * 1024;
/**
 * Timing, counted from the moment the handler starts. Supabase gives an HTTP
 * hook 5 seconds in total (supabase/auth internal/hooks/hookshttp/hookshttp.go
 * defaultHTTPHookTimeout).
 *
 *  - WORK_CUTOFF_MS 3.2 s: body read, guard calls and both Google calls end by here.
 *  - RECORD_DEADLINE_MS 3.7 s: finish or release (and a cap refund) end by here.
 *  - DUPLICATE_WAIT_UNTIL_MS 3.9 s: a waiting duplicate keeps polling until here,
 *    after the first attempt has recorded its result, then reads the result.
 * So every answer leaves before 4 s, under Supabase's 5 s.
 */
export const WORK_CUTOFF_MS = 3200;
export const RECORD_DEADLINE_MS = 3700;
export const DUPLICATE_WAIT_UNTIL_MS = 3900;
/** Every guard call of a waiting duplicate, including its last status read, ends by here. */
export const DUPLICATE_ANSWER_BY_MS = 3950;
/** Kept back from the work cutoff for answering a duplicate's last status read. */
export const HOOK_DEADLINE_MS = RECORD_DEADLINE_MS;
/** The duplicate check gets at most this long, so it cannot eat the budget. */
export const GUARD_CALL_MAX_MS = 800;
/** Body read may use at most this long, and never past the work cutoff. */
export const BODY_READ_MAX_MS = 1000;
/** How often a duplicate checks whether the first attempt has finished. */
export const DUPLICATE_POLL_MS = 150;
/** No Gmail send is started unless at least this much time is left. */
export const MIN_SEND_TIME_MS = 1500;
export const PORTAL_LINK_ORIGIN = "https://grayyachts.com";

export type HookDeps = {
  env: GmailEnvLike;
  fetchImpl?: typeof fetch;
  nowMs?: () => number;
  /**
   * Duplicate claims and send caps. Required: without it the hook answers
   * 503 not_configured and sends nothing.
   */
  guard?: EmailGuard;
  /** Test hook for waiting between status checks. */
  sleep?: (ms: number) => Promise<void>;
  log?: (line: string) => void;
};

const JSON_HEADERS = { "Content-Type": "application/json", "Cache-Control": "no-store" };

function reply(status: number, body: Record<string, unknown>): Response {
  return new Response(JSON.stringify(body), { status, headers: JSON_HEADERS });
}

function fail(status: number, code: string): Response {
  // Supabase shows the hook's error to the caller of the auth endpoint.
  // Never include details that came from the payload.
  return reply(status, { error: { http_code: status, code } });
}

function readString(env: GmailEnvLike, key: string): string {
  const v = env?.[key];
  return typeof v === "string" ? v.trim() : "";
}

export type HookConfig =
  | { ok: true; secrets: Uint8Array[]; creds: GmailCreds }
  | { ok: false; reason: "disabled" | "missing_secret" | "bad_secret" | "missing_gmail" };

function decodeSecret(part: string): Uint8Array | null {
  let s = part.trim();
  if (s.startsWith("v1,")) s = s.slice(3);
  if (s.startsWith("whsec_")) s = s.slice(6);
  if (!s || !/^[A-Za-z0-9+/]+={0,2}$/.test(s)) return null;
  try {
    const bin = atob(s);
    if (bin.length < 16) return null;
    const out = new Uint8Array(bin.length);
    for (let i = 0; i < bin.length; i++) out[i] = bin.charCodeAt(i);
    return out;
  } catch {
    return null;
  }
}

/** Off unless explicitly enabled and fully configured. */
export function hookConfigFromEnv(env: GmailEnvLike): HookConfig {
  if (readString(env, "PORTAL_AUTH_EMAIL_HOOK_ENABLED") !== "on") return { ok: false, reason: "disabled" };
  const raw = readString(env, "PORTAL_AUTH_EMAIL_HOOK_SECRET");
  if (!raw) return { ok: false, reason: "missing_secret" };
  // Supabase allows several secrets separated by "|" during rotation.
  const secrets = raw.split("|").map(decodeSecret);
  if (!secrets.length || secrets.some((s) => s === null)) return { ok: false, reason: "bad_secret" };
  const creds = gmailCredsFromEnv(env);
  if (!creds) return { ok: false, reason: "missing_gmail" };
  return { ok: true, secrets: secrets as Uint8Array[], creds };
}

function timingSafeEqual(a: Uint8Array, b: Uint8Array): boolean {
  if (a.length !== b.length) return false;
  let diff = 0;
  for (let i = 0; i < a.length; i++) diff |= a[i] ^ b[i];
  return diff === 0;
}

function fromBase64(s: string): Uint8Array | null {
  try {
    const bin = atob(s);
    const out = new Uint8Array(bin.length);
    for (let i = 0; i < bin.length; i++) out[i] = bin.charCodeAt(i);
    return out;
  } catch {
    return null;
  }
}

async function hmac(secret: Uint8Array, message: string): Promise<Uint8Array> {
  const key = await crypto.subtle.importKey("raw", secret as BufferSource, { name: "HMAC", hash: "SHA-256" }, false, ["sign"]);
  return new Uint8Array(await crypto.subtle.sign("HMAC", key, new TextEncoder().encode(message)));
}

export type SignatureCheck = { ok: true } | { ok: false; reason: "missing_headers" | "bad_timestamp" | "old_timestamp" | "bad_signature" };

/** Verify Standard Webhooks headers over the exact raw body. */
export async function verifyStandardWebhook(
  headers: Headers,
  rawBody: string,
  secrets: Uint8Array[],
  nowMs: number,
): Promise<SignatureCheck> {
  const id = headers.get("webhook-id");
  const ts = headers.get("webhook-timestamp");
  const sig = headers.get("webhook-signature");
  if (!id || !ts || !sig) return { ok: false, reason: "missing_headers" };
  if (id.length > 256 || !/^[0-9]{1,12}$/.test(ts)) return { ok: false, reason: "bad_timestamp" };
  const tsNum = Number(ts);
  if (Math.abs(Math.floor(nowMs / 1000) - tsNum) > TIMESTAMP_TOLERANCE_SEC) return { ok: false, reason: "old_timestamp" };
  const candidates: Uint8Array[] = [];
  for (const part of sig.split(" ")) {
    const [version, value] = part.split(",");
    if (version !== "v1" || !value) continue;
    const bytes = fromBase64(value);
    if (bytes && bytes.length === 32) candidates.push(bytes);
  }
  if (!candidates.length) return { ok: false, reason: "bad_signature" };
  const message = `${id}.${ts}.${rawBody}`;
  let matched = false;
  for (const secret of secrets) {
    const expected = await hmac(secret, message);
    for (const c of candidates) {
      // No early exit, so timing does not reveal which candidate matched.
      if (timingSafeEqual(expected, c)) matched = true;
    }
  }
  return matched ? { ok: true } : { ok: false, reason: "bad_signature" };
}

const ADDRESS = /^[A-Za-z0-9.!#$%&'*+/=?^_`{|}~-]+@[A-Za-z0-9-]+(\.[A-Za-z0-9-]+)+$/;
const TOKEN_HASH = /^[A-Za-z0-9_-]{16,256}$/;

type Payload = {
  user?: {
    email?: unknown;
    user_metadata?: Record<string, unknown> | null;
    last_sign_in_at?: unknown;
    app_metadata?: Record<string, unknown> | null;
  };
  email_data?: { email_action_type?: unknown; token_hash?: unknown };
};

/** Optional app_metadata marker for a later, more exact welcome rule (see plan). */
export const FIRST_PASSWORD_MARKER = "portal_first_password_pending";

/**
 * Which wording a recovery email gets.
 *
 * Command Center creates client accounts with the admin createUser call and
 * email_confirm true, so a first password email arrives as a recovery.
 * The hook's user JSON never says whether a password exists: supabase/auth
 * models.User marks the password hash json:"-" (models/user.go:33). Admin
 * createUser without a password even stores a random one (api/admin.go:459-465),
 * so "has a password" would be true for new clients anyway.
 *
 * last_sign_in_at is in the JSON (models/user.go:62) and is set whenever a
 * session is issued (models/refresh_token.go:205), including when a link is
 * opened. So: recovery + no last_sign_in_at means the person has never signed
 * in, and gets the welcome wording. It is reliable for the first email. It is
 * not exact afterwards: a new client who opened the first link but never set a
 * password, then asks for a new link, gets the reset wording, which still works.
 * If app_metadata carries portal_first_password_pending, that marker decides.
 */
export function recoveryWording(user: Payload["user"]): PortalEmailKind {
  const marker = user?.app_metadata?.[FIRST_PASSWORD_MARKER];
  if (typeof marker === "boolean") return marker ? "invite" : "recovery";
  const last = user?.last_sign_in_at;
  const neverSignedIn = last === undefined || last === null || last === "";
  return neverSignedIn ? "invite" : "recovery";
}

/** Email types this hook sends. Everything else is refused. */
export function kindForAction(action: string): { kind: PortalEmailKind; linkType: "invite" | "recovery" } | null {
  if (action === "invite") return { kind: "invite", linkType: "invite" };
  if (action === "recovery") return { kind: "recovery", linkType: "recovery" };
  return null;
}

export function firstNameOf(meta: Record<string, unknown> | null | undefined): string | null {
  if (!meta) return null;
  const pick = (v: unknown) => (typeof v === "string" ? v.trim() : "");
  const direct = pick(meta.first_name);
  const full = pick(meta.full_name) || pick(meta.name);
  const first = direct || full.split(/\s+/)[0] || "";
  // One word of letters, apostrophes and hyphens only; otherwise "Hi there,".
  if (!first || first.length > 40 || !/^[\p{L}][\p{L}'’-]*$/u.test(first)) return null;
  return first;
}

export function portalLink(tokenHash: string, linkType: "invite" | "recovery"): string {
  return `${PORTAL_LINK_ORIGIN}/auth/callback?next=%2Freset-password&token_hash=${encodeURIComponent(tokenHash)}&type=${linkType}`;
}

// ---------------------------------------------------------------------------
// Gmail send (client recipients). src/lib/gmail-send.ts only sends to the owner
// address, so this is a separate, narrow sender with the same credential.
// ---------------------------------------------------------------------------

function b64utf8(text: string): string {
  const bytes = new TextEncoder().encode(text);
  let bin = "";
  for (let i = 0; i < bytes.length; i += 0x8000) bin += String.fromCharCode(...bytes.subarray(i, i + 0x8000));
  return btoa(bin);
}

function wrap76(b64: string): string {
  return b64.match(/.{1,76}/g)?.join("\r\n") ?? "";
}

function headerWord(value: string): string {
  const clean = value.replace(/[\r\n\0\u0085\u2028\u2029]+/g, " ").trim();
  return /^[\x20-\x7E]*$/.test(clean) ? clean : `=?UTF-8?B?${b64utf8(clean)}?=`;
}

export function buildClientMime(to: string, subject: string, text: string, html: string): string {
  if (to.length > 254 || !ADDRESS.test(to)) throw new Error("bad_recipient");
  const boundary = `=_GYPA_${crypto.randomUUID()}`;
  return [
    `From: ${headerWord("Gray Yachts")} <connor@grayyachts.com>`,
    `To: ${to}`,
    "Reply-To: connor@grayyachts.com",
    `Subject: ${headerWord(subject)}`,
    "MIME-Version: 1.0",
    `Content-Type: multipart/alternative; boundary="${boundary}"`,
    "",
    `--${boundary}`,
    'Content-Type: text/plain; charset="UTF-8"',
    "Content-Transfer-Encoding: base64",
    "",
    wrap76(b64utf8(text)),
    `--${boundary}`,
    'Content-Type: text/html; charset="UTF-8"',
    "Content-Transfer-Encoding: base64",
    "",
    wrap76(b64utf8(html)),
    `--${boundary}--`,
    "",
  ].join("\r\n");
}

export type SendOutcome =
  | { ok: true }
  /** Nothing was sent: failure before the send request, or Gmail answered with an error. */
  | { ok: false; kind: "not_sent"; status: number | "timeout" | "network" | "no_time" }
  /** The send request was started and the outcome is unknown (timeout or dropped connection). */
  | { ok: false; kind: "unknown"; status: "timeout" | "network" };

function errKind(e: unknown): "timeout" | "network" {
  const name = e instanceof Error ? e.name : "";
  return name === "TimeoutError" || name === "AbortError" ? "timeout" : "network";
}

/**
 * Refresh the access token, then send. Every call is limited by the time left
 * before `deadlineMs`. The send is not started unless MIN_SEND_TIME_MS remains.
 */
export async function sendViaGmail(
  creds: GmailCreds,
  mime: string,
  fetchImpl: typeof fetch,
  deadlineMs: number,
  nowMs: () => number = Date.now,
): Promise<SendOutcome> {
  let token: string;
  try {
    const left = deadlineMs - nowMs();
    if (left < MIN_SEND_TIME_MS) return { ok: false, kind: "not_sent", status: "no_time" };
    const tokenRes = await fetchImpl("https://oauth2.googleapis.com/token", {
      method: "POST",
      headers: { "Content-Type": "application/x-www-form-urlencoded" },
      body: new URLSearchParams({
        client_id: creds.clientId,
        client_secret: creds.clientSecret,
        refresh_token: creds.refreshToken,
        grant_type: "refresh_token",
      }).toString(),
      signal: AbortSignal.timeout(Math.max(1, Math.floor(left))),
    });
    if (!tokenRes.ok) return { ok: false, kind: "not_sent", status: tokenRes.status };
    const tok = (await tokenRes.json().catch(() => null)) as { access_token?: string } | null;
    if (!tok?.access_token) return { ok: false, kind: "not_sent", status: tokenRes.status };
    token = tok.access_token;
  } catch (e) {
    return { ok: false, kind: "not_sent", status: errKind(e) };
  }

  const left = deadlineMs - nowMs();
  if (left < MIN_SEND_TIME_MS) return { ok: false, kind: "not_sent", status: "no_time" };
  const raw = b64utf8(mime).replace(/\+/g, "-").replace(/\//g, "_").replace(/=+$/, "");
  let sendRes: Response;
  try {
    sendRes = await fetchImpl("https://gmail.googleapis.com/gmail/v1/users/me/messages/send", {
      method: "POST",
      headers: { Authorization: `Bearer ${token}`, "Content-Type": "application/json" },
      body: JSON.stringify({ raw }),
      signal: AbortSignal.timeout(Math.max(1, Math.floor(left))),
    });
  } catch (e) {
    // Started, outcome unknown: Gmail may have accepted it.
    return { ok: false, kind: "unknown", status: errKind(e) };
  }
  if (!sendRes.ok) return { ok: false, kind: "not_sent", status: sendRes.status };
  return { ok: true };
}

export type BodyRead = { ok: true; text: string } | { ok: false; timedOut?: boolean };

/** Check Content-Length first, then stop reading as soon as the cap is passed. */
export async function readBodyCapped(request: Request, maxBytes: number, timeoutMs?: number): Promise<BodyRead> {
  const declared = request.headers.get("content-length");
  if (declared !== null && /^[0-9]+$/.test(declared.trim()) && Number(declared) > maxBytes) return { ok: false };
  if (!request.body) return { ok: true, text: "" };
  const reader = request.body.getReader();
  const chunks: Uint8Array[] = [];
  let total = 0;
  const until = timeoutMs === undefined ? null : Date.now() + Math.max(0, timeoutMs);
  for (;;) {
    let step: ReadableStreamReadResult<Uint8Array>;
    if (until === null) step = await reader.read();
    else {
      const r = await withTimeout(reader.read(), until - Date.now());
      if (r === "timeout") {
        await reader.cancel().catch(() => undefined);
        return { ok: false, timedOut: true } as BodyRead;
      }
      step = r;
    }
    const { done, value } = step;
    if (done) break;
    if (value) {
      total += value.byteLength;
      if (total > maxBytes) {
        await reader.cancel().catch(() => undefined);
        return { ok: false };
      }
      chunks.push(value);
    }
  }
  const all = new Uint8Array(total);
  let offset = 0;
  for (const c of chunks) {
    all.set(c, offset);
    offset += c.byteLength;
  }
  return { ok: true, text: new TextDecoder().decode(all) };
}

function withTimeout<T>(p: Promise<T>, ms: number): Promise<T | "timeout"> {
  return new Promise((resolve, reject) => {
    const t = setTimeout(() => resolve("timeout"), Math.max(0, ms));
    p.then(
      (v) => {
        clearTimeout(t);
        resolve(v);
      },
      (e) => {
        clearTimeout(t);
        reject(e);
      },
    );
  });
}

// ---------------------------------------------------------------------------
// Handler
// ---------------------------------------------------------------------------

export async function handleSendEmailHook(request: Request, deps: HookDeps): Promise<Response> {
  const log = deps.log ?? ((line: string) => console.log(line));
  const now = deps.nowMs ?? Date.now;
  const startedAt = now();
  const workCutoff = startedAt + WORK_CUTOFF_MS;
  const recordDeadline = startedAt + RECORD_DEADLINE_MS;
  const waitUntil = startedAt + DUPLICATE_WAIT_UNTIL_MS;
  const duplicateAnswerBy = startedAt + DUPLICATE_ANSWER_BY_MS;
  /** Time a guard call may take: what is left before `until`, at most 800 ms. */
  const guardTime = (until: number) => Math.max(1, Math.min(GUARD_CALL_MAX_MS, until - now()));

  if (request.method !== "POST") return fail(405, "method_not_allowed");

  const config = hookConfigFromEnv(deps.env);
  if (!config.ok) {
    log(`[portal-auth-email] refused: ${config.reason}`);
    return fail(503, "not_configured");
  }

  const body = await readBodyCapped(request, MAX_BODY_BYTES, Math.min(BODY_READ_MAX_MS, workCutoff - now()));
  if (!body.ok) return body.timedOut ? fail(408, "body_timeout") : fail(413, "too_large");
  const rawBody = body.text;

  const sig = await verifyStandardWebhook(request.headers, rawBody, config.secrets, now());
  if (!sig.ok) {
    log(`[portal-auth-email] rejected: ${sig.reason}`);
    return fail(401, "invalid_signature");
  }

  let payload: Payload;
  try {
    payload = JSON.parse(rawBody) as Payload;
  } catch {
    return fail(400, "bad_payload");
  }

  const action = typeof payload?.email_data?.email_action_type === "string" ? payload.email_data.email_action_type : "";
  const mapped = kindForAction(action);
  if (!mapped) {
    // Unused types (magic link, signup, email change, reauthentication,
    // notifications) are never sent. Answering with an error makes Supabase
    // roll back the new token, so no usable code is left behind.
    log(`[portal-auth-email] refused type: ${/^[a-z_]{1,40}$/.test(action) ? action : "unknown"}`);
    return fail(422, "email_type_not_supported");
  }

  // Recipient comes only from the signed payload.
  const to = typeof payload.user?.email === "string" ? payload.user.email.trim() : "";
  if (!to || to.length > 254 || !ADDRESS.test(to)) return fail(400, "bad_recipient");

  const tokenHash = typeof payload.email_data?.token_hash === "string" ? payload.email_data.token_hash : "";
  if (!TOKEN_HASH.test(tokenHash)) return fail(400, "bad_token_hash");

  // Duplicate claim and caps need the guard. Missing guard means not configured.
  const guard = deps.guard;
  if (!guard) {
    log("[portal-auth-email] refused: missing_guard");
    return fail(503, "not_configured");
  }

  const key = await duplicateKey(tokenHash, mapped.linkType);
  let claim = await guard.claim(key, guardTime(workCutoff));
  if (claim === "unavailable") {
    log(`[portal-auth-email] refused: guard_unavailable ${mapped.linkType}`);
    return fail(503, "guard_unavailable");
  }
  if (claim === "sent") {
    log(`[portal-auth-email] duplicate ignored: ${mapped.linkType}`);
    return reply(200, {});
  }
  if (claim === "pending") {
    // The first attempt for this email is still running (for example Supabase
    // dropped the connection and retried). Its Google work ends by its own
    // 3.2 s cutoff and its result is recorded by 3.7 s. Keep waiting until
    // 3.9 s from our start, then answer with that recorded result:
    // sent or send timeout gives 200, definite failure gives 500.
    const sleep = deps.sleep ?? ((ms: number) => new Promise<void>((r) => setTimeout(r, ms)));
    let last: ClaimStateLike = "pending";
    for (;;) {
      const leftToWait = waitUntil - now();
      if (leftToWait <= 0) break;
      await sleep(Math.min(DUPLICATE_POLL_MS, leftToWait));
      const st = await guard.status(key, guardTime(duplicateAnswerBy));
      if (st === "unavailable") {
        // Another attempt holds or held this claim. Its result cannot be read, so
        // answer 200 and never send: if it sent, a 503 would roll the token back
        // and kill the delivered link. If it failed, no email went out and the
        // person can ask for a new link.
        log(`[portal-auth-email][ALERT] duplicate: outcome unknown, status unreadable ${mapped.linkType}`);
        return reply(200, {});
      }
      last = st;
      if (st !== "pending") break;
    }
    if (last === "sent") {
      log(`[portal-auth-email] duplicate ignored: ${mapped.linkType}`);
      return reply(200, {});
    }
    if (last === "failed") {
      // The first attempt failed for certain. Report that, so Supabase rolls the token back.
      log(`[portal-auth-email] duplicate: first attempt failed ${mapped.linkType}`);
      return fail(500, "send_failed");
    }
    if (last === "none") {
      // The claim expired. Treat this as a new attempt.
      claim = await guard.claim(key, guardTime(duplicateAnswerBy));
      if (claim === "unavailable") {
        // Same as an unreadable status: another attempt was seen for this email,
        // so answer 200 and never send.
        log(`[portal-auth-email][ALERT] duplicate: outcome unknown, claim unreadable ${mapped.linkType}`);
        return reply(200, {});
      }
      if (claim !== "claimed") {
        log(`[portal-auth-email] duplicate ignored: ${mapped.linkType}`);
        return reply(200, {});
      }
    } else {
      // Still pending: the first attempt never recorded a result (for example it
      // crashed). Unknown, so answer 200 and keep the token valid.
      log(`[portal-auth-email][ALERT] duplicate: first attempt left no result ${mapped.linkType}`);
      return reply(200, {});
    }
  }

  // We hold the claim. Caps next; if they cannot be read, do not send.
  const rcpt = await recipientHash(to);
  // Count by what the email is, from the signed payload: welcome (an invite, or
  // a recovery with the welcome wording because the client never signed in) or
  // reset. Each class has its own share of the caps.
  const wording: PortalEmailKind = mapped.linkType === "recovery" ? recoveryWording(payload.user) : "invite";
  const emailClass = wording === "invite" ? "welcome" : "reset";
  const caps = await guard.countCaps(rcpt, emailClass, guardTime(workCutoff));
  if (caps === "unavailable" || !caps.allowed) {
    await guard.release(key, guardTime(recordDeadline));
    const why = caps === "unavailable" ? "caps_unavailable" : "cap_reached";
    log(`[portal-auth-email] refused: ${why} ${emailClass} (${mapped.linkType})`);
    return fail(503, caps === "unavailable" ? "guard_unavailable" : "cap_reached");
  }
  const slotId = caps.id;

  const link = portalLink(tokenHash, mapped.linkType);
  const email = buildPortalAuthEmail(wording, firstNameOf(payload.user?.user_metadata), link);
  let mime: string;
  try {
    mime = buildClientMime(to, email.subject, email.text, email.html);
  } catch {
    if (slotId) await guard.refund(rcpt, slotId, guardTime(recordDeadline));
    await guard.release(key, guardTime(recordDeadline));
    return fail(400, "bad_recipient");
  }

  const outcome = await sendViaGmail(config.creds, mime, deps.fetchImpl ?? fetch, workCutoff, now);
  if (!outcome.ok && outcome.kind === "not_sent") {
    // Definite failure: record it so a waiting duplicate answers 500, give the cap
    // slot back, and let a later retry send. 500 makes Supabase roll the token back.
    if (slotId) await guard.refund(rcpt, slotId, guardTime(recordDeadline));
    await guard.release(key, guardTime(recordDeadline));
    log(`[portal-auth-email] send failed: ${mapped.linkType} ${outcome.status}`);
    return fail(500, "send_failed");
  }
  // Sent, or send started with unknown outcome: keep the claim and the cap slot.
  await guard.finish(key, guardTime(recordDeadline));
  if (!outcome.ok) {
    log(`[portal-auth-email] send outcome unknown: ${mapped.linkType} ${outcome.status}`);
    return reply(200, {});
  }
  log(`[portal-auth-email] sent: ${wording === "invite" ? "welcome" : "reset"} (${mapped.linkType})`);
  return reply(200, {});
}
