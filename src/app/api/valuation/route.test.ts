import { getCloudflareContext } from "@opennextjs/cloudflare";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { VALUATION_LIMIT } from "@/lib/rate-limit";
import { fakeLimiterNamespace } from "@/test/limiter-namespace";
import { storageConfigured, insertLead, attachPhotos } from "@/lib/valuation-store";
import { insertWebsiteQuestion } from "@/lib/website-questions-store";
import { forwardToSellEngine } from "@/lib/sell-engine-forward";
import { FAQ_CONSENT_VERSION } from "@/lib/lead-consent";
import { resetGmailTokenCache } from "@/lib/gmail-send";
import { photoBucket } from "@/lib/yacht-photo-store";
import { signalNewLead } from "@/lib/valuation-signal";
import { POST } from "./route";

vi.mock("@opennextjs/cloudflare", () => ({ getCloudflareContext: vi.fn() }));
vi.mock("@/lib/valuation-store", () => ({
  storageConfigured: vi.fn(() => false),
  insertLead: vi.fn(),
  uploadPhoto: vi.fn(),
  attachPhotos: vi.fn(async () => true),
}));
vi.mock("@/lib/website-questions-store", () => ({ insertWebsiteQuestion: vi.fn() }));
vi.mock("@/lib/yacht-photo-store", () => ({ photoBucket: vi.fn() }));
vi.mock("@/lib/valuation-signal", () => ({ signalNewLead: vi.fn(async () => true) }));
vi.mock("@/lib/sell-engine-forward", () => ({ forwardToSellEngine: vi.fn() }));

const url = "https://grayyachts.com/api/valuation";
const lead = { name: "Test Owner", email: "owner@example.com", phone: "+1 206 555 0100", brand: "Axopar" };

function post(body: unknown, headers: Record<string, string> = {}) {
  return POST(new Request(url, { method: "POST", headers: { "content-type": "application/json", ...headers }, body: typeof body === "string" ? body : JSON.stringify(body) }));
}

/** Stub both Gmail endpoints on the global fetch the route uses. */
function stubGmail() {
  return vi.spyOn(global, "fetch").mockImplementation((async (url: string) => {
    if (String(url).includes("oauth2.googleapis.com")) {
      return Response.json({ access_token: "access-token", expires_in: 3600 });
    }
    return Response.json({ id: "gmail-message-1" });
  }) as unknown as typeof fetch);
}

/** Sends only — the token refresh is not a message. */
function sends(spy: { mock: { calls: unknown[][] } }) {
  return spy.mock.calls.filter((c) => String(c[0]).includes("gmail/v1"));
}

/** The decoded RFC 5322 message of the first send. */
function sentMime(spy: { mock: { calls: unknown[][] } }) {
  const { raw } = JSON.parse(String((sends(spy)[0][1] as RequestInit).body)) as { raw: string };
  return Buffer.from(raw.replace(/-/g, "+").replace(/_/g, "/"), "base64").toString("utf8");
}

/**
 * Every base64 part of the first send, decoded: the html body first, then one
 * entry per attachment in order.
 */
function partsOf(spy: { mock: { calls: unknown[][] } }) {
  const mime = sentMime(spy);
  // Entities are separated by a blank line; the body of each is base64.
  return mime
    .split(/\r\n\r\n/)
    .slice(1)
    .map((chunk: string) => chunk.split(/\r\n--/)[0].replace(/\r\n/g, "").trim())
    .filter((body: string) => body.length > 0 && /^[A-Za-z0-9+/=]+$/.test(body))
    .map((body: string) => Buffer.from(body, "base64").toString("utf8"));
}

/** The decoded html body of the first send. */
function htmlOf(spy: { mock: { calls: unknown[][] } }) {
  return partsOf(spy).find((part: string) => part.includes("<div")) ?? "";
}

