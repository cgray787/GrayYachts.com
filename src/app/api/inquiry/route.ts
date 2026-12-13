import { NextResponse } from "next/server";
import { clientIp, rateLimited, INQUIRY_LIMIT } from "@/lib/rate-limit";
import { faqConsent } from "@/lib/lead-consent";
import { insertWebsiteQuestion } from "@/lib/website-questions-store";
import { gmailCredsFromEnv, sendOwnerMail } from "@/lib/gmail-send";
import { photoBucket } from "@/lib/yacht-photo-store";

export const dynamic = "force-dynamic";

const FROM_NAME = "Gray Yachts Website";
/** Shown to the visitor when we can't send — the public-facing address. */
const PUBLIC_CONTACT = "connor@grayyachts.com";

type Body = {
  name?: string;
  email?: string;
  phone?: string;
  message?: string;
  vessel?: string;
  /** Honeypot — real users never fill this; bots do. */
  company?: string;
  faq_consent?: boolean;
  faq_consent_version?: string;
  /**
   * Compare-page text consent. Absent on the listing and contact forms.
   * Stored as a boolean on the notification only — there is no consent column.
   * True only when the value is the boolean `true`.
   */
  sms_consent?: boolean;
};

/**
 * The consent boolean the caller sent, or null when the field was absent at
 * all. Non-booleans (e.g. a forged string "true") count as not granted, same
 * as `smsConsentLine`, which is built from this.
 */
function smsConsentValue(body: Body): boolean | null {
  if (!Object.prototype.hasOwnProperty.call(body, "sms_consent")) return null;
  return body.sms_consent === true;
}

/** Line for the email when the caller sent a consent boolean. Non-booleans count as not granted. */
function smsConsentLine(body: Body): string {
  const value = smsConsentValue(body);
  if (value === null) return "";
  return `<p><strong>sms_consent:</strong> ${value ? "true" : "false"}</p>`;
}

/**
 * Durable copy of the inquiry, written to R2 before the (possibly suppressed)
 * owner email. Connor's one-email rule (2026-12-12) suppresses sendOwnerMail
 * by default, so this is the only record of a buyer inquiry unless
 * GY_OWNER_EMAIL=on — without it, a failed/suppressed send would otherwise
 * silently lose the lead. Returns whether the save succeeded; never throws.
 */
async function saveInquiry(record: {
  id: string;
  received_at: string;
  name: string;
  email: string;
  phone: string;
  vessel: string;
  message: string;
  sms_consent: boolean | null;
}): Promise<boolean> {
  try {
    const bucket = await photoBucket();
    const key = `inquiries/${record.received_at}-${record.id}.json`;
    await bucket.put(key, new TextEncoder().encode(JSON.stringify(record)).buffer, {
      httpMetadata: { contentType: "application/json" },
    });
    return true;
  } catch (err) {
    // The error itself is storage plumbing (missing binding, R2 outage) and
    // never carries visitor data, so it is safe to log as-is.
    console.error("[inquiry] durable save failed", err instanceof Error ? err.message : "unknown error");
    return false;
  }
}

function esc(s: string) {
  return s
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;");
}

