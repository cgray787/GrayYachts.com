/**
 * Internal alert mail via the connor@grayyachts.com Gmail login.
 *
 * Every alert in this repo goes to Connor and nobody else, so the recipient is
 * an allowlist of exactly one address rather than a parameter we trust. The
 * Gmail API has no scheduling and no idempotency key, so callers that needed
 * either keep using their own provider.
 *
 * Credentials are a client ID/secret plus a long-lived refresh token, bound as
 * Worker secrets. Access tokens are cached in module memory for the life of the
 * isolate; nothing is persisted. Errors carry the HTTP status and never the
 * secrets — see `redact`.
 */

export const OWNER_ADDRESS = "connor@grayyachts.com";

const TOKEN_URL = "https://oauth2.googleapis.com/token";
const SEND_URL = "https://gmail.googleapis.com/gmail/v1/users/me/messages/send";

/** Refresh this long before the token actually expires. */
const EXPIRY_HEADROOM_MS = 60_000;

export type GmailCreds = {
  clientId: string;
  clientSecret: string;
  refreshToken: string;
};

export type GmailAttachment = {
  filename: string;
  contentType: string;
  /** Already base64; re-wrapped to 76 columns here. */
  base64: string;
};

export type OwnerMail = {
  /** Display name only. The address is always the owner address. */
  fromName: string;
  subject: string;
  text?: string;
  html?: string;
  replyTo?: string;
  /** Must be the owner address when given; defaults to it. */
  to?: string;
  attachments?: GmailAttachment[];
};

/** Carries the provider status so callers can log or report it. */
export class GmailSendError extends Error {
  readonly status?: number;
  constructor(message: string, status?: number) {
    super(message);
    this.name = "GmailSendError";
    this.status = status;
  }
}

/**
 * Structurally matches both `process.env` (Next routes) and the Worker env
 * bindings object (newsletter paths).
 */
export type GmailEnvLike = { readonly [key: string]: unknown } | null | undefined;

/** All three secrets or nothing: a partial set cannot send. */
export function gmailCredsFromEnv(env: GmailEnvLike): GmailCreds | null {
  const read = (value: unknown) => (typeof value === "string" ? value.trim() : "");
  const clientId = read(env?.GMAIL_OAUTH_CLIENT_ID);
  const clientSecret = read(env?.GMAIL_OAUTH_CLIENT_SECRET);
  const refreshToken = read(env?.GMAIL_REFRESH_TOKEN_GRAYYACHTS);
  if (!clientId || !clientSecret || !refreshToken) return null;
  return { clientId, clientSecret, refreshToken };
}

/**
 * Connor's one-email rule (2026-12-12): connor@grayyachts.com may receive
 * exactly one automated email — the VPS leads handoff alert, which this repo
 * never sends. Every alert here (inquiry, valuation, booking, newsletter
 * review/stall) goes through `sendOwnerMail`, so it is suppressed by default
 * at that single choke point. Set the Worker var/secret `GY_OWNER_EMAIL=on`
 * to turn real sending back on. Read the same way `gmailCredsFromEnv` reads
 * its secrets, so it works from both `process.env` (Next routes) and a
 * Worker env bindings object (newsletter paths).
 */
export function ownerEmailEnabled(env: GmailEnvLike = process.env): boolean {
  const value = env?.GY_OWNER_EMAIL;
  return typeof value === "string" && value.trim() === "on";
}

/**
 * The "lead not saved" / "not released" alert from /api/valuation. It is a
 * failure alert, not a new-lead alert, so Connor's inbox rule does not cover it
 * and it stays off until he says yes. Only exactly `on` enables it: missing,
 * "off" or anything else is off.
 */
export function leadSaveFailureAlertEnabled(env: GmailEnvLike = process.env): boolean {
  return env?.LEAD_SAVE_FAILURE_ALERT === "on";
}

/**
 * Display name out of a configured From value, so `NEWSLETTER_FROM` can stay a
 * full "Name <address>" string while the address itself is fixed.
 */