let ns: ReturnType<typeof fakeLimiterNamespace>;
let put: ReturnType<typeof vi.fn>;
beforeEach(() => {
  put = vi.fn(async () => null);
  vi.mocked(photoBucket).mockResolvedValue({ put } as never);
  ns = fakeLimiterNamespace();
  vi.mocked(getCloudflareContext).mockResolvedValue({ env: { RATE_LIMITER: ns } } as never);
  // No mailer, database or alert in tests: with a broken bucket too, a request
  // that gets 502 not_saved has passed validation AND the limiter, without any
  // email or storage side effect.
  resetGmailTokenCache();
  vi.stubEnv("GMAIL_OAUTH_CLIENT_ID", "");
  vi.stubEnv("GMAIL_OAUTH_CLIENT_SECRET", "");
  vi.stubEnv("GMAIL_REFRESH_TOKEN_GRAYYACHTS", "");
  vi.mocked(storageConfigured).mockReturnValue(false);
  vi.mocked(insertWebsiteQuestion).mockResolvedValue(true);
});
afterEach(() => { resetGmailTokenCache(); vi.unstubAllEnvs(); vi.resetAllMocks(); });

/**
 * Bind all three Gmail secrets, as a configured Worker would, and enable the
 * owner-email switch. Connor's one-email rule (2026-12-12) suppresses
 * sendOwnerMail by default — every existing test here wants a real send, so
 * this shared helper opts back in.
 */
function configureGmail() {
  vi.stubEnv("GMAIL_OAUTH_CLIENT_ID", "test-client-id");
  vi.stubEnv("GMAIL_OAUTH_CLIENT_SECRET", "test-client-secret");
  vi.stubEnv("GMAIL_REFRESH_TOKEN_GRAYYACHTS", "test-refresh-token");
  vi.stubEnv("GY_OWNER_EMAIL", "on");
  vi.stubEnv("LEAD_SAVE_FAILURE_ALERT", "on");
}

it("rejects bad JSON and honeypot submissions before touching the limiter", async () => {
  expect((await post("{not json")).status).toBe(400);
  expect(await (await post({})).json()).toMatchObject({ ok: false, error: "missing_required" });
  expect((await post({ ...lead, _gotcha: "spam" })).status).toBe(200);
  expect(ns.fetches).toBe(0);
});

// With a working bucket, a lead with no database and no mailer is now kept by
// its backup and answers 200, so these two break the bucket to keep the marker.
it(`allows ${VALUATION_LIMIT.limit} leads per IP per window and answers the next with 429 before any side effect`, async () => {
  vi.mocked(photoBucket).mockRejectedValue(new Error("no bucket"));
  for (let i = 1; i <= VALUATION_LIMIT.limit; i++) {
    const res = await post(lead, { "cf-connecting-ip": "203.0.113.7" });
    expect(await res.json(), `lead ${i}`).toMatchObject({ ok: false, error: "not_saved" });
  }
  const res = await post(lead, { "cf-connecting-ip": "203.0.113.7" });
  expect(res.status).toBe(429);
  expect(res.headers.get("Retry-After")).toMatch(/^\d+$/);
  expect(await res.json()).toMatchObject({ ok: false, code: "rate_limited", error: expect.stringContaining("try again later") });
  // Another visitor is unaffected.
  expect(await (await post(lead, { "cf-connecting-ip": "203.0.113.8" })).json()).toMatchObject({ error: "not_saved" });
});

it("fails open when the limiter binding is absent instead of blocking sellers", async () => {
  vi.mocked(getCloudflareContext).mockResolvedValue({ env: {} } as never);
  vi.mocked(photoBucket).mockRejectedValue(new Error("no bucket"));
  for (let i = 0; i <= VALUATION_LIMIT.limit; i++) {
    expect(await (await post(lead)).json()).toMatchObject({ error: "not_saved" });
  }
});

it("defaults the lead notification recipient to connor@grayyachts.com", async () => {
  configureGmail();
  const fetchSpy = stubGmail();

  const res = await post(lead, { "cf-connecting-ip": "203.0.113.20" });
  expect(res.status).toBe(200);

  expect(String(sends(fetchSpy)[0][0])).toBe(
    "https://gmail.googleapis.com/gmail/v1/users/me/messages/send",
  );
  const mime = sentMime(fetchSpy);
  expect(mime).toContain("To: connor@grayyachts.com");
  expect(mime).toContain("From: Gray Yachts <connor@grayyachts.com>");
  expect(mime).toContain("Reply-To: owner@example.com");

  fetchSpy.mockRestore();
});