export async function POST(req: Request) {
  let body: Body;
  try {
    body = (await req.json()) as Body;
  } catch {
    return NextResponse.json({ ok: false, error: "Bad request." }, { status: 400 });
  }

  const name = (body.name ?? "").trim();
  const email = (body.email ?? "").trim();
  const phone = (body.phone ?? "").trim();
  const message = (body.message ?? "").trim();
  const vessel = (body.vessel ?? "").trim();

  // Name, plus at least one way to reply. Listing forms still require email
  // in the browser; the compare card accepts a phone number on its own.
  if (!name || (!email && !phone)) {
    return NextResponse.json(
      { ok: false, error: "Name and an email or phone number are required." },
      { status: 422 },
    );
  }
  if (email && !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email)) {
    return NextResponse.json(
      { ok: false, error: "That email address doesn't look right." },
      { status: 422 },
    );
  }
  if (name.length > 200 || email.length > 200 || phone.length > 60 || message.length > 5000) {
    return NextResponse.json({ ok: false, error: "Message too long." }, { status: 422 });
  }

  // Honeypot is checked AFTER validation so a bot can't distinguish it: an
  // empty body 422s either way, and a valid-looking body returns the same
  // 200 envelope whether or not the trap was tripped. We just don't send.
  if ((body.company ?? "").trim()) return NextResponse.json({ ok: true });

  // Per-IP limit shared across isolates (KV); see src/lib/rate-limit.ts.
  const rl = await rateLimited(clientIp(req), INQUIRY_LIMIT);
  if (rl.limited) {
    return NextResponse.json(
      { ok: false, error: "Too many messages — please try again shortly.", fallbackEmail: PUBLIC_CONTACT },
      { status: 429 },
    );
  }

  // Durable copy for the Stage 7 FAQ agent — never blocks or alters the
  // email/response below, win or lose.
  if (message) {
    try {
      await insertWebsiteQuestion({
        source: "contact_form",
        valuationLeadId: null,
        question: message,
        consent: faqConsent(body as Record<string, unknown>, "contact_form"),
      });
    } catch (err) {
      console.error("[inquiry] website question insert failed unexpectedly", err);
    }
  }

  const creds = gmailCredsFromEnv(process.env);
  if (!creds) {
    // Not configured yet — tell the client so it can show the direct-contact
    // fallback rather than pretending the inquiry was delivered.
    return NextResponse.json(
      { ok: false, error: "NOT_CONFIGURED", fallbackEmail: PUBLIC_CONTACT },
      { status: 503 },
    );
  }

  const subject = vessel
    ? `Website inquiry — ${vessel} — ${name}`
    : `Website inquiry — ${name}`;

  const html = [
    `<p><strong>Name:</strong> ${esc(name)}</p>`,
    email ? `<p><strong>Email:</strong> ${esc(email)}</p>` : "",
    phone ? `<p><strong>Phone:</strong> ${esc(phone)}</p>` : "",
    vessel ? `<p><strong>Vessel:</strong> ${esc(vessel)}</p>` : "",
    smsConsentLine(body),
    message ? `<p><strong>Message:</strong><br>${esc(message).replace(/\n/g, "<br>")}</p>` : "",
    `<hr><p style="color:#888;font-size:12px">Sent from grayyachts.com</p>`,
  ].join("");

  /*
   * Connor's one-email rule (2026-12-12) suppresses sendOwnerMail below by
   * default, so the email is no longer a durable record of this inquiry.
   * Save it to R2 first — before the (possibly suppressed) send — so a
   * suppressed or failed send never silently drops a lead.
   */
  const receivedAt = new Date().toISOString();
  const stored = await saveInquiry({
    id: crypto.randomUUID(),
    received_at: receivedAt,
    name,
    email,
    phone,
    vessel,
    message,
    sms_consent: smsConsentValue(body),
  });

  const fallback = () =>
    NextResponse.json(
      { ok: false, error: "Could not send right now.", fallbackEmail: PUBLIC_CONTACT },
      { status: 502 },
    );

  try {
    const sent = await sendOwnerMail(creds, {
      fromName: FROM_NAME,
      ...(email ? { replyTo: email } : {}),
      subject,
      html,
    });
    // Delivered (GY_OWNER_EMAIL=on and Gmail accepted it) also counts as a
    // durable record, even on the rare request where the R2 save failed too.
    const delivered = sent.id !== "suppressed";
    if (!stored && !delivered) return fallback();
    return NextResponse.json({ ok: true });
  } catch (e) {
    // sendOwnerMail already redacted its own message; log that rather than the
    // error object, which can carry the request it was built from.
    console.error("[inquiry] error", e instanceof Error ? e.message : "gmail send failed");
    if (stored) return NextResponse.json({ ok: true });
    return fallback();
  }
}
