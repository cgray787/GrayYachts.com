import { getCloudflareContext } from "@opennextjs/cloudflare";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { fakeLimiterNamespace } from "@/test/limiter-namespace";
import { insertWebsiteQuestion } from "@/lib/website-questions-store";
import { FAQ_CONSENT_VERSION } from "@/lib/lead-consent";
import { resetGmailTokenCache } from "@/lib/gmail-send";
import { photoBucket } from "@/lib/yacht-photo-store";
import { POST } from "./route";

vi.mock("@opennextjs/cloudflare", () => ({ getCloudflareContext: vi.fn() }));
vi.mock("@/lib/website-questions-store", () => ({ insertWebsiteQuestion: vi.fn() }));
vi.mock("@/lib/yacht-photo-store", () => ({ photoBucket: vi.fn() }));

const url = "https://grayyachts.com/api/inquiry";
const base = { name: "Test Buyer", email: "buyer@example.com" };

function post(body: unknown, headers: Record<string, string> = {}) {
  return POST(
    new Request(url, {
      method: "POST",
      headers: { "content-type": "application/json", ...headers },
      body: typeof body === "string" ? body : JSON.stringify(body),
    }),
  );
}

/**
 * Stub both Gmail endpoints on the global fetch the route uses, and enable
 * the owner-email switch so sendOwnerMail actually calls them. Connor's
 * one-email rule (2026-12-12) suppresses sendOwnerMail by default — any test
 * that wants a real Gmail call must opt in explicitly, same as this helper.
 */
function stubGmail() {
  vi.stubEnv("GY_OWNER_EMAIL", "on");
  const spy = vi.spyOn(global, "fetch").mockImplementation((async (url: string) => {
    if (String(url).includes("oauth2.googleapis.com")) {
      return Response.json({ access_token: "access-token", expires_in: 3600 });
    }
    return Response.json({ id: "gmail-message-1" });
  }) as unknown as typeof fetch);
  return spy;
}

/** An in-memory R2-shaped bucket, for the inquiry's durable save. */
function fakeBucket() {
  const store = new Map<string, { data: ArrayBuffer; contentType?: string }>();
  const bucket = {
    get: vi.fn(async (key: string) =>
      store.has(key)
        ? { arrayBuffer: async () => store.get(key)!.data, httpMetadata: { contentType: store.get(key)!.contentType } }
        : null,
    ),
    put: vi.fn(async (key: string, value: ArrayBuffer, options: { httpMetadata: { contentType: string } }) => {
      store.set(key, { data: value, contentType: options.httpMetadata.contentType });
    }),
  };
  return { store, bucket };
}

/** Sends only — the token refresh is not a message. */
function sends(spy: { mock: { calls: unknown[][] } }) {
  return spy.mock.calls.filter((c) => String(c[0]).includes("gmail/v1"));
}

/** The decoded RFC 5322 message of the nth send. */
function mimeOf(spy: { mock: { calls: unknown[][] } }, index = 0) {
  const { raw } = JSON.parse(String((sends(spy)[index][1] as RequestInit).body)) as { raw: string };
  return Buffer.from(raw.replace(/-/g, "+").replace(/_/g, "/"), "base64").toString("utf8");
}

/**
 * The decoded Subject of the nth send. The route's subject contains an em
 * dash, so it goes out as RFC 2047 encoded words, folded across continuation
 * lines when it is long.
 */
function subjectOf(spy: { mock: { calls: unknown[][] } }, index = 0) {
  // Unfold first: a folded header continues on lines starting with whitespace.
  const headers = mimeOf(spy, index).split("\r\n\r\n")[0].replace(/\r\n[ \t]+/g, "");
  const header = headers
    .split("\r\n")
    .find((l: string) => l.startsWith("Subject:"))!
    .slice("Subject: ".length);
  const words = header.match(/=\?UTF-8\?B\?[^?]*\?=/g);
  return words
    ? words.map((w: string) => Buffer.from(w.slice(10, -2), "base64").toString("utf8")).join("")
    : header;
}

/** The decoded html body of the nth send. */
function htmlOf(spy: { mock: { calls: unknown[][] } }, index = 0) {
  const mime = mimeOf(spy, index);
  return Buffer.from(
    mime.split("\r\n\r\n").slice(1).join("").replace(/\r\n/g, ""),
    "base64",
  ).toString("utf8");
}

