import { getCloudflareContext } from "@opennextjs/cloudflare";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { VALUATION_LIMIT } from "@/lib/rate-limit";
import { fakeLimiterNamespace } from "@/test/limiter-namespace";
import { storageConfigured, insertLead, attachPhotos } from "@/lib/valuation-store";
import { insertWebsiteQuestion } from "@/lib/website-questions-store";
import { forwardToSellEngine } from "@/lib/sell-engine-forward";
import { FAQ_CONSENT_VERSION } from "@/lib/lead-consent";
import { POST } from "./route";

vi.mock("@opennextjs/cloudflare", () => ({ getCloudflareContext: vi.fn() }));
vi.mock("@/lib/valuation-store", () => ({
  storageConfigured: vi.fn(() => false),
  insertLead: vi.fn(),
  uploadPhoto: vi.fn(),
  attachPhotos: vi.fn(),
}));
vi.mock("@/lib/website-questions-store", () => ({ insertWebsiteQuestion: vi.fn() }));
vi.mock("@/lib/sell-engine-forward", () => ({ forwardToSellEngine: vi.fn() }));

const url = "https://grayyachts.com/api/valuation";
const lead = { name: "Test Owner", email: "owner@example.com", phone: "+1 206 555 0100", brand: "Axopar" };

function post(body: unknown, headers: Record<string, string> = {}) {
  return POST(new Request(url, { method: "POST", headers: { "content-type": "application/json", ...headers }, body: typeof body === "string" ? body : JSON.stringify(body) }));
}

let ns: ReturnType<typeof fakeLimiterNamespace>;
beforeEach(() => {
  ns = fakeLimiterNamespace();
  vi.mocked(getCloudflareContext).mockResolvedValue({ env: { RATE_LIMITER: ns } } as never);
  // No mailer in tests: a request that reaches the mailer check (500
  // mailer_unconfigured) has therefore passed validation AND the limiter,
  // without any email or storage side effect.
  vi.stubEnv("RESEND_API_KEY", "");
  vi.mocked(storageConfigured).mockReturnValue(false);
  vi.mocked(insertWebsiteQuestion).mockResolvedValue(true);
});
afterEach(() => { vi.unstubAllEnvs(); vi.resetAllMocks(); });

it("rejects bad JSON and honeypot submissions before touching the limiter", async () => {
  expect((await post("{not json")).status).toBe(400);
  expect(await (await post({})).json()).toMatchObject({ ok: false, error: "missing_required" });
  expect((await post({ ...lead, _gotcha: "spam" })).status).toBe(200);
  expect(ns.fetches).toBe(0);
});

it(`allows ${VALUATION_LIMIT.limit} leads per IP per window and answers the next with 429 before any side effect`, async () => {
  for (let i = 1; i <= VALUATION_LIMIT.limit; i++) {
    const res = await post(lead, { "cf-connecting-ip": "203.0.113.7" });
    expect(await res.json(), `lead ${i}`).toMatchObject({ ok: false, error: "mailer_unconfigured" });
  }
  const res = await post(lead, { "cf-connecting-ip": "203.0.113.7" });
  expect(res.status).toBe(429);
  expect(res.headers.get("Retry-After")).toMatch(/^\d+$/);
  expect(await res.json()).toMatchObject({ ok: false, code: "rate_limited", error: expect.stringContaining("try again later") });
  // Another visitor is unaffected.
  expect(await (await post(lead, { "cf-connecting-ip": "203.0.113.8" })).json()).toMatchObject({ error: "mailer_unconfigured" });
});

it("fails open when the limiter binding is absent instead of blocking sellers", async () => {
  vi.mocked(getCloudflareContext).mockResolvedValue({ env: {} } as never);
  for (let i = 0; i <= VALUATION_LIMIT.limit; i++) {
    expect(await (await post(lead)).json()).toMatchObject({ error: "mailer_unconfigured" });
  }
});

