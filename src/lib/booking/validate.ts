/**
 * Field validation for POST /api/booking. Pure, so the rules are unit tested
 * without standing up a route.
 *
 * Everything the visitor types is trimmed, stripped of control characters and
 * length-capped before it reaches an email body, an iCalendar file or Supabase.
 */

export type BookingIntent = "selling" | "buying";

export type BookingInput = {
  name: string;
  /** Normalized to "(425) 555-0100". */
  phone: string;
  email: string;
  boat: string;
  location: string;
  intent: BookingIntent;
  /** Slot start as an ISO 8601 UTC string. */
  slot_start: string;
};

export type ValidateResult =
  | { ok: true; value: BookingInput }
  | { ok: false; errors: Record<string, string> };

const LIMITS = {
  name: { min: 2, max: 100 },
  boat: { min: 2, max: 120 },
  location: { min: 2, max: 120 },
} as const;

/** Anything longer than this is not a mistake, it is an attack or a paste. */
const HARD_CAP = 1000;
const EMAIL_MAX = 200;

const EMAIL_RE = /^[^\s@]+@[^\s@]+\.[^\s@]{2,}$/;

/**
 * Line separators that are not plain C0 controls but still end a line for
 * some readers: U+2028 LINE SEPARATOR, U+2029 PARAGRAPH SEPARATOR and
 * U+0085 NEXT LINE.
 *
 * U+0085 already fell inside the C1 range below, and U+2028/U+2029 were
 * already collapsed by the whitespace rule that follows, so all three were
 * being neutralized incidentally. Naming them makes the guarantee explicit
 * and testable rather than a side effect of two other rules. `escapeIcsText`
 * in caldav.ts strips the same three again on the way into the ICS.
 */
export const LINE_SEPARATORS = /[\u0085\u2028\u2029]/g;

/**
 * Drop C0/C1 control characters (including newlines), the three line
 * separators above, and collapse whitespace runs.
 */
function clean(value: unknown): string {
  if (typeof value !== "string") return "";
  return value
    .replace(/[\u0000-\u001f\u007f-\u009f]/g, " ")
    .replace(LINE_SEPARATORS, " ")
    .replace(/\s+/g, " ")
    .trim();
}

/** 10 digit US number from any punctuation, with an optional +1 / 1 country code. */
export function normalizePhone(raw: string): string | null {
  let digits = raw.replace(/\D/g, "");
  if (digits.length === 11 && digits.startsWith("1")) digits = digits.slice(1);
  if (digits.length !== 10) return null;
  // A US area code and exchange never start with 0 or 1.
  if (digits[0] === "0" || digits[0] === "1") return null;
  return `(${digits.slice(0, 3)}) ${digits.slice(3, 6)}-${digits.slice(6)}`;
}

function checkText(
  errors: Record<string, string>,
  field: keyof typeof LIMITS,
  raw: unknown,
  label: string,
): string {
  if (typeof raw === "string" && raw.length > HARD_CAP) {
    errors[field] = `${label} is too long.`;
    return "";
  }
  const value = clean(raw);
  const { min, max } = LIMITS[field];
  if (value.length < min) errors[field] = `${label} is required.`;
  else if (value.length > max) errors[field] = `${label} must be ${max} characters or fewer.`;
  return value;
}

export function validateBooking(body: unknown): ValidateResult {
  const errors: Record<string, string> = {};
  const input = (body ?? {}) as Record<string, unknown>;

  const name = checkText(errors, "name", input.name, "Name");
  const boat = checkText(errors, "boat", input.boat, "Boat year, make and model");
  const location = checkText(errors, "location", input.location, "Boat location");

  const rawPhone = typeof input.phone === "string" ? input.phone : "";
  let phone = "";
  if (rawPhone.length > HARD_CAP) {
    errors.phone = "Phone is too long.";
  } else {
    const normalized = normalizePhone(clean(rawPhone));
    if (!normalized) errors.phone = "Enter a 10 digit US phone number.";
    else phone = normalized;
  }

  const email = clean(input.email).toLowerCase();
  if (typeof input.email === "string" && input.email.length > HARD_CAP) {
    errors.email = "Email is too long.";
  } else if (!email) {
    errors.email = "Email is required.";
  } else if (email.length > EMAIL_MAX) {
    errors.email = `Email must be ${EMAIL_MAX} characters or fewer.`;
  } else if (!EMAIL_RE.test(email)) {
    errors.email = "That email address does not look right.";
  }

  const rawIntent = clean(input.intent).toLowerCase();
  let intent: BookingIntent | null = null;
  if (rawIntent === "selling" || rawIntent === "buying") intent = rawIntent;
  else errors.intent = "Choose selling or buying.";

  const slotStart = clean(input.slot_start);
  let slot_start = "";
  if (!slotStart) {
    errors.slot_start = "Choose a time.";
  } else if (slotStart.length > 64 || Number.isNaN(Date.parse(slotStart))) {
    errors.slot_start = "That time is not valid.";
  } else {
    slot_start = new Date(Date.parse(slotStart)).toISOString();
  }

  if (Object.keys(errors).length) return { ok: false, errors };
  return {
    ok: true,
    value: { name, phone, email, boat, location, intent: intent as BookingIntent, slot_start },
  };
}
