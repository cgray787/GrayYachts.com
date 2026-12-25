// SE-210: a /sell lead must not be lost when the lead database is down.
// The real valuation store, lost-lead store and Gmail sender run here; only
// fetch and the Cloudflare bindings are fake, so nothing touches the network.
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { fakeLimiterNamespace } from "@/test/limiter-namespace";
import { resetGmailTokenCache } from "@/lib/gmail-send";

const mocks = vi.hoisted(() => ({ context: vi.fn() }));
vi.mock("@opennextjs/cloudflare", () => ({ getCloudflareContext: mocks.context }));

const DB = "https://db.example.test";
const LEAD_ID = "3f2b8c1e-9a4d-4e7b-8c2a-5d6f7a8b9c0d";
const jpeg = Buffer.from([0xff, 0xd8, 0xff, 0xe0, 1, 2, 3, 4]).toString("base64");
const lead = {
  name: "Test Owner",
  email: "owner@example.com",
  phone: "+1 206 555 0100",
  intent: "Ready to list now",
  timeframe: "Within 3 months",
  length: "40 - 50'",
  brand: "Axopar",
  year_make_model: "2021 Axopar 37",
  location: "Anacortes, WA",
  existing_listing_url: "https://example.com/my-boat",
  engine_hours: "500",
  condition: "Used",
  price_goal: "$285,000",
  faq_question: "How long does it take?",
  faq_consent: true,
  faq_consent_version: "faq-question-2026-12-09",
  sms_opt_in: true,
  sms_consent_version: "valuation-inquiry-sms-2026-10-18",
  utm_source: "facebook",
  photos: [{ filename: "a.jpg", content: jpeg }, { filename: "a.jpg", content: jpeg }],
};
const SECRETS = [lead.name, lead.email, lead.phone, lead.faq_question, "test-refresh-token", "service-key"];

type Put = { key: string; bytes: Buffer; contentType: string };
let puts: Put[];
let put: ReturnType<typeof vi.fn>;
let logs: string[];
let insert: (init: RequestInit) => Promise<Response>;
let gmail: () => Promise<Response>;
let fetchSpy: { mock: { calls: unknown[][] } };

beforeEach(() => {
  vi.resetModules();
  resetGmailTokenCache();
  puts = [];
  put = vi.fn(async (key: string, value: ArrayBuffer, options: { httpMetadata: { contentType: string } }) => {
    puts.push({ key, bytes: Buffer.from(value), contentType: options.httpMetadata.contentType });
  });
  mocks.context.mockReset().mockImplementation(async () => ({
    env: { RATE_LIMITER: fakeLimiterNamespace(), YACHT_PHOTOS: { put, get: async () => null } },
  }));
  vi.stubEnv("NEXT_PUBLIC_SUPABASE_URL", DB);
  vi.stubEnv("SUPABASE_SERVICE_ROLE_KEY", "service-key");
  vi.stubEnv("GMAIL_OAUTH_CLIENT_ID", "test-client-id");
  vi.stubEnv("GMAIL_OAUTH_CLIENT_SECRET", "test-client-secret");
  vi.stubEnv("GMAIL_REFRESH_TOKEN_GRAYYACHTS", "test-refresh-token");
  vi.stubEnv("GY_OWNER_EMAIL", "");
  logs = [];
  for (const level of ["log", "error", "warn"] as const) {
    vi.spyOn(console, level).mockImplementation((...args) => { logs.push(args.map(String).join(" ")); });
  }
  insert = async () => Response.json([{ id: LEAD_ID }]);
  gmail = async () => Response.json({ id: "gmail-1" });
  fetchSpy = vi.spyOn(global, "fetch").mockImplementation((async (input: string, init: RequestInit) => {
    const url = String(input);
    if (url.startsWith(`${DB}/rest/v1/valuation_leads`) && init.method === "POST") return insert(init);
    if (url.startsWith(DB)) return Response.json([]);
    if (url.includes("oauth2.googleapis.com")) return Response.json({ access_token: "access-token", expires_in: 3600 });
    if (url.includes("gmail/v1")) return gmail();
    throw new Error("unexpected fetch");
  }) as unknown as typeof fetch);
});
afterEach(() => {
  vi.useRealTimers();
  vi.restoreAllMocks();
  vi.unstubAllEnvs();
});