it("defaults the lead notification recipient to connor@grayyachts.com", async () => {
  vi.stubEnv("RESEND_API_KEY", "test-key");
  const fetchSpy = vi
    .spyOn(global, "fetch")
    .mockResolvedValue(new Response(JSON.stringify({ id: "email_1" }), { status: 200 }));

  const res = await post(lead, { "cf-connecting-ip": "203.0.113.20" });
  expect(res.status).toBe(200);

  const [sentUrl, init] = fetchSpy.mock.calls[0] as [string, RequestInit];
  expect(sentUrl).toBe("https://api.resend.com/emails");
  const sentBody = JSON.parse(init.body as string);
  expect(sentBody.to).toEqual(["connor@grayyachts.com"]);

  fetchSpy.mockRestore();
});

it("does not forward to the sell engine when storage is unconfigured", async () => {
  vi.stubEnv("RESEND_API_KEY", "test-key");
  vi.spyOn(global, "fetch").mockResolvedValue(new Response(JSON.stringify({ id: "email_1" }), { status: 200 }));

  const res = await post(lead, { "cf-connecting-ip": "203.0.113.30" });

  expect(res.status).toBe(200);
  expect(forwardToSellEngine).not.toHaveBeenCalled();
});

it("forwards the saved lead to the sell engine after a successful insert", async () => {
  vi.stubEnv("RESEND_API_KEY", "test-key");
  vi.mocked(storageConfigured).mockReturnValue(true);
  vi.mocked(insertLead).mockResolvedValue("lead-123");
  vi.mocked(attachPhotos).mockResolvedValue(undefined);
  vi.spyOn(global, "fetch").mockResolvedValue(new Response(JSON.stringify({ id: "email_1" }), { status: 200 }));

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
  vi.stubEnv("RESEND_API_KEY", "test-key");
  vi.mocked(storageConfigured).mockReturnValue(true);
  vi.mocked(insertLead).mockResolvedValue("lead-123");
  vi.mocked(attachPhotos).mockResolvedValue(undefined);
  vi.mocked(forwardToSellEngine).mockRejectedValue(new Error("boom"));
  vi.spyOn(global, "fetch").mockResolvedValue(new Response(JSON.stringify({ id: "email_1" }), { status: 200 }));

  const res = await post(lead, { "cf-connecting-ip": "203.0.113.32" });

  expect(res.status).toBe(200);
  expect(await res.json()).toMatchObject({ ok: true, lead_id: "lead-123" });
});

it("accepts up to 10 photos and ignores the 11th", async () => {
  vi.stubEnv("RESEND_API_KEY", "test-key");
  const fetchSpy = vi.spyOn(global, "fetch").mockResolvedValue(new Response(JSON.stringify({ id: "email_1" }), { status: 200 }));

  const tinyJpegBase64 = "/9j/4AAQSkZJRg=="; // short but matches the JPEG-base64 shape the route validates against
  const photos = Array.from({ length: 11 }, (_, i) => ({ filename: `yacht-${i + 1}.jpg`, content: tinyJpegBase64 }));

  const res = await post({ ...lead, photos }, { "cf-connecting-ip": "203.0.113.40" });
  expect(res.status).toBe(200);

  const [, init] = fetchSpy.mock.calls[0] as [string, RequestInit];
  const sentBody = JSON.parse(init.body as string);
  expect(sentBody.attachments).toHaveLength(10);
});

it("saves a typed question with faq_consent=false when the box is left unticked, and still emails", async () => {
  vi.stubEnv("RESEND_API_KEY", "test-key");
  vi.mocked(storageConfigured).mockReturnValue(true);
  vi.mocked(insertLead).mockResolvedValue("lead-200");
  vi.mocked(attachPhotos).mockResolvedValue(undefined);
  const fetchSpy = vi.spyOn(global, "fetch").mockResolvedValue(new Response(JSON.stringify({ id: "email_1" }), { status: 200 }));

  const res = await post({ ...lead, faq_question: "How long does it usually take to sell?" }, { "cf-connecting-ip": "203.0.113.60" });

  expect(res.status).toBe(200);
  expect(insertWebsiteQuestion).toHaveBeenCalledTimes(1);
  const call = vi.mocked(insertWebsiteQuestion).mock.calls[0][0];
  expect(call.question).toBe("How long does it usually take to sell?");
  expect(call.consent.faq_consent).toBe(false);
  expect(call.source).toBe("sell_quiz");
  expect(call.valuationLeadId).toBe("lead-200");
  expect(fetchSpy).toHaveBeenCalledTimes(1); // email still sent

  const [, init] = fetchSpy.mock.calls[0] as [string, RequestInit];
  const sentBody = JSON.parse(init.body as string);
  expect(sentBody.html).toContain("How long does it usually take to sell?");
});

