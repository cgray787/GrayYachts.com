import { describe, expect, it } from "vitest";
import {
  compareBoatLabel,
  prepareCompareInquiry,
  readSmsConsent,
  type CompareInquiryDraft,
} from "./compare-inquiry";

const left = {
  year: 2022,
  builder: "Benetti",
  name: "Serenity II",
  url: "https://www.yachtworld.com/yacht/2022-benetti-oasis-40m",
};
const right = {
  year: 2024,
  builder: "Viking",
  name: "2024 Viking 54 Convertible",
  url: "https://www.boats.com/power-boats/2024-viking-54-convertible",
};

function draft(overrides: Partial<CompareInquiryDraft> = {}): CompareInquiryDraft {
  return {
    name: "Alex Buyer",
    phone: "(425) 555-0199",
    email: "",
    note: "",
    smsConsent: false,
    left,
    right,
    ...overrides,
  };
}

describe("compareBoatLabel", () => {
  it("builds year, make, and model when the name is a boat name", () => {
    expect(compareBoatLabel(left)).toBe("2022 Benetti Serenity II");
  });

  it("does not repeat a year or make already written in the listing title", () => {
    expect(compareBoatLabel(right)).toBe("2024 Viking 54 Convertible");
  });

  it("omits a missing year and an unknown builder", () => {
    expect(compareBoatLabel({ year: 0, builder: "Unknown", name: "380 Outrage" })).toBe("380 Outrage");
  });
});

describe("readSmsConsent", () => {
  it("is true only for a boolean true", () => {
    expect(readSmsConsent(true)).toBe(true);
    for (const value of [false, undefined, null, "true", "on", 1, "yes"]) {
      expect(readSmsConsent(value)).toBe(false);
    }
  });
});

describe("prepareCompareInquiry", () => {
  it("sends a phone-only lead with both listing urls and sms_consent false", () => {
    const result = prepareCompareInquiry(draft());
    expect(result.ok).toBe(true);
    if (!result.ok) return;
    expect(result.payload).toMatchObject({
      name: "Alex Buyer",
      email: "",
      phone: "(425) 555-0199",
      company: "",
      sms_consent: false,
      vessel: "Compare: 2022 Benetti Serenity II vs 2024 Viking 54 Convertible",
    });
    expect(result.payload.message).toContain("Boat 1: 2022 Benetti Serenity II");
    expect(result.payload.message).toContain(left.url);
    expect(result.payload.message).toContain("Boat 2: 2024 Viking 54 Convertible");
    expect(result.payload.message).toContain(right.url);
    expect(result.payload.message).toContain("sms_consent: false");
    expect(result.payload.message).not.toContain("(425) 555-0199");
    expect(result.payload.message).not.toContain("Alex Buyer");
    expect(result.payload).not.toHaveProperty("faq_consent");
  });

  it("records sms_consent true only when the box is ticked", () => {
    const ticked = prepareCompareInquiry(draft({ smsConsent: true, email: "alex@example.com", phone: "" }));
    const unticked = prepareCompareInquiry(draft({ smsConsent: "true" }));
    expect(ticked.ok && ticked.payload.sms_consent).toBe(true);
    expect(ticked.ok && ticked.payload.message).toContain("sms_consent: true");
    expect(unticked.ok && unticked.payload.sms_consent).toBe(false);
    expect(unticked.ok && unticked.payload.message).toContain("sms_consent: false");
  });

  it("accepts email without a phone and keeps an optional note", () => {
    const result = prepareCompareInquiry(draft({
      phone: "",
      email: "alex@example.com",
      note: "Which one is the better sea boat?",
    }));
    expect(result.ok).toBe(true);
    if (!result.ok) return;
    expect(result.payload.email).toBe("alex@example.com");
    expect(result.payload.phone).toBe("");
    expect(result.payload.message).toContain("Which one is the better sea boat?");
    expect(result.payload.message).not.toContain("alex@example.com");
  });

  it("requires a name", () => {
    expect(prepareCompareInquiry(draft({ name: "  " }))).toEqual({ ok: false, error: "name_required" });
  });

  it("requires a phone or an email", () => {
    expect(prepareCompareInquiry(draft({ phone: "", email: "" }))).toEqual({ ok: false, error: "contact_required" });
  });

  it("rejects an invalid email even when a phone is present", () => {
    expect(prepareCompareInquiry(draft({ email: "not-an-email" }))).toEqual({ ok: false, error: "email_invalid" });
  });

  it("rejects a phone that is too short to be a number", () => {
    expect(prepareCompareInquiry(draft({ phone: "123", email: "" }))).toEqual({ ok: false, error: "phone_invalid" });
  });

  it("rejects a note that would overflow the inquiry message limit", () => {
    expect(prepareCompareInquiry(draft({ note: "a".repeat(2001) }))).toEqual({ ok: false, error: "too_long" });
  });

  it("requires an https listing link for each boat", () => {
    expect(prepareCompareInquiry(draft({
      left: { ...left, url: "http://example.com/boat" },
    }))).toEqual({ ok: false, error: "boats_required" });
  });

  it("passes the honeypot through so the inquiry route can drop it", () => {
    const result = prepareCompareInquiry(draft({ company: "Acme Bots" }));
    expect(result.ok && result.payload.company).toBe("Acme Bots");
  });
});
