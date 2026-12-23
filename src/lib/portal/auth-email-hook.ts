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

export const HOOK_PATH = "/api/portal/auth/send-email-hook";
/** Standard Webhooks recommends a five minute tolerance. */
export const TIMESTAMP_TOLERANCE_SEC = 5 * 60;
/** Largest hook body accepted. Real payloads are a few KB. */
export const MAX_BODY_BYTES = 64 * 1024;
/** Whole hook budget stays under Supabase's 5 second HTTP hook budget. */
export const GOOGLE_TIMEOUT_MS = 3500;
export const PORTAL_LINK_ORIGIN = "https://grayyachts.com";

export type HookDeps = {
  env: GmailEnvLike;
  fetchImpl?: typeof fetch;
  nowMs?: () => number;
  /** Returns true when this webhook id was already handled (replay or retry). */
  seenBefore?: (webhookId: string) => Promise<boolean>;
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
  user?: { email?: unknown; user_metadata?: Record<string, unknown> | null };
  email_data?: { email_action_type?: unknown; token_hash?: unknown };
};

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
  // Letters, spaces, apostrophes and periods only; otherwise fall back to "Hi there,".
  if (!first || first.length > 40 || !/^[\p{L}][\p{L} .'’-]*$/u.test(first)) return null;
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

export type SendOutcome = { ok: true } | { ok: false; status: number | "timeout" | "network" };

export async function sendViaGmail(creds: GmailCreds, mime: string, fetchImpl: typeof fetch): Promise<SendOutcome> {
  try {
    const tokenRes = await fetchImpl("https://oauth2.googleapis.com/token", {
      method: "POST",
      headers: { "Content-Type": "application/x-www-form-urlencoded" },
      body: new URLSearchParams({
        client_id: creds.clientId,
        client_secret: creds.clientSecret,
        refresh_token: creds.refreshToken,
        grant_type: "refresh_token",
      }).toString(),
      signal: AbortSignal.timeout(GOOGLE_TIMEOUT_MS),
    });
    if (!tokenRes.ok) return { ok: false, status: tokenRes.status };
    const tok = (await tokenRes.json().catch(() => null)) as { access_token?: string } | null;
    if (!tok?.access_token) return { ok: false, status: tokenRes.status };
    const raw = b64utf8(mime).replace(/\+/g, "-").replace(/\//g, "_").replace(/=+$/, "");
    const sendRes = await fetchImpl("https://gmail.googleapis.com/gmail/v1/users/me/messages/send", {
      method: "POST",
      headers: { Authorization: `Bearer ${tok.access_token}`, "Content-Type": "application/json" },
      body: JSON.stringify({ raw }),
      signal: AbortSignal.timeout(GOOGLE_TIMEOUT_MS),
    });
    if (!sendRes.ok) return { ok: false, status: sendRes.status };
    return { ok: true };
  } catch (e) {
    const name = e instanceof Error ? e.name : "";
    return { ok: false, status: name === "TimeoutError" || name === "AbortError" ? "timeout" : "network" };
  }
}

// ---------------------------------------------------------------------------
// Handler
// ---------------------------------------------------------------------------

export async function handleSendEmailHook(request: Request, deps: HookDeps): Promise<Response> {
  const log = deps.log ?? ((line: string) => console.log(line));
  const now = deps.nowMs ?? Date.now;

  if (request.method !== "POST") return fail(405, "method_not_allowed");

  const config = hookConfigFromEnv(deps.env);
  if (!config.ok) {
    log(`[portal-auth-email] refused: ${config.reason}`);
    return fail(503, "not_configured");
  }

  const rawBody = await request.text();
  if (new TextEncoder().encode(rawBody).length > MAX_BODY_BYTES) return fail(413, "too_large");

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

  const webhookId = request.headers.get("webhook-id") ?? "";
  if (deps.seenBefore) {
    let seen = false;
    try {
      seen = await deps.seenBefore(webhookId);
    } catch {
      seen = false; // duplicate guard unavailable: still deliver, Supabase does not retry other errors
    }
    if (seen) {
      log(`[portal-auth-email] duplicate ignored: ${mapped.linkType}`);
      return reply(200, {});
    }
  }

  const link = portalLink(tokenHash, mapped.linkType);
  const email = buildPortalAuthEmail(mapped.kind, firstNameOf(payload.user?.user_metadata), link);
  let mime: string;
  try {
    mime = buildClientMime(to, email.subject, email.text, email.html);
  } catch {
    return fail(400, "bad_recipient");
  }

  const outcome = await sendViaGmail(config.creds, mime, deps.fetchImpl ?? fetch);
  if (!outcome.ok) {
    // Status only. 500 is not retried by Supabase, so no duplicate from retries.
    log(`[portal-auth-email] send failed: ${mapped.linkType} ${outcome.status}`);
    return fail(500, "send_failed");
  }
  log(`[portal-auth-email] sent: ${mapped.linkType}`);
  return reply(200, {});
}
