import { getCloudflareContext } from "@opennextjs/cloudflare";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { fakeLimiterNamespace } from "@/test/limiter-namespace";
import { insertWebsiteQuestion } from "@/lib/website-questions-store";
import { FAQ_CONSENT_VERSION } from "@/lib/lead-consent";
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

let ns: ReturnType<typeof fakeLimiterNamespace>;
beforeEach(() => {
  ns = fakeLimiterNamespace();
  vi.mocked(getCloudflareContext).mockResolvedValue({ env: { RATE_LIMITER: ns } } as never);
  vi.mocked(insertWebsiteQuestion).mockResolvedValue(true);
  vi.stubEnv("RESEND_API_KEY", "test-key");
});
afterEach(() => {
  vi.unstubAllEnvs();
  vi.resetAllMocks();
});

it("saves a typed question with faq_consent=false when the box is left unticked, and still emails", async () => {
  const fetchSpy = vi.spyOn(global, "fetch").mockResolvedValue(new Response(JSON.stringify({ id: "email_1" }), { status: 200 }));

  const res = await post({ ...base, message: "Do you list on YachtWorld?" }, { "cf-connecting-ip": "203.0.113.50" });

  expect(res.status).toBe(200);
  expect(await res.json()).toMatchObject({ ok: true });
  expect(insertWebsiteQuestion).toHaveBeenCalledTimes(1);
  const call = vi.mocked(insertWebsiteQuestion).mock.calls[0][0];
  expect(call.question).toBe("Do you list on YachtWorld?");
  expect(call.consent.faq_consent).toBe(false);
  expect(call.source).toBe("contact_form");
  expect(call.valuationLeadId).toBeNull();
  expect(fetchSpy).toHaveBeenCalledTimes(1); // email still sent
});

it("saves a typed question with faq_consent=true when ticked with the current version", async () => {
  vi.spyOn(global, "fetch").mockResolvedValue(new Response(JSON.stringify({ id: "email_1" }), { status: 200 }));

  const res = await post(
    { ...base, message: "Do you handle out-of-state buyers?", faq_consent: true, faq_consent_version: FAQ_CONSENT_VERSION },
    { "cf-connecting-ip": "203.0.113.51" },
  );

  expect(res.status).toBe(200);
  const call = vi.mocked(insertWebsiteQuestion).mock.calls[0][0];
  expect(call.consent.faq_consent).toBe(true);
});

it("does not insert a website question when no message was typed", async () => {
  vi.spyOn(global, "fetch").mockResolvedValue(new Response(JSON.stringify({ id: "email_1" }), { status: 200 }));

  const res = await post({ ...base }, { "cf-connecting-ip": "203.0.113.52" });

  expect(res.status).toBe(200);
  expect(insertWebsiteQuestion).not.toHaveBeenCalled();
});

it("still returns 200 and still sends the email when the question store fails", async () => {
  vi.mocked(insertWebsiteQuestion).mockRejectedValue(new Error("boom"));
  const fetchSpy = vi.spyOn(global, "fetch").mockResolvedValue(new Response(JSON.stringify({ id: "email_1" }), { status: 200 }));

  const res = await post({ ...base, message: "Any discounts for cash?" }, { "cf-connecting-ip": "203.0.113.53" });

  expect(res.status).toBe(200);
  expect(await res.json()).toMatchObject({ ok: true });
  expect(fetchSpy).toHaveBeenCalledTimes(1);
});

it("never includes name/email/phone in the website-question insert", async () => {
  vi.spyOn(global, "fetch").mockResolvedValue(new Response(JSON.stringify({ id: "email_1" }), { status: 200 }));

  await post({ ...base, phone: "206-555-0100", message: "Any discounts for cash?" }, { "cf-connecting-ip": "203.0.113.54" });

  const call = vi.mocked(insertWebsiteQuestion).mock.calls[0][0];
  const keys = Object.keys(call);
  for (const pii of ["name", "email", "phone"]) expect(keys).not.toContain(pii);
});