it("saves a typed question with faq_consent=true when ticked with the current version", async () => {
  vi.stubEnv("RESEND_API_KEY", "test-key");
  vi.mocked(storageConfigured).mockReturnValue(true);
  vi.mocked(insertLead).mockResolvedValue("lead-201");
  vi.mocked(attachPhotos).mockResolvedValue(undefined);
  vi.spyOn(global, "fetch").mockResolvedValue(new Response(JSON.stringify({ id: "email_1" }), { status: 200 }));

  const res = await post(
    { ...lead, faq_question: "Do you handle paperwork?", faq_consent: true, faq_consent_version: FAQ_CONSENT_VERSION },
    { "cf-connecting-ip": "203.0.113.61" },
  );

  expect(res.status).toBe(200);
  const call = vi.mocked(insertWebsiteQuestion).mock.calls[0][0];
  expect(call.consent.faq_consent).toBe(true);
});

it("does not insert a website question when no question was typed", async () => {
  vi.stubEnv("RESEND_API_KEY", "test-key");
  vi.mocked(storageConfigured).mockReturnValue(true);
  vi.mocked(insertLead).mockResolvedValue("lead-202");
  vi.mocked(attachPhotos).mockResolvedValue(undefined);
  vi.spyOn(global, "fetch").mockResolvedValue(new Response(JSON.stringify({ id: "email_1" }), { status: 200 }));

  const res = await post(lead, { "cf-connecting-ip": "203.0.113.62" });

  expect(res.status).toBe(200);
  expect(insertWebsiteQuestion).not.toHaveBeenCalled();
});

it("still returns success and still emails when the question store fails", async () => {
  vi.stubEnv("RESEND_API_KEY", "test-key");
  vi.mocked(storageConfigured).mockReturnValue(true);
  vi.mocked(insertLead).mockResolvedValue("lead-203");
  vi.mocked(attachPhotos).mockResolvedValue(undefined);
  vi.mocked(insertWebsiteQuestion).mockRejectedValue(new Error("boom"));
  const fetchSpy = vi.spyOn(global, "fetch").mockResolvedValue(new Response(JSON.stringify({ id: "email_1" }), { status: 200 }));

  const res = await post({ ...lead, faq_question: "Still works?" }, { "cf-connecting-ip": "203.0.113.63" });

  expect(res.status).toBe(200);
  expect(await res.json()).toMatchObject({ ok: true, lead_id: "lead-203" });
  expect(fetchSpy).toHaveBeenCalledTimes(1);
});

it("never includes name/email/phone in the website-question insert, and never adds faq_* to the lead insert", async () => {
  vi.stubEnv("RESEND_API_KEY", "test-key");
  vi.mocked(storageConfigured).mockReturnValue(true);
  vi.mocked(insertLead).mockResolvedValue("lead-204");
  vi.mocked(attachPhotos).mockResolvedValue(undefined);
  vi.spyOn(global, "fetch").mockResolvedValue(new Response(JSON.stringify({ id: "email_1" }), { status: 200 }));

  await post({ ...lead, faq_question: "Any discounts?" }, { "cf-connecting-ip": "203.0.113.64" });

  const questionCall = vi.mocked(insertWebsiteQuestion).mock.calls[0][0];
  for (const pii of ["name", "email", "phone"]) expect(Object.keys(questionCall)).not.toContain(pii);

  const leadInsertArg = vi.mocked(insertLead).mock.calls[0][0] as { attribution: Record<string, unknown> };
  expect(Object.keys(leadInsertArg.attribution).some((k) => k.startsWith("faq_"))).toBe(false);
});

it("includes Price goal in ORDER so it is length-clamped and reaches the notification email", async () => {
  vi.stubEnv("RESEND_API_KEY", "test-key");
  const fetchSpy = vi.spyOn(global, "fetch").mockResolvedValue(new Response(JSON.stringify({ id: "email_1" }), { status: 200 }));

  const res = await post({ ...lead, price_goal: "$250,000 – $500,000" }, { "cf-connecting-ip": "203.0.113.70" });

  expect(res.status).toBe(200);
  const [, init] = fetchSpy.mock.calls[0] as [string, RequestInit];
  const sentBody = JSON.parse(init.body as string);
  expect(sentBody.html).toContain("Price goal");
  expect(sentBody.html).toContain("$250,000 – $500,000");
});