async function post(body: unknown = lead) {
  const { POST } = await import("./route");
  return POST(new Request("https://grayyachts.com/api/valuation", {
    method: "POST",
    headers: { "content-type": "application/json", "cf-connecting-ip": "203.0.113.200" },
    body: JSON.stringify(body),
  }));
}

const gmailCalls = () => fetchSpy.mock.calls.filter((c: unknown[]) => String(c[0]).includes("gmail/v1"));
const googleCalls = () => fetchSpy.mock.calls.filter((c: unknown[]) => String(c[0]).includes("googleapis.com"));

function mime() {
  const { raw } = JSON.parse(String((gmailCalls()[0][1] as RequestInit).body)) as { raw: string };
  return Buffer.from(raw, "base64url").toString("utf8");
}
function alertHtml() {
  return mime().split(/\r\n\r\n/)
    .map((chunk) => chunk.split(/\r\n--/)[0].replace(/\r\n/g, ""))
    .filter((chunk) => /^[A-Za-z0-9+/=]+$/.test(chunk))
    .map((chunk) => Buffer.from(chunk, "base64").toString("utf8"))
    .find((part) => part.includes("<div")) ?? "";
}
const record = () => JSON.parse(puts.find((p) => p.key.endsWith("/lead.json"))!.bytes.toString("utf8"));

async function expectSavedAndAlerted(res: Response) {
  expect(res.status).toBe(200);
  expect(await res.json()).toEqual({ ok: true, lead_id: null });
  expect(puts).toHaveLength(3);
  expect(gmailCalls()).toHaveLength(1);
  expect(mime()).toContain("To: connor@grayyachts.com");
  expect(alertHtml()).toContain("This lead was NOT saved to Command Center.");
  expect(alertHtml()).toContain("A private copy was saved");
}

function expectNothingPrivateLogged() {
  for (const secret of SECRETS) expect(logs.join("\n")).not.toContain(secret);
}

describe("save failures", () => {
  it("gives the insert 8 seconds, then keeps the lead when it times out", async () => {
    const asked: number[] = [];
    const real = AbortSignal.timeout.bind(AbortSignal);
    vi.spyOn(AbortSignal, "timeout").mockImplementation((ms) => {
      asked.push(ms);
      return real(ms === 8000 ? 5 : ms);
    });
    // A database that never answers: only the abort signal ends the request.
    insert = (init) => new Promise((_, reject) => {
      const signal = init.signal!;
      // AbortSignal.timeout does not hold the event loop open by itself.
      const hold = setTimeout(() => reject(new Error("insert was never aborted")), 2000);
      signal.addEventListener("abort", () => { clearTimeout(hold); reject(signal.reason); });
    });

    await expectSavedAndAlerted(await post());
    expect(asked[0]).toBe(8000);
    expect(logs.join("\n")).toContain("lead insert failed TimeoutError");
    expectNothingPrivateLogged();
  });

  it.each([
    ["a 500", async () => new Response(`Failing row contains (${lead.name}, ${lead.email})`, { status: 500 })],
    ["a network error", async () => { throw new TypeError(`fetch failed for ${lead.email}`); }],
    ["an unreadable 2xx", async () => new Response("<html>maintenance</html>", { status: 200 })],
    ["a 2xx that is not a row list", async () => Response.json({ message: "paused" })],
  ])("keeps the lead on %s without logging it", async (_label, reply) => {
    insert = reply as typeof insert;
    await expectSavedAndAlerted(await post());
    expectNothingPrivateLogged();
  });

  it("treats unconfigured storage as a failed save", async () => {
    vi.stubEnv("SUPABASE_SERVICE_ROLE_KEY", "");
    await expectSavedAndAlerted(await post());
    expect(fetchSpy.mock.calls.some((c: unknown[]) => String(c[0]).startsWith(DB))).toBe(false);
  });

  it("copies the whole lead, photos included, under lost-leads/", async () => {
    insert = async () => new Response("down", { status: 503 });
    await post();

    const folder = puts[0].key.replace(/\/lead\.json$/, "");
    expect(folder).toMatch(/^lost-leads\/valuation\/\d{4}-\d\d-\d\dT[\d:.]+Z-[0-9a-f-]{36}$/);
    expect(puts.map((p) => p.key)).toEqual([`${folder}/lead.json`, `${folder}/photo-1.jpg`, `${folder}/photo-2.jpg`]);
    expect(puts[1]).toMatchObject({ contentType: "image/jpeg", bytes: Buffer.from(jpeg, "base64") });

    const saved = record();
    expect(saved).toMatchObject({
      name: lead.name,
      email: lead.email,
      phone: lead.phone,
      location: lead.location,
      existing_listing_url: lead.existing_listing_url,
      faq_question: lead.faq_question,
      attribution: { utm_source: "facebook" },
      consent: { sms_consent: "true", faq_consent: true, faq_consent_version: lead.faq_consent_version },
      photos: [{ key: `${folder}/photo-1.jpg`, filename: "a.jpg" }, { key: `${folder}/photo-2.jpg`, filename: "a.jpg" }],
    });
    for (const key of ["intent", "timeframe", "length", "brand", "year_make_model", "engine_hours", "condition", "price_goal"] as const) {
      expect(saved.answers[key], key).toBe(lead[key]);
    }
    expect(Date.parse(saved.received_at)).not.toBeNaN();
    expect(saved.submitted.photos).toBeUndefined();
  });

  it("puts the lead details and photos in the alert", async () => {
    insert = async () => new Response("down", { status: 500 });
    await post();
    const html = alertHtml();
    for (const text of [lead.name, lead.email, lead.year_make_model, lead.location, lead.faq_question]) {
      expect(html).toContain(text);
    }
    expect(html).not.toContain("Open Seller Inquries");
    expect(mime().match(/Content-Disposition: attachment/g)).toHaveLength(2);
    expect(mime()).toContain("Reply-To: owner@example.com");
    expect(html).toContain("Reply to this email to answer Test directly.");
    expect(html).not.toContain("will not reach the seller");
  });

  it("sends one alert, not two, when owner email is switched on", async () => {
    vi.stubEnv("GY_OWNER_EMAIL", "on");
    insert = async () => new Response("down", { status: 500 });
    await expectSavedAndAlerted(await post());
  });
});

