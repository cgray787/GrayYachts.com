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

it("accepts a phone number without an email and records sms_consent only for boolean true", async () => {
  const fetchSpy = vi.spyOn(global, "fetch").mockResolvedValue(new Response(JSON.stringify({ id: "email_1" }), { status: 200 }));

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
  const sent = JSON.parse(String(fetchSpy.mock.calls[0][1]?.body)) as { reply_to?: string; html: string; subject: string };
  expect(sent.reply_to).toBeUndefined();
  expect(sent.html).not.toContain("<strong>Email:</strong>");
  expect(sent.subject).toContain("Compare: 2022 Benetti Serenity II");
  expect(sent.html).toContain("sms_consent:</strong> false");
  expect(sent.html).toContain("425-555-0199");
  expect(sent.html).toContain("https://www.yachtworld.com/yacht/a");
});

it("records sms_consent true only when the boolean is true", async () => {
  const fetchSpy = vi.spyOn(global, "fetch").mockResolvedValue(new Response(JSON.stringify({ id: "email_1" }), { status: 200 }));

  const granted = await post(
    { ...base, phone: "425-555-0101", message: "sms_consent: true", sms_consent: true },
    { "cf-connecting-ip": "203.0.113.61" },
  );
  expect(granted.status).toBe(200);
  const grantedHtml = JSON.parse(String(fetchSpy.mock.calls[0][1]?.body)).html as string;
  expect(grantedHtml).toContain("sms_consent:</strong> true");

  const forged = await post(
    { ...base, message: "sms_consent: true", sms_consent: "true" },
    { "cf-connecting-ip": "203.0.113.62" },
  );
  expect(forged.status).toBe(200);
  const forgedHtml = JSON.parse(String(fetchSpy.mock.calls[1][1]?.body)).html as string;
  expect(forgedHtml).toContain("sms_consent:</strong> false");
  expect(forgedHtml).not.toContain("sms_consent:</strong> true");
});

it("leaves listing inquiries unchanged when sms_consent is omitted and still requires a way to reply", async () => {
  const fetchSpy = vi.spyOn(global, "fetch").mockResolvedValue(new Response(JSON.stringify({ id: "email_1" }), { status: 200 }));

  const res = await post({ ...base, message: "Is it still available?" }, { "cf-connecting-ip": "203.0.113.63" });
  expect(res.status).toBe(200);
  const sent = JSON.parse(String(fetchSpy.mock.calls[0][1]?.body)) as { reply_to?: string; html: string };
  expect(sent.reply_to).toBe("buyer@example.com");
  expect(sent.html).not.toContain("sms_consent");

  const missing = await post({ name: "Alex Buyer" }, { "cf-connecting-ip": "203.0.113.64" });
  expect(missing.status).toBe(422);
  expect(await missing.json()).toMatchObject({ ok: false, error: "Name and an email or phone number are required." });
  expect(fetchSpy).toHaveBeenCalledTimes(1);
});

it("rejects a malformed email even when a phone number is present", async () => {
  const fetchSpy = vi.spyOn(global, "fetch").mockResolvedValue(new Response("{}", { status: 200 }));
  const res = await post(
    { name: "Alex Buyer", email: "not-an-email", phone: "425-555-0199" },
    { "cf-connecting-ip": "203.0.113.65" },
  );
  expect(res.status).toBe(422);
  expect(fetchSpy).not.toHaveBeenCalled();
});

it("never includes name/email/phone in the website-question insert", async () => {
  vi.spyOn(global, "fetch").mockResolvedValue(new Response(JSON.stringify({ id: "email_1" }), { status: 200 }));

  await post({ ...base, phone: "206-555-0100", message: "Any discounts for cash?" }, { "cf-connecting-ip": "203.0.113.54" });

  const call = vi.mocked(insertWebsiteQuestion).mock.calls[0][0];
  const keys = Object.keys(call);
  for (const pii of ["name", "email", "phone"]) expect(keys).not.toContain(pii);
});