// Connor's one-email rule (2026-12-12): sendOwnerMail is suppressed unless
// GY_OWNER_EMAIL=on. These bind Gmail secrets (so the route gets past the
// credentials check) but deliberately skip configureGmail()'s switch.
it("still returns ok with the lead_id when the owner email is suppressed", async () => {
  vi.stubEnv("GMAIL_OAUTH_CLIENT_ID", "test-client-id");
  vi.stubEnv("GMAIL_OAUTH_CLIENT_SECRET", "test-client-secret");
  vi.stubEnv("GMAIL_REFRESH_TOKEN_GRAYYACHTS", "test-refresh-token");
  vi.mocked(storageConfigured).mockReturnValue(true);
  vi.mocked(insertLead).mockResolvedValue("lead-900");
  vi.mocked(attachPhotos).mockResolvedValue(true);
  const fetchSpy = vi.spyOn(global, "fetch");

  const res = await post(lead, { "cf-connecting-ip": "203.0.113.90" });

  expect(res.status).toBe(200);
  expect(await res.json()).toMatchObject({ ok: true, lead_id: "lead-900" });
  expect(fetchSpy).not.toHaveBeenCalled(); // no Gmail call at all
});

it("still returns ok:true (no lead_id), and alerts once, when the owner email is suppressed and storage is unconfigured", async () => {
  vi.stubEnv("LEAD_SAVE_FAILURE_ALERT", "on");
  vi.stubEnv("GMAIL_OAUTH_CLIENT_ID", "test-client-id");
  vi.stubEnv("GMAIL_OAUTH_CLIENT_SECRET", "test-client-secret");
  vi.stubEnv("GMAIL_REFRESH_TOKEN_GRAYYACHTS", "test-refresh-token");
  const fetchSpy = stubGmail();

  const res = await post(lead, { "cf-connecting-ip": "203.0.113.91" });

  expect(res.status).toBe(200);
  expect(await res.json()).toMatchObject({ ok: true, lead_id: null });
  expect(sends(fetchSpy)).toHaveLength(1);
  expect(sentMime(fetchSpy)).toContain("To: connor@grayyachts.com");
});

it("does not forward to the sell engine when storage is unconfigured", async () => {
  configureGmail();
  stubGmail();

  const res = await post(lead, { "cf-connecting-ip": "203.0.113.30" });

  expect(res.status).toBe(200);
  expect(forwardToSellEngine).not.toHaveBeenCalled();
});

it("forwards the saved lead to the sell engine after a successful insert", async () => {
  configureGmail();
  vi.mocked(storageConfigured).mockReturnValue(true);
  vi.mocked(insertLead).mockResolvedValue("lead-123");
  vi.mocked(attachPhotos).mockResolvedValue(true);
  stubGmail();

  const res = await post(lead, { "cf-connecting-ip": "203.0.113.31" });

  expect(res.status).toBe(200);
  expect(await res.json()).toMatchObject({ ok: true, lead_id: "lead-123" });
  expect(forwardToSellEngine).toHaveBeenCalledTimes(1);
  expect(forwardToSellEngine).toHaveBeenCalledWith({
    lead_id: "lead-123",
    email: lead.email,
    phone: lead.phone,
    name: lead.name,
    vessel: expect.any(String),
  });
});

it("still returns success if the sell-engine forward unexpectedly throws", async () => {
  configureGmail();
  vi.mocked(storageConfigured).mockReturnValue(true);
  vi.mocked(insertLead).mockResolvedValue("lead-123");
  vi.mocked(attachPhotos).mockResolvedValue(true);
  vi.mocked(forwardToSellEngine).mockRejectedValue(new Error("boom"));
  stubGmail();

  const res = await post(lead, { "cf-connecting-ip": "203.0.113.32" });

  expect(res.status).toBe(200);
  expect(await res.json()).toMatchObject({ ok: true, lead_id: "lead-123" });
});