describe("unchanged paths", () => {
  it("a duplicate dropped by the trigger: no copy, no alert", async () => {
    insert = async () => Response.json([], { status: 201 });
    const res = await post();
    expect(res.status).toBe(200);
    expect(await res.json()).toEqual({ ok: true, lead_id: null });
    expect(put).not.toHaveBeenCalled();
    expect(googleCalls()).toHaveLength(0);
  });

  it("a normal save: no copy, owner email still suppressed", async () => {
    const res = await post();
    expect(res.status).toBe(200);
    expect(await res.json()).toEqual({ ok: true, lead_id: LEAD_ID });
    expect(put).not.toHaveBeenCalled();
    expect(googleCalls()).toHaveLength(0);
  });
});

describe("when a fallback fails too", () => {
  beforeEach(() => { insert = async () => new Response("down", { status: 500 }); });

  it("succeeds on the copy alone when the alert fails", async () => {
    gmail = async () => new Response(lead.email, { status: 500 });
    const res = await post();
    expect(res.status).toBe(200);
    expect(puts).toHaveLength(3);
    expectNothingPrivateLogged();
  });

  it("succeeds on the alert alone when the copy fails", async () => {
    put.mockRejectedValue(new Error(`R2 down ${lead.email}`));
    const res = await post();
    expect(res.status).toBe(200);
    expect(alertHtml()).toContain("The private copy was NOT saved either.");
    expectNothingPrivateLogged();
  });

  it("tells the alert reader when only part of the copy was saved", async () => {
    put.mockImplementation(async (key: string) => {
      if (key.endsWith("photo-2.jpg")) throw new Error("R2 hiccup");
    });
    expect((await post()).status).toBe(200);
    expect(alertHtml()).toContain("is incomplete");
  });

  it.each([
    ["nothing was copied", () => put.mockRejectedValue(new Error("R2 down"))],
    ["the copy is missing a photo", () => put.mockImplementation(async (key: string) => {
      if (key.endsWith("photo-2.jpg")) throw new Error("R2 hiccup");
    })],
  ])("returns 503 when the alert fails and %s", async (_label, breakStorage) => {
    breakStorage();
    gmail = async () => new Response("no", { status: 500 });
    const res = await post();
    expect(res.status).toBe(503);
    expect(await res.json()).toEqual({ ok: false, error: "lead_not_saved" });
  });

  it.each([
    ["the bucket lookup", () => {
      const context = mocks.context.getMockImplementation()!;
      // First lookup is the rate limiter; the second is the bucket and hangs.
      mocks.context.mockImplementationOnce(context).mockImplementation(() => new Promise(() => {}));
    }],
    ["every put", () => put.mockImplementation(() => new Promise(() => {}))],
  ])("does not hang on %s", async (_label, hang) => {
    vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout"] });
    hang();
    const pending = post();
    await vi.dynamicImportSettled();
    await vi.advanceTimersByTimeAsync(10_000);
    expect((await pending).status).toBe(200);
    expect(alertHtml()).toContain("NOT saved either");
  });

  it("does not hang on the alert", async () => {
    vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout"] });
    put.mockRejectedValue(new Error("R2 down"));
    gmail = () => new Promise(() => {});
    const pending = post();
    await vi.dynamicImportSettled();
    await vi.advanceTimersByTimeAsync(20_000);
    expect((await pending).status).toBe(503);
  });

  it.each([
    ["an empty id", () => Response.json({ id: "" })],
    ["no id", () => Response.json({})],
    ["an unreadable reply", () => new Response("ok")],
    ["an object id", () => Response.json({ id: {} })],
    ["a blank id", () => Response.json({ id: "   " })],
    ["a numeric id", () => Response.json({ id: 7 })],
    ["an array id", () => Response.json({ id: [] })],
  ])("does not count an alert answered with %s as sent", async (_label, reply) => {
    gmail = async () => reply();
    put.mockRejectedValue(new Error("R2 down"));
    const res = await post();
    expect(res.status).toBe(503);
    expect(await res.json()).toEqual({ ok: false, error: "lead_not_saved" });
  });

  it("succeeds on a complete copy when the alert is unconfirmed", async () => {
    gmail = async () => Response.json({});
    expect((await post()).status).toBe(200);
  });
});

