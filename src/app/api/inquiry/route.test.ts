import { getCloudflareContext } from "@opennextjs/cloudflare";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { fakeLimiterNamespace } from "@/test/limiter-namespace";
import { insertWebsiteQuestion } from "@/lib/website-questions-store";
import { FAQ_CONSENT_VERSION } from "@/lib/lead-consent";
import { resetGmailTokenCache } from "@/lib/gmail-send";
import { POST } from "./route";

vi.mock("@opennextjs/cloudflare", () => ({ getCloudflareContext: vi.fn() }));
vi.mock("@/lib/website-questions-store", () => ({ insertWebsiteQuestion: vi.fn() }));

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

/** Stub both Gmail endpoints on the global fetch the route uses. */
function stubGmail() {
  const spy = vi.spyOn(global, "fetch").mockImplementation((async (url: string) => {
    if (String(url).includes("oauth2.googleapis.com")) {
      return Response.json({ access_token: "access-token", expires_in: 3600 });
    }
    return Response.json({ id: "gmail-message-1" });
  }) as unknown as typeof fetch);
  return spy;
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
    .find((l) => l.startsWith("Subject:"))!
    .slice("Subject: ".length);
  const words = header.match(/=\?UTF-8\?B\?[^?]*\?=/g);
  return words
    ? words.map((w) => Buffer.from(w.slice(10, -2), "base64").toString("utf8")).join("")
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
beforeEach(() => {
  ns = fakeLimiterNamespace();
  vi.mocked(getCloudflareContext).mockResolvedValue({ env: { RATE_LIMITER: ns } } as never);
  vi.mocked(insertWebsiteQuestion).mockResolvedValue(true);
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