let ns: ReturnType<typeof fakeLimiterNamespace>;
let bucket: ReturnType<typeof fakeBucket>["bucket"];
beforeEach(() => {
  ns = fakeLimiterNamespace();
  vi.mocked(getCloudflareContext).mockResolvedValue({ env: { RATE_LIMITER: ns } } as never);
  vi.mocked(insertWebsiteQuestion).mockResolvedValue(true);
  ({ bucket } = fakeBucket());
  vi.mocked(photoBucket).mockResolvedValue(bucket);
  resetGmailTokenCache();
  vi.stubEnv("GMAIL_OAUTH_CLIENT_ID", "test-client-id");
  vi.stubEnv("GMAIL_OAUTH_CLIENT_SECRET", "test-client-secret");
  vi.stubEnv("GMAIL_REFRESH_TOKEN_GRAYYACHTS", "test-refresh-token");
});
afterEach(() => {
  resetGmailTokenCache();
  vi.unstubAllEnvs();
  vi.resetAllMocks();
});

it("saves a typed question with faq_consent=false when the box is left unticked, and still emails", async () => {
  const fetchSpy = stubGmail();

  const res = await post({ ...base, message: "Do you list on YachtWorld?" }, { "cf-connecting-ip": "203.0.113.50" });

  expect(res.status).toBe(200);
  expect(await res.json()).toMatchObject({ ok: true });
  expect(insertWebsiteQuestion).toHaveBeenCalledTimes(1);
  const call = vi.mocked(insertWebsiteQuestion).mock.calls[0][0];
  expect(call.question).toBe("Do you list on YachtWorld?");
  expect(call.consent.faq_consent).toBe(false);
  expect(call.source).toBe("contact_form");
  expect(call.valuationLeadId).toBeNull();
  expect(sends(fetchSpy)).toHaveLength(1); // email still sent
});

it("saves a typed question with faq_consent=true when ticked with the current version", async () => {
  stubGmail();

  const res = await post(
    { ...base, message: "Do you handle out-of-state buyers?", faq_consent: true, faq_consent_version: FAQ_CONSENT_VERSION },
    { "cf-connecting-ip": "203.0.113.51" },
  );

  expect(res.status).toBe(200);
  const call = vi.mocked(insertWebsiteQuestion).mock.calls[0][0];
  expect(call.consent.faq_consent).toBe(true);
});

it("does not insert a website question when no message was typed", async () => {
  stubGmail();

  const res = await post({ ...base }, { "cf-connecting-ip": "203.0.113.52" });

  expect(res.status).toBe(200);
  expect(insertWebsiteQuestion).not.toHaveBeenCalled();
});

it("still returns 200 and still sends the email when the question store fails", async () => {
  vi.mocked(insertWebsiteQuestion).mockRejectedValue(new Error("boom"));
  const fetchSpy = stubGmail();

  const res = await post({ ...base, message: "Any discounts for cash?" }, { "cf-connecting-ip": "203.0.113.53" });

  expect(res.status).toBe(200);
  expect(await res.json()).toMatchObject({ ok: true });
  expect(sends(fetchSpy)).toHaveLength(1);
});

it("accepts a phone number without an email and records sms_consent only for boolean true", async () => {
  const fetchSpy = stubGmail();

  const res = await post(
    {
      name: "Alex Buyer",
      phone: "425-555-0199",
      vessel: "Compare: 2022 Benetti Serenity II vs 2024 Viking 54 Convertible",
      message: "Boat 1: 2022 Benetti Serenity II\nhttps://www.yachtworld.com/yacht/a\n\nsms_consent: false",
      sms_consent: false,
    },
    { "cf-connecting-ip": "203.0.113.60" },
  );

  expect(res.status).toBe(200);
  const mime = mimeOf(fetchSpy);
  const html = htmlOf(fetchSpy);
  // No email address was given, so there is no Reply-To header at all.
  expect(mime).not.toContain("Reply-To:");
  expect(html).not.toContain("<strong>Email:</strong>");
  expect(subjectOf(fetchSpy)).toContain("Compare: 2022 Benetti Serenity II");
  expect(html).toContain("sms_consent:</strong> false");
  expect(html).toContain("425-555-0199");
  expect(html).toContain("https://www.yachtworld.com/yacht/a");
});

it("records sms_consent true only when the boolean is true", async () => {
  const fetchSpy = stubGmail();

  const granted = await post(
    { ...base, phone: "425-555-0101", message: "sms_consent: true", sms_consent: true },
    { "cf-connecting-ip": "203.0.113.61" },
  );
  expect(granted.status).toBe(200);
  const grantedHtml = htmlOf(fetchSpy, 0);
  expect(grantedHtml).toContain("sms_consent:</strong> true");

  const forged = await post(
    { ...base, message: "sms_consent: true", sms_consent: "true" },
    { "cf-connecting-ip": "203.0.113.62" },
  );
  expect(forged.status).toBe(200);
  const forgedHtml = htmlOf(fetchSpy, 1);
  expect(forgedHtml).toContain("sms_consent:</strong> false");
  expect(forgedHtml).not.toContain("sms_consent:</strong> true");
});