describe("when Gmail is not configured", () => {
  beforeEach(() => { vi.stubEnv("GMAIL_REFRESH_TOKEN_GRAYYACHTS", ""); });

  it.each([
    ["saved", () => Response.json([{ id: LEAD_ID }])],
    ["a duplicate", () => Response.json([])],
  ])("still reports the error, with no copy, when the lead was %s", async (_label, reply) => {
    insert = async () => reply();
    const res = await post();
    expect(res.status).toBe(500);
    expect(await res.json()).toEqual({ ok: false, error: "mailer_unconfigured" });
    expect(fetchSpy.mock.calls.some((c: unknown[]) => String(c[0]) === `${DB}/rest/v1/valuation_leads`)).toBe(true);
    expect(put).not.toHaveBeenCalled();
    expect(googleCalls()).toHaveLength(0);
  });

  it("succeeds when an unsaved lead has a complete private copy", async () => {
    insert = async () => new Response("down", { status: 500 });
    const res = await post();
    expect(res.status).toBe(200);
    expect(await res.json()).toEqual({ ok: true, lead_id: null });
    expect(puts).toHaveLength(3);
    expect(googleCalls()).toHaveLength(0);
  });

  it.each(["/lead.json", "/photo-2.jpg", ""])("fails when an unsaved lead's copy loses %j", async (suffix) => {
    insert = async () => new Response("down", { status: 500 });
    put.mockImplementation(async (key: string) => {
      if (key.endsWith(suffix)) throw new Error("R2 down");
    });
    const res = await post();
    expect(res.status).toBe(500);
    expect((await res.json()).ok).toBe(false);
  });
});

describe("insert replies", () => {
  it.each([
    ["a numeric id", [{ id: 7 }]],
    ["a blank id", [{ id: "  " }]],
    ["an empty id", [{ id: "" }]],
    ["an object id", [{ id: {} }]],
    ["a null row", [null]],
    ["a non-uuid id", [{ id: "bad-id" }]],
  ])("treats %s as a failed save", async (_label, rows) => {
    insert = async () => Response.json(rows);
    await expectSavedAndAlerted(await post());
  });

  it.each([204, 201, 200])("treats an empty %i as a duplicate", async (status) => {
    insert = async () => new Response(null, { status });
    const res = await post();
    expect(res.status).toBe(200);
    expect(await res.json()).toEqual({ ok: true, lead_id: null });
    expect(put).not.toHaveBeenCalled();
    expect(googleCalls()).toHaveLength(0);
  });
});