export function fromNameOf(value: string | undefined | null, fallback = "Gray Yachts"): string {
  const name = String(value ?? "").replace(/<[^>]*>/g, "").replace(/["]/g, "").trim();
  return name || fallback;
}

/**
 * Strip anything that could start a new header line: CR, LF, NUL and the three
 * Unicode line separators src/lib/booking/validate.ts also removes.
 */
function sanitizeHeader(value: string): string {
  return value
    .replace(/[\r\n\0\u0085\u2028\u2029]+/g, " ")
    .replace(/\s+/g, " ")
    .trim();
}

function base64Utf8(text: string): string {
  const bytes = new TextEncoder().encode(text);
  let binary = "";
  for (let i = 0; i < bytes.length; i += 0x8000) {
    binary += String.fromCharCode(...bytes.subarray(i, i + 0x8000));
  }
  return btoa(binary);
}

/** Base64 bodies are wrapped at 76 columns per RFC 2045. */
function wrap76(base64: string): string {
  return base64.match(/.{1,76}/g)?.join("\r\n") ?? "";
}

const ASCII_PRINTABLE = /^[\x20-\x7E]*$/;

/**
 * RFC 2047 encoded-words for non-ASCII header text, chunked so no single word
 * exceeds the 75-character limit. Chunking is on code points, so a multi-byte
 * character is never split across words.
 */
function encodeHeaderText(value: string): string {
  const clean = sanitizeHeader(value);
  if (ASCII_PRINTABLE.test(clean)) return clean;
  const words: string[] = [];
  let chunk = "";
  const flush = () => {
    if (chunk) words.push(`=?UTF-8?B?${base64Utf8(chunk)}?=`);
    chunk = "";
  };
  for (const char of clean) {
    // 30 UTF-8 bytes encode to 40 base64 characters, keeping each word under 75.
    if (new TextEncoder().encode(chunk + char).length > 30) flush();
    chunk += char;
  }
  flush();
  return words.join("\r\n ");
}

const ADDRESS = /^[^\s@<>,;:"()[\]\\]+@[^\s@<>,;:"()[\]\\]+\.[^\s@<>,;:"()[\]\\]+$/;

/** Whether `value` can be used as an address header, e.g. Reply-To. */
export function isSingleAddress(value: string): boolean {
  const clean = sanitizeHeader(value);
  return clean.length <= 254 && ADDRESS.test(clean);
}

/** A single, syntactically plain address — no groups, no display name, no list. */
function singleAddress(value: string, label: string): string {
  const clean = sanitizeHeader(value);
  if (!isSingleAddress(clean)) {
    throw new GmailSendError(`Gmail ${label} is not a single valid address`);
  }
  return clean;
}

function fromHeader(fromName: string): string {
  const name = encodeHeaderText(fromName);
  // A bare display name is only legal unquoted when it has no specials.
  const display = ASCII_PRINTABLE.test(name) && /[(),:;<>@[\\\]"]/.test(name)
    ? `"${name.replace(/(["\\])/g, "\\$1")}"`
    : name;
  return display ? `${display} <${OWNER_ADDRESS}>` : OWNER_ADDRESS;
}

type Entity = { headers: string[]; body: string };

function serialize(entity: Entity): string {
  return `${entity.headers.join("\r\n")}\r\n\r\n${entity.body}`;
}

function multipart(subtype: string, parts: Entity[]): Entity {
  // `=_` cannot occur inside base64 or our headers, so the delimiter is safe.
  const boundary = `=_GY_${crypto.randomUUID()}`;
  return {
    headers: [`Content-Type: multipart/${subtype}; boundary="${boundary}"`],
    body:
      parts.map((part) => `--${boundary}\r\n${serialize(part)}\r\n`).join("") +
      `--${boundary}--\r\n`,
  };
}

function textEntity(mime: string, body: string): Entity {
  return {
    headers: [`Content-Type: ${mime}; charset="UTF-8"`, "Content-Transfer-Encoding: base64"],
    body: wrap76(base64Utf8(body)),
  };
}

function attachmentEntity(attachment: GmailAttachment): Entity {
  const base64 = attachment.base64.replace(/\s+/g, "");
  if (!base64 || !/^[A-Za-z0-9+/]+={0,2}$/.test(base64)) {
    throw new GmailSendError("Gmail attachment content is not base64");
  }
  const filename = encodeHeaderText(attachment.filename) || "attachment";
  const contentType = sanitizeHeader(attachment.contentType) || "application/octet-stream";
  return {
    headers: [
      `Content-Type: ${contentType}; name="${filename}"`,
      "Content-Transfer-Encoding: base64",
      `Content-Disposition: attachment; filename="${filename}"`,
    ],
    body: wrap76(base64),
  };
}

/** The RFC 5322 message, ready for base64url. */
export function buildMime(mail: OwnerMail): string {
  const to = singleAddress(mail.to ?? OWNER_ADDRESS, "recipient");
  if (to.toLowerCase() !== OWNER_ADDRESS) {
    // Internal alerts only. A lead address must never reach this function.
    throw new GmailSendError(`Gmail recipient ${to} is not the owner address`);
  }

  const bodies: Entity[] = [];
  if (mail.text) bodies.push(textEntity("text/plain", mail.text));
  if (mail.html) bodies.push(textEntity("text/html", mail.html));
  if (!bodies.length) throw new GmailSendError("Gmail message has no text or html body");

  let root = bodies.length > 1 ? multipart("alternative", bodies) : bodies[0];
  const attachments = mail.attachments ?? [];
  if (attachments.length) {
    root = multipart("mixed", [root, ...attachments.map(attachmentEntity)]);
  }

  const headers = [
    `From: ${fromHeader(mail.fromName)}`,
    `To: ${to}`,
    ...(mail.replyTo ? [`Reply-To: ${singleAddress(mail.replyTo, "reply-to")}`] : []),
    `Subject: ${encodeHeaderText(mail.subject)}`,
    "MIME-Version: 1.0",
    ...root.headers,
  ];
  return serialize({ headers, body: root.body });
}

function base64Url(mime: string): string {
  return btoa(mime).replace(/\+/g, "-").replace(/\//g, "_").replace(/=+$/, "");
}

/** Never let a secret reach a log or an error message. */
function redact(message: string, creds: GmailCreds, accessToken?: string): string {
  let out = message;
  for (const secret of [creds.clientSecret, creds.refreshToken, accessToken]) {
    if (secret) out = out.split(secret).join("[redacted]");
  }
  return out;
}

const tokenCache = new Map<string, { token: string; expiresAt: number }>();

/** Exported for tests; the cache is per-isolate and holds nothing durable. */
export function resetGmailTokenCache(): void {
  tokenCache.clear();
}

async function accessToken(
  creds: GmailCreds,
  fetchImpl: typeof fetch,
  forceRefresh: boolean,
): Promise<string> {
  const cacheKey = `${creds.clientId}\u0000${creds.refreshToken}`;
  const cached = tokenCache.get(cacheKey);
  if (cached && !forceRefresh && cached.expiresAt > Date.now()) return cached.token;
  tokenCache.delete(cacheKey);

  const response = await fetchImpl(TOKEN_URL, {
    method: "POST",
    headers: { "Content-Type": "application/x-www-form-urlencoded" },
    body: new URLSearchParams({
      client_id: creds.clientId,
      client_secret: creds.clientSecret,
      refresh_token: creds.refreshToken,
      grant_type: "refresh_token",
    }).toString(),
    signal: AbortSignal.timeout(20000),
  });
  // Status only: the response body echoes the client_id and can name the token.
  if (!response.ok) {
    throw new GmailSendError(`Gmail token refresh failed (${response.status})`, response.status);
  }
  const data = (await response.json().catch(() => null)) as
    | { access_token?: string; expires_in?: number }
    | null;
  if (!data?.access_token) throw new GmailSendError("Gmail token refresh returned no access token");

  const lifetime = typeof data.expires_in === "number" ? data.expires_in * 1000 : 3_600_000;
  tokenCache.set(cacheKey, {
    token: data.access_token,
    expiresAt: Date.now() + Math.max(0, lifetime - EXPIRY_HEADROOM_MS),
  });
  return data.access_token;
}

/**
 * Send one alert to the owner address. Resolves with the Gmail message id;
 * throws `GmailSendError` on any failure, with the status and no secrets.
 *
 * Suppressed by default (Connor's one-email rule, 2026-12-12): unless
 * `ownerEmailEnabled(env)` is true, this never reaches `oauth2.googleapis.com`
 * or the Gmail API at all. It resolves with `{ id: "suppressed" }` instead of
 * throwing, so every caller's existing success path runs unchanged — the
 * caller just does not actually get a message delivered. `env` defaults to
 * `process.env` for the Next routes; newsletter paths pass their Worker env
 * object explicitly, the same way they call `gmailCredsFromEnv`.
 *
 * `lostLeadAlert` marks the alert for a website lead that could not be saved or
 * released. Connor has not approved that email, so it has its own switch,
 * `LEAD_SAVE_FAILURE_ALERT` (off by default), and `GY_OWNER_EMAIL` neither
 * enables nor blocks it. Only that failure path in /api/valuation may pass it.
 */
export async function sendOwnerMail(
  creds: GmailCreds,
  mail: OwnerMail,
  fetchImpl: typeof fetch = fetch,
  env: GmailEnvLike = process.env,
  options: { lostLeadAlert?: boolean } = {},
): Promise<{ id: string }> {
  if (options.lostLeadAlert) {
    if (!leadSaveFailureAlertEnabled(env)) {
      console.log('[owner-email] suppressed: LEAD_SAVE_FAILURE_ALERT is not "on"');
      return { id: "suppressed" };
    }
  } else if (!ownerEmailEnabled(env)) {
    // Never log the subject, body or any lead-supplied address here.
    console.log('[owner-email] suppressed: GY_OWNER_EMAIL is not "on"');
    return { id: "suppressed" };
  }

  const raw = base64Url(buildMime(mail));
  let token = "";
  try {
    token = await accessToken(creds, fetchImpl, false);
    let response = await send(token);
    if (response.status === 401) {
      // A cached token can be revoked before it expires; one clean retry.
      token = await accessToken(creds, fetchImpl, true);
      response = await send(token);
    }
    if (!response.ok) {
      throw new GmailSendError(`Gmail send failed (${response.status})`, response.status);
    }
    const data = (await response.json().catch(() => null)) as { id?: string } | null;
    return { id: data?.id ?? "" };
  } catch (error) {
    const message = error instanceof Error ? error.message : "Gmail send failed";
    const status = error instanceof GmailSendError ? error.status : undefined;
    throw new GmailSendError(redact(message, creds, token), status);
  }

  function send(bearer: string) {
    return fetchImpl(SEND_URL, {
      method: "POST",
      headers: { Authorization: `Bearer ${bearer}`, "Content-Type": "application/json" },
      body: JSON.stringify({ raw }),
      signal: AbortSignal.timeout(30000),
    });
  }
}