it("leaves listing inquiries unchanged when sms_consent is omitted and still requires a way to reply", async () => {
  const fetchSpy = stubGmail();

  const res = await post({ ...base, message: "Is it still available?" }, { "cf-connecting-ip": "203.0.113.63" });
  expect(res.status).toBe(200);
  expect(mimeOf(fetchSpy)).toContain("Reply-To: buyer@example.com");
  expect(htmlOf(fetchSpy)).not.toContain("sms_consent");

  const missing = await post({ name: "Alex Buyer" }, { "cf-connecting-ip": "203.0.113.64" });
  expect(missing.status).toBe(422);
  expect(await missing.json()).toMatchObject({ ok: false, error: "Name and an email or phone number are required." });
  expect(sends(fetchSpy)).toHaveLength(1);
});

it("rejects a malformed email even when a phone number is present", async () => {
  const fetchSpy = stubGmail();
  const res = await post(
    { name: "Alex Buyer", email: "not-an-email", phone: "425-555-0199" },
    { "cf-connecting-ip": "203.0.113.65" },
  );
  expect(res.status).toBe(422);
  expect(fetchSpy).not.toHaveBeenCalled();
});

it("never includes name/email/phone in the website-question insert", async () => {
  stubGmail();

  await post({ ...base, phone: "206-555-0100", message: "Any discounts for cash?" }, { "cf-connecting-ip": "203.0.113.54" });

  const call = vi.mocked(insertWebsiteQuestion).mock.calls[0][0];
  const keys = Object.keys(call);
  for (const pii of ["name", "email", "phone"]) expect(keys).not.toContain(pii);
});

// Connor's one-email rule (2026-12-12): sendOwnerMail is suppressed unless
// GY_OWNER_EMAIL=on, which these tests do not set — unlike stubGmail() above.
describe("owner-email suppression and the R2 durable record", () => {
  it("stores the inquiry to R2 and returns ok:true with the email suppressed", async () => {
    const fetchSpy = vi.spyOn(global, "fetch");

    const res = await post(
      { ...base, phone: "425-555-0188", vessel: "2024 Viking 54", message: "Is this still for sale?", sms_consent: true },
      { "cf-connecting-ip": "203.0.113.80" },
    );

    expect(res.status).toBe(200);
    expect(await res.json()).toEqual({ ok: true });
    expect(fetchSpy).not.toHaveBeenCalled(); // no Gmail call at all
    expect(bucket.put).toHaveBeenCalledTimes(1);
    const [key, bytes, options] = bucket.put.mock.calls[0];
    expect(key).toMatch(/^inquiries\/.+\.json$/);
    expect(options).toMatchObject({ httpMetadata: { contentType: "application/json" } });
    const saved = JSON.parse(Buffer.from(bytes as ArrayBuffer).toString("utf8"));
    expect(saved).toMatchObject({
      name: base.name,
      email: base.email,
      phone: "425-555-0188",
      vessel: "2024 Viking 54",
      message: "Is this still for sale?",
      sms_consent: true,
    });
    expect(typeof saved.id).toBe("string");
    expect(saved.received_at).toMatch(/^\d{4}-\d{2}-\d{2}T/);
  });

  it("returns the 502 direct-contact fallback when the R2 save fails and the email is suppressed", async () => {
    vi.mocked(photoBucket).mockRejectedValue(new Error("R2 unavailable"));

    const res = await post({ ...base, message: "Any discounts?" }, { "cf-connecting-ip": "203.0.113.81" });

    expect(res.status).toBe(502);
    expect(await res.json()).toMatchObject({ ok: false, fallbackEmail: "connor@grayyachts.com" });
  });

  it("still returns ok:true when the R2 save fails but GY_OWNER_EMAIL=on delivers the email", async () => {
    vi.mocked(photoBucket).mockRejectedValue(new Error("R2 unavailable"));
    stubGmail();

    const res = await post({ ...base, message: "Any discounts?" }, { "cf-connecting-ip": "203.0.113.82" });

    expect(res.status).toBe(200);
    expect(await res.json()).toEqual({ ok: true });
  });

  it("never logs PII when the R2 save fails", async () => {
    vi.mocked(photoBucket).mockRejectedValue(new Error("R2 unavailable"));
    const errors: unknown[][] = [];
    vi.spyOn(console, "error").mockImplementation((...a) => { errors.push(a); });

    await post(
      { name: "Secret Name", email: "secret@example.com", message: "Secret message" },
      { "cf-connecting-ip": "203.0.113.83" },
    );

    const logged = errors.flat().map(String).join("\n");
    expect(logged).not.toContain("Secret Name");
    expect(logged).not.toContain("secret@example.com");
    expect(logged).not.toContain("Secret message");
  });
});