describe("what the copy and alert carry", () => {
  beforeEach(() => { insert = async () => new Response("down", { status: 500 }); });

  const photoPuts = () => puts.filter((p) => p.key.endsWith(".jpg"));

  it("copies photos the email size cap dropped", async () => {
    const big = `/9j/${"A".repeat(8 * 1024 * 1024)}`;
    const photos = [big, big, big, jpeg].map((content) => ({ filename: "a.jpg", content }));
    expect((await post({ ...lead, photos })).status).toBe(200);
    expect(mime().match(/Content-Disposition: attachment/g)).toHaveLength(2);
    expect(photoPuts()).toHaveLength(4);
    expect(record().photos).toHaveLength(4);
  });

  it("copies photos past the tenth, skipping invalid ones", async () => {
    const photos = [{ filename: "x.png", content: "not-a-jpeg" }, ...Array(12).fill({ content: jpeg })];
    await post({ ...lead, photos });
    expect(photoPuts()).toHaveLength(12);
    expect(alertHtml()).toContain("A private copy was saved");
  });

  it("does not call the copy complete past its own photo bound", async () => {
    gmail = async () => new Response("no", { status: 500 });
    const res = await post({ ...lead, photos: Array(51).fill({ content: jpeg }) });
    expect(res.status).toBe(503);
    expect(photoPuts()).toHaveLength(50);
    expect(record().photos_omitted).toBe(1);
  });

  it.each(["one,two@example.org", "a;b@example.org", "owner(x)@example.org", "seller@b\u00fccher.test", "s\u00e9ller@example.org"])(
    "still alerts, without Reply-To, for %j",
    async (email) => {
      const res = await post({ ...lead, email });
      expect(res.status).toBe(200);
      expect(gmailCalls()).toHaveLength(1);
      expect(mime()).not.toContain("Reply-To:");
      expect(alertHtml()).toContain(email);
      expect(alertHtml()).toContain("Replying to this email will not reach the seller. Use the contact details above.");
      expect(alertHtml()).not.toContain("Reply to this email to answer");
      expect(record().email).toBe(email);
    },
  );

  it("stamps the copy with when the request arrived, not when the insert gave up", async () => {
    vi.useFakeTimers({ toFake: ["Date"] });
    vi.setSystemTime(new Date("2026-12-25T10:00:00.000Z"));
    insert = async () => {
      vi.setSystemTime(new Date("2026-12-25T10:00:08.000Z"));
      return new Response("down", { status: 500 });
    };
    await post();
    expect(record()).toMatchObject({
      received_at: "2026-12-25T10:00:00.000Z",
      consent: { sms_consent_at: "2026-12-25T10:00:00.000Z", faq_consent_at: "2026-12-25T10:00:00.000Z" },
    });
    expect(puts[0].key).toContain("/2026-12-25T10:00:00.000Z-");
  });
});

describe("route logs carry names and status only", () => {
  const leaky = () => Object.assign(new TypeError(`boom for ${lead.name} ${lead.email} ${lead.faq_question}`), { status: 502 });

  it("sell-engine forward and website question failures", async () => {
    vi.doMock("@/lib/sell-engine-forward", () => ({ forwardToSellEngine: async () => { throw leaky(); } }));
    vi.doMock("@/lib/website-questions-store", () => ({ insertWebsiteQuestion: async () => { throw leaky(); } }));
    try {
      expect((await post()).status).toBe(200);
      await vi.waitFor(() => expect(logs.join("\n")).toContain("sell-engine forward failed unexpectedly TypeError 502"));
      expect(logs.join("\n")).toContain("website question insert failed unexpectedly TypeError 502");
      expectNothingPrivateLogged();
    } finally {
      vi.doUnmock("@/lib/sell-engine-forward");
      vi.doUnmock("@/lib/website-questions-store");
    }
  });

  it("never logs a custom error name", async () => {
    const named = () => Object.assign(new Error("boom"), { name: `${lead.name} ${lead.email}`, status: 418 });
    insert = async () => { throw named(); };
    put.mockRejectedValue(named());
    expect((await post()).status).toBe(200);
    expect(logs.join("\n")).toContain("lead insert failed unknown error 418");
    expect(logs.join("\n")).toContain("private lead copy incomplete 3 unknown error");
    expectNothingPrivateLogged();
  });

  it("never logs a custom name when the whole copy throws", async () => {
    const { saveLostLead } = await import("@/lib/lost-lead-store");
    mocks.context.mockRejectedValue(Object.assign(new Error("boom"), { name: lead.email }));
    expect(await saveLostLead({}, [], new Date())).toBe("failed");
    expect(logs.join("\n")).toContain("private lead copy failed unknown error");
    expectNothingPrivateLogged();
  });

  it.each(["Error", "TypeError", "RangeError", "SyntaxError", "AbortError", "TimeoutError", "DOMException"])(
    "keeps the standard name %s",
    async (name) => {
      const { safeErrorName } = await import("@/lib/lost-lead-store");
      expect(safeErrorName(Object.assign(new Error("boom"), { name }))).toBe(name);
    },
  );

  it("a failed normal owner email", async () => {
    vi.stubEnv("GY_OWNER_EMAIL", "on");
    gmail = async () => { throw leaky(); };
    expect((await post()).status).toBe(200);
    expect(logs.join("\n")).toContain("gmail send failed unknown error");
    expectNothingPrivateLogged();
  });
});