it("accepts up to 10 photos and ignores the 11th", async () => {
  configureGmail();
  const fetchSpy = stubGmail();

  const tinyJpegBase64 = "/9j/4AAQSkZJRg=="; // short but matches the JPEG-base64 shape the route validates against
  const photos = Array.from({ length: 11 }, (_, i) => ({ filename: `yacht-${i + 1}.jpg`, content: tinyJpegBase64 }));

  const res = await post({ ...lead, photos }, { "cf-connecting-ip": "203.0.113.40" });
  expect(res.status).toBe(200);

  const mime = sentMime(fetchSpy);
  expect(mime).toMatch(/^Content-Type: multipart\/mixed/m);
  expect(mime.match(/Content-Disposition: attachment; filename="yacht-\d+\.jpg"/g)).toHaveLength(10);
  // The 11th photo was dropped before the MIME was built.
  expect(mime).not.toContain('filename="yacht-11.jpg"');
});

it("saves a typed question with faq_consent=false when the box is left unticked, and still emails", async () => {
  configureGmail();
  vi.mocked(storageConfigured).mockReturnValue(true);
  vi.mocked(insertLead).mockResolvedValue("lead-200");
  vi.mocked(attachPhotos).mockResolvedValue(true);
  const fetchSpy = stubGmail();

  const res = await post({ ...lead, faq_question: "How long does it usually take to sell?" }, { "cf-connecting-ip": "203.0.113.60" });

  expect(res.status).toBe(200);
  expect(insertWebsiteQuestion).toHaveBeenCalledTimes(1);
  const call = vi.mocked(insertWebsiteQuestion).mock.calls[0][0];
  expect(call.question).toBe("How long does it usually take to sell?");
  expect(call.consent.faq_consent).toBe(false);
  expect(call.source).toBe("sell_quiz");
  expect(call.valuationLeadId).toBe("lead-200");
  expect(sends(fetchSpy)).toHaveLength(1); // email still sent
  expect(htmlOf(fetchSpy)).toContain("How long does it usually take to sell?");
});

it("saves a typed question with faq_consent=true when ticked with the current version", async () => {
  configureGmail();
  vi.mocked(storageConfigured).mockReturnValue(true);
  vi.mocked(insertLead).mockResolvedValue("lead-201");
  vi.mocked(attachPhotos).mockResolvedValue(true);
  stubGmail();

  const res = await post(
    { ...lead, faq_question: "Do you handle paperwork?", faq_consent: true, faq_consent_version: FAQ_CONSENT_VERSION },
    { "cf-connecting-ip": "203.0.113.61" },
  );

  expect(res.status).toBe(200);
  const call = vi.mocked(insertWebsiteQuestion).mock.calls[0][0];
  expect(call.consent.faq_consent).toBe(true);
});

it("does not insert a website question when no question was typed", async () => {
  configureGmail();
  vi.mocked(storageConfigured).mockReturnValue(true);
  vi.mocked(insertLead).mockResolvedValue("lead-202");
  vi.mocked(attachPhotos).mockResolvedValue(true);
  stubGmail();

  const res = await post(lead, { "cf-connecting-ip": "203.0.113.62" });

  expect(res.status).toBe(200);
  expect(insertWebsiteQuestion).not.toHaveBeenCalled();
});

it("still returns success and still emails when the question store fails", async () => {
  configureGmail();
  vi.mocked(storageConfigured).mockReturnValue(true);
  vi.mocked(insertLead).mockResolvedValue("lead-203");
  vi.mocked(attachPhotos).mockResolvedValue(true);
  vi.mocked(insertWebsiteQuestion).mockRejectedValue(new Error("boom"));
  const fetchSpy = stubGmail();

  const res = await post({ ...lead, faq_question: "Still works?" }, { "cf-connecting-ip": "203.0.113.63" });

  expect(res.status).toBe(200);
  expect(await res.json()).toMatchObject({ ok: true, lead_id: "lead-203" });
  expect(sends(fetchSpy)).toHaveLength(1);
});

it("never includes name/email/phone in the website-question insert, and never adds faq_* to the lead insert", async () => {
  configureGmail();
  vi.mocked(storageConfigured).mockReturnValue(true);
  vi.mocked(insertLead).mockResolvedValue("lead-204");
  vi.mocked(attachPhotos).mockResolvedValue(true);
  stubGmail();

  await post({ ...lead, faq_question: "Any discounts?" }, { "cf-connecting-ip": "203.0.113.64" });

  const questionCall = vi.mocked(insertWebsiteQuestion).mock.calls[0][0];
  for (const pii of ["name", "email", "phone"]) expect(Object.keys(questionCall)).not.toContain(pii);

  const leadInsertArg = vi.mocked(insertLead).mock.calls[0][0] as { attribution: Record<string, unknown> };
  expect(Object.keys(leadInsertArg.attribution).some((k) => k.startsWith("faq_"))).toBe(false);
});

