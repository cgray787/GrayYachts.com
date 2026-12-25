import { getCloudflareContext } from "@opennextjs/cloudflare";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { fakeLimiterNamespace } from "@/test/limiter-namespace";
import { storageConfigured, insertLead, attachPhotos } from "@/lib/valuation-store";
import { resetGmailTokenCache } from "@/lib/gmail-send";
import { POST } from "./route";

vi.mock("@opennextjs/cloudflare", () => ({ getCloudflareContext: vi.fn() }));
vi.mock("@/lib/valuation-store", () => ({
  storageConfigured: vi.fn(async () => true),
  insertLead: vi.fn(),
  uploadPhoto: vi.fn(),
  attachPhotos: vi.fn(),
}));
vi.mock("@/lib/website-questions-store", () => ({ insertWebsiteQuestion: vi.fn() }));
vi.mock("@/lib/sell-engine-forward", () => ({ forwardToSellEngine: vi.fn() }));

// SE-199: /api/valuation keeps accepting the old 7 question payload (open
// tabs, cached pages, /sell-preview) and the new 4 step payload. Blank
// answers must not be stored or emailed as "undefined", "null" or empty rows.

const url = "https://grayyachts.com/api/valuation";
function post(body: unknown) {
  return POST(new Request(url, { method: "POST", headers: { "content-type": "application/json", "cf-connecting-ip": "203.0.113.77" }, body: JSON.stringify(body) }));
}
function stubGmail() {
  return vi.spyOn(global, "fetch").mockImplementation((async (u: string) => {
    if (String(u).includes("oauth2.googleapis.com")) return Response.json({ access_token: "t", expires_in: 3600 });
    return Response.json({ id: "m1" });
  }) as unknown as typeof fetch);
}
function alertHtml(spy: ReturnType<typeof stubGmail>) {
  const call = spy.mock.calls.find((c) => String(c[0]).includes("gmail/v1"))!;
  const { raw } = JSON.parse(String((call[1] as RequestInit).body)) as { raw: string };
  const mime = Buffer.from(raw.replace(/-/g, "+").replace(/_/g, "/"), "base64").toString("utf8");
  return mime.split(/\r\n\r\n/).slice(1)
    .map((chunk: string) => chunk.split(/\r\n--/)[0].replace(/\r\n/g, "").trim())
    .filter((b: string) => b && /^[A-Za-z0-9+/=]+$/.test(b))
    .map((b: string) => Buffer.from(b, "base64").toString("utf8"))
    .find((p: string) => p.includes("<div")) ?? "";
}

const contact = { name: "Alex Morgan", email: "alex@example.com", phone: "2065550148" };
const oldPayload = {
  ...contact,
  intent: "Ready to list now", timeframe: "Within 3 months", length: "40 – 50'",
  brand: "Sea Ray", year_make_model: "2021 Sea Ray Sundancer 350", location: "Anacortes, WA",
  existing_listing_url: "", engine_hours: "500 – 1,000", condition: "Used", price_goal: "Not sure yet",
  faq_question: "", faq_consent: false, sms_opt_in: false, sms_consent_version: "valuation-inquiry-sms-2026-10-18",
  utm_source: "facebook", utm_content: "video01", fbclid: "abc", photos: [],
};
const newPayload = {
  ...contact,
  brand: "Sea Ray", year_make_model: "2021 Sea Ray Sundancer 350", engine_hours: null, location: "",
  sms_opt_in: false, sms_consent_version: "valuation-inquiry-sms-2026-10-18",
  utm_source: "facebook", utm_content: "video03", gclid: "g1", photos: [],
};

beforeEach(() => {
  vi.mocked(getCloudflareContext).mockResolvedValue({ env: { RATE_LIMITER: fakeLimiterNamespace() } } as never);
  resetGmailTokenCache();
  vi.stubEnv("GMAIL_OAUTH_CLIENT_ID", "id");
  vi.stubEnv("GMAIL_OAUTH_CLIENT_SECRET", "secret");
  vi.stubEnv("GMAIL_REFRESH_TOKEN_GRAYYACHTS", "refresh");
  vi.stubEnv("GY_OWNER_EMAIL", "on");
  vi.mocked(storageConfigured).mockResolvedValue(true);
  vi.mocked(insertLead).mockResolvedValue("lead-1");
  vi.mocked(attachPhotos).mockResolvedValue(undefined);
});
afterEach(() => { resetGmailTokenCache(); vi.unstubAllEnvs(); vi.restoreAllMocks(); vi.clearAllMocks(); });

it("still accepts the old 7 question payload and stores its answers and ad tags", async () => {
  stubGmail();
  const res = await post(oldPayload);
  expect(res.status).toBe(200);
  const arg = vi.mocked(insertLead).mock.calls[0][0] as { answers: Record<string, string>; attribution: Record<string, string> };
  expect(arg.answers).toMatchObject({ intent: "Ready to list now", timeframe: "Within 3 months", length: "40 – 50'",
    brand: "Sea Ray", year_make_model: "2021 Sea Ray Sundancer 350", engine_hours: "500 – 1,000", condition: "Used", price_goal: "Not sure yet" });
  expect(arg.attribution).toMatchObject({ utm_source: "facebook", utm_content: "video01", fbclid: "abc" });
});

it("accepts the new 4 step payload with blank hours and leaves blank answers out of storage", async () => {
  stubGmail();
  const res = await post(newPayload);
  expect(res.status).toBe(200);
  const arg = vi.mocked(insertLead).mock.calls[0][0] as { answers: Record<string, string>; attribution: Record<string, string> };
  expect(arg.answers).toEqual({ brand: "Sea Ray", year_make_model: "2021 Sea Ray Sundancer 350" });
  expect(arg.answers).not.toHaveProperty("engine_hours");
  expect(arg.attribution).toMatchObject({ utm_source: "facebook", utm_content: "video03", gclid: "g1" });
});

it("alert email for the new payload has no undefined, null or blank rows", async () => {
  const spy = stubGmail();
  await post(newPayload);
  const html = alertHtml(spy);
  expect(html).toContain("2021 Sea Ray Sundancer 350");
  expect(html).not.toMatch(/>\s*(undefined|null)\s*</);
  for (const label of ["Engine hours", "Where they are", "Timeframe", "Length", "Condition", "Price goal", "Boat location", "Existing listing"]) {
    expect(html, label).not.toContain(`>${label}<`);
  }
});

it("alert email still shows typed hours", async () => {
  const spy = stubGmail();
  await post({ ...newPayload, engine_hours: "1250" });
  const html = alertHtml(spy);
  expect(html).toContain(">Engine hours<");
  expect(html).toContain("1250");
});

it("still requires name, email and phone, and still drops honeypot hits", async () => {
  stubGmail();
  expect((await post({ ...newPayload, phone: "" })).status).toBe(400);
  const hp = await post({ ...newPayload, hp: "bot" });
  expect(hp.status).toBe(200);
  expect(insertLead).not.toHaveBeenCalled();
});