describe("the private copy is not publicly readable", () => {
  async function read(path: string) {
    const get = vi.fn(async () => ({ arrayBuffer: async () => new ArrayBuffer(4), httpMetadata: { contentType: "image/jpeg" } }));
    mocks.context.mockImplementation(async () => ({ env: { YACHT_PHOTOS: { get } } }));
    const { GET } = await import("../listings/photos/[...key]/route");
    const res = await GET(new Request("https://grayyachts.com/"), { params: Promise.resolve({ key: path.split("/") }) });
    return { res, get };
  }

  it.each([
    "lost-leads/valuation/x/photo-1.jpg",
    "lost-leads/valuation/x/lead.json",
    "LOST-LEADS/valuation/x/photo-1.jpg",
    "Lost-Leads/Valuation/x/photo-1.jpg",
    " lost-leads /valuation/x/photo-1.jpg",
    "lost-leads",
    "LOST-LEADS",
    "lost-leads/",
  ])("blocks %j", async (path) => {
    const { res, get } = await read(path);
    expect(res.status).toBe(400);
    expect(get).not.toHaveBeenCalled();
  });

  // Whether or not the framework decodes params first, a private key is never read.
  it.each([
    "lost-leads%2Fvaluation%2Fx%2Fphoto-1.jpg",
    "%6Cost-leads/valuation/x/photo-1.jpg",
    "lost%2Dleads/valuation/x/photo-1.jpg",
  ])("never reads the private key for encoded %j", async (path) => {
    const { get } = await read(path);
    for (const [key] of get.mock.calls as unknown as [string][]) {
      expect(key.toLowerCase().startsWith("lost-leads/")).toBe(false);
    }
    expect((await read(decodeURIComponent(path))).res.status).toBe(400);
  });

  it("still serves listing photos", async () => {
    expect((await read("listings/boat/1.jpg")).res.status).toBe(200);
  });
});

describe("every other owner email stays off", () => {
  it("inquiry", async () => {
    const { POST } = await import("../inquiry/route");
    const res = await POST(new Request("https://grayyachts.com/api/inquiry", {
      method: "POST",
      body: JSON.stringify({ name: "Buyer", email: "buyer@example.com" }),
    }));
    expect(res.status).toBe(200);
    expect(googleCalls()).toHaveLength(0);
  });

  it("booking", async () => {
    const { sendOwnerAlert } = await import("@/lib/booking/notify");
    await sendOwnerAlert({
      name: "Caller", email: "caller@example.com", phone: "2065550100", boat: "Axopar",
      location: "Seattle", intent: "Selling", slot_start: "2026-12-28T18:00:00.000Z",
    } as never);
    expect(googleCalls()).toHaveLength(0);
    expect(logs.join("\n")).toContain("[owner-email] suppressed");
  });

  it("newsletter stall alert", async () => {
    const { stallAlert } = await import("@/lib/newsletter/generate");
    await stallAlert({
      GMAIL_OAUTH_CLIENT_ID: "a", GMAIL_OAUTH_CLIENT_SECRET: "b", GMAIL_REFRESH_TOKEN_GRAYYACHTS: "c",
      NEWSLETTER_REVIEW_TO: "connor@grayyachts.com", NEWSLETTER_START_DATE: "2026-01-01",
      NEWSLETTER_DB: { prepare: () => ({ first: async () => ({ at: null }) }) },
      RATE_LIMIT: { get: async () => null, put: async () => {} },
    } as never, new Date("2026-12-25T00:00:00Z"));
    expect(googleCalls()).toHaveLength(0);
    expect(logs.join("\n")).toContain("[owner-email] suppressed");
  });
});