it("includes Price goal in ORDER so it is length-clamped and reaches the notification email", async () => {
  configureGmail();
  const fetchSpy = stubGmail();

  const res = await post({ ...lead, price_goal: "$250,000 – $500,000" }, { "cf-connecting-ip": "203.0.113.70" });

  expect(res.status).toBe(200);
  const html = htmlOf(fetchSpy);
  expect(html).toContain("Price goal");
  expect(html).toContain("$250,000 – $500,000");
});

it("builds parsed.price_goal for a band answer and passes it to insertLead", async () => {
  configureGmail();
  vi.mocked(storageConfigured).mockReturnValue(true);
  vi.mocked(insertLead).mockResolvedValue("lead-300");
  vi.mocked(attachPhotos).mockResolvedValue(true);
  stubGmail();

  await post(
    { ...lead, price_goal: "$250,000 – $500,000", price_goal_kind: "band", submitted_at: "2026-12-01T00:00:00.000Z" },
    { "cf-connecting-ip": "203.0.113.71" },
  );

  const arg = vi.mocked(insertLead).mock.calls[0][0] as { parsed: unknown };
  expect(arg.parsed).toEqual({
    price_goal: { answer: "$250,000 – $500,000", kind: "band", amount: null, asked_at: "2026-12-01T00:00:00.000Z" },
  });
});

it("builds parsed.price_goal for a typed amount and passes it to insertLead", async () => {
  configureGmail();
  vi.mocked(storageConfigured).mockReturnValue(true);
  vi.mocked(insertLead).mockResolvedValue("lead-301");
  vi.mocked(attachPhotos).mockResolvedValue(true);
  stubGmail();

  await post(
    { ...lead, price_goal: "$285,000", price_goal_kind: "typed", price_goal_amount: 285000 },
    { "cf-connecting-ip": "203.0.113.72" },
  );

  const arg = vi.mocked(insertLead).mock.calls[0][0] as unknown as { parsed: { price_goal: { kind: string; amount: number | null } } };
  expect(arg.parsed.price_goal.kind).toBe("typed");
  expect(arg.parsed.price_goal.amount).toBe(285000);
});

it("builds parsed.price_goal with kind not_sure for \"Not sure yet\"", async () => {
  configureGmail();
  vi.mocked(storageConfigured).mockReturnValue(true);
  vi.mocked(insertLead).mockResolvedValue("lead-302");
  vi.mocked(attachPhotos).mockResolvedValue(true);
  stubGmail();

  await post({ ...lead, price_goal: "Not sure yet" }, { "cf-connecting-ip": "203.0.113.73" });

  const arg = vi.mocked(insertLead).mock.calls[0][0] as unknown as { parsed: { price_goal: { kind: string; amount: number | null } } };
  expect(arg.parsed.price_goal).toMatchObject({ kind: "not_sure", amount: null });
});

it("drops the price goal (parsed: null) when price_goal_kind is typed but the amount is garbage and the answer matches no band", async () => {
  configureGmail();
  vi.mocked(storageConfigured).mockReturnValue(true);
  vi.mocked(insertLead).mockResolvedValue("lead-303");
  vi.mocked(attachPhotos).mockResolvedValue(true);
  stubGmail();

  await post(
    { ...lead, price_goal: "$285,000", price_goal_kind: "typed", price_goal_amount: "not-a-number" },
    { "cf-connecting-ip": "203.0.113.74" },
  );

  const arg = vi.mocked(insertLead).mock.calls[0][0] as { parsed: unknown };
  expect(arg.parsed).toBeNull();
});