it("builds parsed.price_goal for a band answer and passes it to insertLead", async () => {
  vi.stubEnv("RESEND_API_KEY", "test-key");
  vi.mocked(storageConfigured).mockReturnValue(true);
  vi.mocked(insertLead).mockResolvedValue("lead-300");
  vi.mocked(attachPhotos).mockResolvedValue(undefined);
  vi.spyOn(global, "fetch").mockResolvedValue(new Response(JSON.stringify({ id: "email_1" }), { status: 200 }));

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
  vi.stubEnv("RESEND_API_KEY", "test-key");
  vi.mocked(storageConfigured).mockReturnValue(true);
  vi.mocked(insertLead).mockResolvedValue("lead-301");
  vi.mocked(attachPhotos).mockResolvedValue(undefined);
  vi.spyOn(global, "fetch").mockResolvedValue(new Response(JSON.stringify({ id: "email_1" }), { status: 200 }));

  await post(
    { ...lead, price_goal: "$285,000", price_goal_kind: "typed", price_goal_amount: 285000 },
    { "cf-connecting-ip": "203.0.113.72" },
  );

  const arg = vi.mocked(insertLead).mock.calls[0][0] as unknown as { parsed: { price_goal: { kind: string; amount: number | null } } };
  expect(arg.parsed.price_goal.kind).toBe("typed");
  expect(arg.parsed.price_goal.amount).toBe(285000);
});

it("builds parsed.price_goal with kind not_sure for \"Not sure yet\"", async () => {
  vi.stubEnv("RESEND_API_KEY", "test-key");
  vi.mocked(storageConfigured).mockReturnValue(true);
  vi.mocked(insertLead).mockResolvedValue("lead-302");
  vi.mocked(attachPhotos).mockResolvedValue(undefined);
  vi.spyOn(global, "fetch").mockResolvedValue(new Response(JSON.stringify({ id: "email_1" }), { status: 200 }));

  await post({ ...lead, price_goal: "Not sure yet" }, { "cf-connecting-ip": "203.0.113.73" });

  const arg = vi.mocked(insertLead).mock.calls[0][0] as unknown as { parsed: { price_goal: { kind: string; amount: number | null } } };
  expect(arg.parsed.price_goal).toMatchObject({ kind: "not_sure", amount: null });
});

it("drops the price goal (parsed: null) when price_goal_kind is typed but the amount is garbage and the answer matches no band", async () => {
  vi.stubEnv("RESEND_API_KEY", "test-key");
  vi.mocked(storageConfigured).mockReturnValue(true);
  vi.mocked(insertLead).mockResolvedValue("lead-303");
  vi.mocked(attachPhotos).mockResolvedValue(undefined);
  vi.spyOn(global, "fetch").mockResolvedValue(new Response(JSON.stringify({ id: "email_1" }), { status: 200 }));

  await post(
    { ...lead, price_goal: "$285,000", price_goal_kind: "typed", price_goal_amount: "not-a-number" },
    { "cf-connecting-ip": "203.0.113.74" },
  );

  const arg = vi.mocked(insertLead).mock.calls[0][0] as { parsed: unknown };
  expect(arg.parsed).toBeNull();
});

it("passes parsed: null when no price_goal answer was submitted at all", async () => {
  vi.stubEnv("RESEND_API_KEY", "test-key");
  vi.mocked(storageConfigured).mockReturnValue(true);
  vi.mocked(insertLead).mockResolvedValue("lead-304");
  vi.mocked(attachPhotos).mockResolvedValue(undefined);
  vi.spyOn(global, "fetch").mockResolvedValue(new Response(JSON.stringify({ id: "email_1" }), { status: 200 }));

  await post(lead, { "cf-connecting-ip": "203.0.113.75" });

  const arg = vi.mocked(insertLead).mock.calls[0][0] as { parsed: unknown };
  expect(arg.parsed).toBeNull();
});
