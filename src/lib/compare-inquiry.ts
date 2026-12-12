/**
 * Payload for the /compare lead card.
 *
 * Posts to the existing listing-inquiry route (`POST /api/inquiry`). That
 * route emails Connor and has no columns for a second boat, listing URLs, or
 * text-message consent. Those values ride in the free-text `message` field,
 * and `sms_consent` is also sent as a boolean (true only when the box is
 * ticked) so the route can print it on the same email. No new table.
 */

export type CompareBoatIdentity = {
  year: number;
  builder: string;
  name: string;
  url: string;
};

export type CompareInquiryDraft = {
  name: unknown;
  phone: unknown;
  email: unknown;
  note: unknown;
  /** True only when the visitor ticks "OK to text me". Anything else is false. */
  smsConsent: unknown;
  /** Honeypot. Real submissions leave this empty; the inquiry route drops filled traps. */
  company?: unknown;
  left: CompareBoatIdentity;
  right: CompareBoatIdentity;
};

export type CompareInquiryPayload = {
  name: string;
  email: string;
  phone: string;
  vessel: string;
  message: string;
  company: string;
  sms_consent: boolean;
};

export type CompareInquiryError =
  | "name_required"
  | "contact_required"
  | "email_invalid"
  | "phone_invalid"
  | "too_long"
  | "boats_required";

export const COMPARE_INQUIRY_ERRORS: Record<CompareInquiryError, string> = {
  name_required: "Name is required.",
  contact_required: "Add a phone number or an email so Connor can reply.",
  email_invalid: "That email address doesn't look right.",
  phone_invalid: "That phone number doesn't look right.",
  too_long: "That note is too long.",
  boats_required: "Both boats need a title and a listing link.",
};

const EMAIL_RE = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;
const NAME_MAX = 200;
const EMAIL_MAX = 200;
const PHONE_MAX = 60;
const NOTE_MAX = 2000;
const TITLE_MAX = 200;
const URL_MAX = 2048;
const VESSEL_MAX = 160;
const MESSAGE_MAX = 5000;

/** True only for a real boolean true. The string "true" does not count. */
export function readSmsConsent(value: unknown): boolean {
  return value === true;
}

function text(value: unknown): string {
  return typeof value === "string" ? value : "";
}

function oneLine(value: string, max: number): string {
  return value.replace(/[\r\n]+/g, " ").replace(/\s+/g, " ").trim().slice(0, max);
}

function blank(value: string, placeholders: string[]): boolean {
  const trimmed = value.trim();
  return !trimmed || placeholders.some((item) => item.toLowerCase() === trimmed.toLowerCase());
}

/** "2022 Benetti Serenity II", without repeating a year or make already in the name. */
export function compareBoatLabel(boat: Pick<CompareBoatIdentity, "year" | "builder" | "name">): string {
  const year = boat.year > 0 ? String(boat.year) : "";
  const make = blank(boat.builder, ["Unknown"]) ? "" : oneLine(boat.builder, TITLE_MAX);
  const model = blank(boat.name, ["Unknown Yacht", "Unknown"]) ? "" : oneLine(boat.name, TITLE_MAX);
  const modelHasYear = year !== "" && new RegExp(`\\b${year}\\b`).test(model);
  const modelHasMake = make !== "" && model.toLowerCase().includes(make.toLowerCase());
  const parts = [
    year && !modelHasYear ? year : "",
    make && !modelHasMake ? make : "",
    model,
  ].filter(Boolean);
  return parts.join(" ") || "Yacht";
}

function httpsUrl(value: string): string | null {
  const trimmed = value.trim();
  if (!trimmed || trimmed.length > URL_MAX) return null;
  try {
    const url = new URL(trimmed);
    if (url.protocol !== "https:") return null;
    return trimmed;
  } catch {
    return null;
  }
}

function phoneDigits(phone: string): number {
  return (phone.match(/\d/g) ?? []).length;
}

function vesselLine(left: string, right: string): string {
  const raw = `Compare: ${left} vs ${right}`;
  return raw.length <= VESSEL_MAX ? raw : `${raw.slice(0, VESSEL_MAX - 3)}...`;
}

function messageFor(leftTitle: string, leftUrl: string, rightTitle: string, rightUrl: string, note: string, smsConsent: boolean): string {
  return [
    "Compare request from grayyachts.com/compare",
    "",
    `Boat 1: ${leftTitle}`,
    leftUrl,
    "",
    `Boat 2: ${rightTitle}`,
    rightUrl,
    "",
    "Note:",
    note || "(none)",
    "",
    `sms_consent: ${smsConsent ? "true" : "false"}`,
  ].join("\n");
}

export function prepareCompareInquiry(
  draft: CompareInquiryDraft,
): { ok: true; payload: CompareInquiryPayload } | { ok: false; error: CompareInquiryError } {
  const leftTitle = compareBoatLabel(draft.left);
  const rightTitle = compareBoatLabel(draft.right);
  const leftUrl = httpsUrl(draft.left.url);
  const rightUrl = httpsUrl(draft.right.url);
  if (!leftUrl || !rightUrl) return { ok: false, error: "boats_required" };

  const name = oneLine(text(draft.name), NAME_MAX + 1);
  const email = oneLine(text(draft.email), EMAIL_MAX + 1);
  const phone = oneLine(text(draft.phone), PHONE_MAX + 1);
  const note = text(draft.note).replace(/\r\n/g, "\n").trim();
  const smsConsent = readSmsConsent(draft.smsConsent);

  if (!name.trim()) return { ok: false, error: "name_required" };
  if (name.length > NAME_MAX || email.length > EMAIL_MAX || phone.length > PHONE_MAX || note.length > NOTE_MAX) {
    return { ok: false, error: "too_long" };
  }
  if (email && !EMAIL_RE.test(email)) return { ok: false, error: "email_invalid" };
  if (phone && (phoneDigits(phone) < 7 || phoneDigits(phone) > 15)) return { ok: false, error: "phone_invalid" };
  if (!email && !phone) return { ok: false, error: "contact_required" };

  const message = messageFor(leftTitle, leftUrl, rightTitle, rightUrl, note, smsConsent);
  if (message.length > MESSAGE_MAX) return { ok: false, error: "too_long" };

  return {
    ok: true,
    payload: {
      name,
      email,
      phone,
      vessel: vesselLine(leftTitle, rightTitle),
      message,
      company: oneLine(text(draft.company), 200),
      sms_consent: smsConsent,
    },
  };
}