it("stores video01 ad tags and landing_url on the lead attribution", async () => {
  configureGmail();
  vi.mocked(storageConfigured).mockReturnValue(true);
  vi.mocked(insertLead).mockResolvedValue("lead-video01");
  vi.mocked(attachPhotos).mockResolvedValue(true);
  stubGmail();

  const landing =
    "https://grayyachts.com/sell?utm_source=meta&utm_medium=paid_social&utm_campaign=seller_valuation_winter2026&utm_content=video01";
  const res = await post(
    {
      ...lead,
      utm_source: "meta",
      utm_medium: "paid_social",
      utm_campaign: "seller_valuation_winter2026",
      utm_content: "video01",
      landing_url: landing,
    },
    { "cf-connecting-ip": "203.0.113.80" },
  );

  expect(res.status).toBe(200);
  const arg = vi.mocked(insertLead).mock.calls[0][0] as { attribution: Record<string, string> };
  expect(arg.attribution).toMatchObject({
    utm_source: "meta",
    utm_medium: "paid_social",
    utm_campaign: "seller_valuation_winter2026",
    utm_content: "video01",
    landing_url: landing,
    landing_page: landing,
  });
});

it("stores video03 utm_content on the lead attribution", async () => {
  configureGmail();
  vi.mocked(storageConfigured).mockReturnValue(true);
  vi.mocked(insertLead).mockResolvedValue("lead-video03");
  vi.mocked(attachPhotos).mockResolvedValue(true);
  stubGmail();

  await post(
    { ...lead, utm_source: "meta", utm_content: "video03" },
    { "cf-connecting-ip": "203.0.113.81" },
  );

  const arg = vi.mocked(insertLead).mock.calls[0][0] as { attribution: Record<string, string> };
  expect(arg.attribution.utm_content).toBe("video03");
});

it("still inserts a lead when ad tags are missing or invalid", async () => {
  configureGmail();
  vi.mocked(storageConfigured).mockReturnValue(true);
  vi.mocked(insertLead).mockResolvedValue("lead-notags");
  vi.mocked(attachPhotos).mockResolvedValue(true);
  stubGmail();

  const res = await post(
    { ...lead, utm_source: "", landing_url: "javascript:alert(1)", gclid: "Cj0KEEP" },
    { "cf-connecting-ip": "203.0.113.82" },
  );

  expect(res.status).toBe(200);
  const arg = vi.mocked(insertLead).mock.calls[0][0] as { attribution: Record<string, string> };
  expect(arg.attribution.utm_source).toBeUndefined();
  expect(arg.attribution.landing_url).toBeUndefined();
  expect(arg.attribution.gclid).toBe("Cj0KEEP");
});

it("copies a legacy landing_page onto landing_url", async () => {
  configureGmail();
  vi.mocked(storageConfigured).mockReturnValue(true);
  vi.mocked(insertLead).mockResolvedValue("lead-legacy");
  vi.mocked(attachPhotos).mockResolvedValue(true);
  stubGmail();

  const landing = "https://grayyachts.com/sell?utm_content=video01";
  await post({ ...lead, landing_page: landing }, { "cf-connecting-ip": "203.0.113.83" });

  const arg = vi.mocked(insertLead).mock.calls[0][0] as { attribution: Record<string, string> };
  expect(arg.attribution.landing_url).toBe(landing);
  expect(arg.attribution.landing_page).toBe(landing);
});

it("passes parsed: null when no price_goal answer was submitted at all", async () => {
  configureGmail();
  vi.mocked(storageConfigured).mockReturnValue(true);
  vi.mocked(insertLead).mockResolvedValue("lead-304");
  vi.mocked(attachPhotos).mockResolvedValue(true);
  stubGmail();

  await post(lead, { "cf-connecting-ip": "203.0.113.75" });

  const arg = vi.mocked(insertLead).mock.calls[0][0] as { parsed: unknown };
  expect(arg.parsed).toBeNull();
});

/* 2026-12-28: the database was down for hours while the owner email is off by
   default, so an accepted lead was kept nowhere and the seller saw success. */
function gmailConfigured() {
  vi.stubEnv("GMAIL_OAUTH_CLIENT_ID", "client-id");
  vi.stubEnv("GMAIL_OAUTH_CLIENT_SECRET", "client-secret");
  vi.stubEnv("GMAIL_REFRESH_TOKEN_GRAYYACHTS", "refresh-token");
  vi.stubEnv("GY_OWNER_EMAIL", "");
  // An unsaved or unreleased lead alerts on its own switch.
  vi.stubEnv("LEAD_SAVE_FAILURE_ALERT", "on");
  return stubGmail();
}

it("keeps a backup copy, photos included, when the database insert fails", async () => {
  gmailConfigured();
  vi.mocked(storageConfigured).mockReturnValue(true);
  vi.mocked(insertLead).mockRejectedValue(new Error("timeout"));
  const res = await post({ ...lead, photos: [{ filename: "bow.jpg", content: "/9j/aGVsbG8=" }] });
  expect(res.status).toBe(200);
  expect(put).toHaveBeenCalledTimes(1);
  const [key, bytes] = put.mock.calls[0];
  expect(key).toMatch(/^valuation-leads\/.+\.json$/);
  const saved = JSON.parse(new TextDecoder().decode(bytes));
  expect(saved).toMatchObject({ name: lead.name, email: lead.email, phone: lead.phone, answers: { brand: "Axopar" } });
  expect(saved.photos[0].content).toBe("/9j/aGVsbG8=");
});

it("tells the seller it failed when neither the database, the backup nor the email kept the lead", async () => {
  gmailConfigured().mockImplementation((async () => new Response("no", { status: 500 })) as unknown as typeof fetch);
  vi.mocked(storageConfigured).mockReturnValue(true);
  vi.mocked(insertLead).mockRejectedValue(new Error("timeout"));
  vi.mocked(photoBucket).mockRejectedValue(new Error("R2 unavailable"));
  const res = await post(lead);
  expect(res.status).toBe(502);
  expect((await res.json()).ok).toBe(false);
});

it("does not write a backup when the database saved the lead", async () => {
  gmailConfigured();
  vi.mocked(storageConfigured).mockReturnValue(true);
  vi.mocked(insertLead).mockResolvedValue("lead-1");
  const res = await post(lead);
  expect(res.status).toBe(200);
  expect(put).not.toHaveBeenCalled();
});

it("signals the auto-reply once the lead is released", async () => {
  gmailConfigured();
  vi.mocked(storageConfigured).mockReturnValue(true);
  vi.mocked(insertLead).mockResolvedValue("lead-1");
  vi.mocked(attachPhotos).mockResolvedValue(true);
  vi.mocked(signalNewLead).mockClear();
  expect((await post(lead)).status).toBe(200);
  expect(signalNewLead).toHaveBeenCalledTimes(1);
  expect(put).not.toHaveBeenCalled();
});

it("keeps the whole lead, photos included, and sends no signal, when the lead was saved but not released", async () => {
  gmailConfigured();
  vi.mocked(storageConfigured).mockReturnValue(true);
  vi.mocked(insertLead).mockResolvedValue("lead-1");
  vi.mocked(attachPhotos).mockResolvedValue(false);
  vi.mocked(signalNewLead).mockClear();
  expect((await post({ ...lead, photos: [{ filename: "bow.jpg", content: "/9j/aGVsbG8=" }] })).status).toBe(200);
  expect(signalNewLead).not.toHaveBeenCalled();
  const saved = JSON.parse(new TextDecoder().decode(put.mock.calls[0][1] as ArrayBuffer));
  expect(saved).toMatchObject({ lead_id: "lead-1", email: lead.email, photos: [{ content: "/9j/aGVsbG8=" }] });
});

it("strips the NUL characters the database would refuse", async () => {
  gmailConfigured();
  vi.mocked(storageConfigured).mockReturnValue(true);
  vi.mocked(insertLead).mockResolvedValue("lead-1");
  await post({ ...lead, name: ["Test\u0000 Owner"], brand: "Axo\ud800par" });
  expect(vi.mocked(insertLead).mock.lastCall![0]).toMatchObject({ name: "Test Owner", answers: { brand: "Axopar" } });
});

it("chooses the id before saving, so a lead the database took without answering is not added twice", async () => {
  gmailConfigured();
  vi.mocked(storageConfigured).mockReturnValue(true);
  vi.mocked(insertLead).mockRejectedValue(new Error("timeout"));
  await post(lead);
  const saved = JSON.parse(new TextDecoder().decode(put.mock.calls[0][1] as ArrayBuffer));
  expect(saved.lead_id).toMatch(/^[0-9a-f-]{36}$/);
  expect(vi.mocked(insertLead).mock.lastCall![0].id).toBe(saved.lead_id);
});
