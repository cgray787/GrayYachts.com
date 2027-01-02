// SE-210: what happens when a /sell lead was not saved or not released. The alert
// to Connor has its own switch, on in this file unless a test says otherwise.
// The real valuation store, backup store and Gmail sender run here; only fetch
// and the Cloudflare bindings are fake, so nothing touches the network.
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
  brand: "Axopar",
  year_make_model: "2021 Axopar 37",
  location: "Anacortes, WA",
  faq_question: "How long does it take?",
  sms_opt_in: true,
  sms_consent_version: "valuation-inquiry-sms-2026-10-18",
  utm_source: "facebook",
  photos: [{ filename: "a.jpg", content: jpeg }],
};
const SECRETS = [lead.name, lead.email, lead.phone, lead.faq_question, "test-refresh-token", "service-key"];

let puts: { key: string; bytes: Buffer }[];
let put: ReturnType<typeof vi.fn>;
let logs: string[];
let insert: (init: RequestInit) => Promise<Response>;
let attach: () => Promise<Response>;
let gmail: () => Promise<Response>;
let fetchSpy: { mock: { calls: unknown[][] } };

beforeEach(() => {
  vi.resetModules();
  resetGmailTokenCache();
  puts = [];
  put = vi.fn(async (key: string, value: ArrayBuffer) => {
    puts.push({ key, bytes: Buffer.from(value) });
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
  vi.stubEnv("LEAD_SAVE_FAILURE_ALERT", "on");
  logs = [];
  for (const level of ["log", "error", "warn"] as const) {
    vi.spyOn(console, level).mockImplementation((...args) => { logs.push(args.map(String).join(" ")); });
  }
  insert = async () => Response.json([{ id: LEAD_ID }]);
  attach = async () => new Response(null, { status: 204 });
  gmail = async () => Response.json({ id: "gmail-1" });
  fetchSpy = vi.spyOn(global, "fetch").mockImplementation((async (input: string, init: RequestInit) => {
    const url = String(input);
    if (url.startsWith(`${DB}/rest/v1/valuation_leads`) && init.method === "POST") return insert(init);
    if (url.startsWith(`${DB}/rest/v1/valuation_leads`) && init.method === "PATCH") return attach();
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
const record = () => JSON.parse(puts[0].bytes.toString("utf8"));

const NOT_SAVED = "This lead was NOT confirmed as saved in Command Center.";
const NOT_RELEASED = "it was NOT confirmed as released to the auto-reply.";
const QUEUED = "A private backup is queued for automatic restoration";

async function expectBackedUpAndAlerted(res: Response) {
  expect(res.status).toBe(200);
  expect(await res.json()).toEqual({ ok: true, lead_id: null });
  expect(puts).toHaveLength(1);
  expect(puts[0].key).toMatch(/^valuation-leads\/.+\.json$/);
  expect(gmailCalls()).toHaveLength(1);
  expect(mime()).toContain("To: connor@grayyachts.com");
  expect(alertHtml()).toContain(NOT_SAVED);
  expect(alertHtml()).toContain(QUEUED);
}

function expectNothingPrivateLogged() {
  for (const secret of SECRETS) expect(logs.join("\n")).not.toContain(secret);
}

describe("save failures", () => {
  it("gives the route's insert 8 seconds, then keeps the lead when it times out", async () => {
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

    await expectBackedUpAndAlerted(await post());
    expect(asked[0]).toBe(8000);
    expect(logs.join("\n")).toContain("TimeoutError");
    expectNothingPrivateLogged();
  });

  it("leaves recovery's insert at 20 seconds", async () => {
    const timeout = vi.spyOn(AbortSignal, "timeout");
    const { insertLead } = await import("@/lib/valuation-store");
    await insertLead({ name: "A", email: "a@example.com", phone: "1", answers: {}, attribution: {} });
    expect(timeout).toHaveBeenCalledWith(20000);
  });

  it.each([
    ["a 500", async () => new Response(`Failing row contains (${lead.name}, ${lead.email})`, { status: 500 })],
    ["a network error", async () => { throw new TypeError(`fetch failed for ${lead.email}`); }],
    ["an unreadable 2xx", async () => new Response("<html>maintenance</html>", { status: 200 })],
  ])("keeps the lead on %s without logging it", async (_label, reply) => {
    insert = reply as typeof insert;
    await expectBackedUpAndAlerted(await post());
    expectNothingPrivateLogged();
  });

  it.each([400, 409, 422])("says so when the database refuses the lead with %i", async (status) => {
    insert = async () => new Response(lead.email, { status });
    await expectBackedUpAndAlerted(await post());
    expect(alertHtml()).toContain("valuation-leads-refused/");
    expectNothingPrivateLogged();
  });

  it("treats unconfigured storage as a failed save, and still keeps the consent", async () => {
    vi.stubEnv("SUPABASE_SERVICE_ROLE_KEY", "");
    await expectBackedUpAndAlerted(await post());
    expect(fetchSpy.mock.calls.some((c: unknown[]) => String(c[0]).startsWith(DB))).toBe(false);
    expect(record().attribution).toMatchObject({ utm_source: "facebook", sms_consent: "true" });
  });

  it("puts the lead details and photos in the alert", async () => {
    insert = async () => new Response("down", { status: 500 });
    await post();
    const html = alertHtml();
    for (const text of [lead.name, lead.email, lead.year_make_model, lead.location, lead.faq_question]) {
      expect(html).toContain(text);
    }
    expect(html).not.toContain("Open Seller Inquries");
    expect(mime().match(/Content-Disposition: attachment/g)).toHaveLength(1);
    expect(mime()).toContain("Reply-To: owner@example.com");
    expect(html).toContain("Reply to this email to answer Test directly.");
  });

  it("sends one alert, not two, when owner email is switched on", async () => {
    vi.stubEnv("GY_OWNER_EMAIL", "on");
    insert = async () => new Response("down", { status: 500 });
    await expectBackedUpAndAlerted(await post());
  });
});

describe("saved but not released", () => {
  beforeEach(() => { attach = async () => new Response(lead.email, { status: 500 }); });

  it.each(["", "on"])("sends exactly one alert with GY_OWNER_EMAIL=%j", async (setting) => {
    vi.stubEnv("GY_OWNER_EMAIL", setting);
    const res = await post();
    expect(res.status).toBe(200);
    expect((await res.json()).lead_id).toEqual(expect.any(String));
    expect(gmailCalls()).toHaveLength(1);
    expect(alertHtml()).toContain(NOT_RELEASED);
    expect(alertHtml()).toContain(QUEUED);
    expect(alertHtml()).not.toContain(NOT_SAVED);
    expect(alertHtml()).toContain("Open Seller Inquries");
    expectNothingPrivateLogged();
  });

  it("says when no backup was confirmed", async () => {
    put.mockRejectedValue(new Error("R2 down"));
    expect((await post()).status).toBe(200);
    expect(alertHtml()).toContain("No private backup was confirmed.");
  });
});

const OFF = [["missing", undefined], ["off", "off"], ["empty", ""], ["invalid: true", "true"], ["invalid: ON", "ON"], ["invalid: padded", " on "]] as const;
const notSaved = () => { insert = async () => new Response(lead.email, { status: 500 }); };
const notReleased = () => { attach = async () => new Response(lead.email, { status: 500 }); };
const noBackup = () => { put.mockRejectedValue(new Error(`R2 down ${lead.email}`)); };

async function expectRetry(res: Response) {
  expect(res.status).toBe(502);
  expect(await res.json()).toEqual({ ok: false, error: "not_saved" });
  expectNothingPrivateLogged();
}

describe.each(OFF)("failure alert switch %s", (_label, value) => {
  // GY_OWNER_EMAIL=on must not turn it on either.
  beforeEach(() => {
    vi.stubEnv("LEAD_SAVE_FAILURE_ALERT", value);
    vi.stubEnv("GY_OWNER_EMAIL", "on");
  });
  afterEach(() => expect(googleCalls()).toHaveLength(0));

  it.each([["not saved", notSaved], ["not released", notReleased]])("%s, backed up: success, no alert", async (_case, fail) => {
    fail();
    expect((await post()).status).toBe(200);
    expect(puts).toHaveLength(1);
    expectNothingPrivateLogged();
  });

  it("not saved, no backup: retry error and a log with only the lead id", async () => {
    notSaved();
    noBackup();
    await expectRetry(await post());
    expect(logs.join("\n")).toMatch(/LEAD NOT SAVED: .* Lead [0-9a-f-]{36}$/m);
  });

  it("still on hold, no backup: retry error and a log with only the lead id", async () => {
    notReleased();
    noBackup();
    await expectRetry(await post());
    expect(logs.join("\n")).toMatch(new RegExp(`LEAD STILL ON HOLD: .* Lead ${LEAD_ID}$`, "m"));
  });
});

it.each(OFF)("a released lead still sends the normal owner email with the failure switch %s", async (_label, value) => {
  vi.stubEnv("LEAD_SAVE_FAILURE_ALERT", value);
  vi.stubEnv("GY_OWNER_EMAIL", "on");
  expect((await post()).status).toBe(200);
  expect(gmailCalls()).toHaveLength(1);
  expect(alertHtml()).toContain("new valuation request");
  expect(alertHtml()).not.toContain("NOT confirmed");
});

it("ships with the failure alert off", async () => {
  const { readFileSync } = await import("node:fs");
  expect(readFileSync("wrangler.jsonc", "utf8")).toMatch(/"LEAD_SAVE_FAILURE_ALERT": "off"/);
});

it("still on hold, backup and alert both fail: retry error, logged", async () => {
  notReleased();
  noBackup();
  gmail = async () => new Response(lead.email, { status: 500 });
  await expectRetry(await post());
  expect(gmailCalls()).toHaveLength(1);
  expect(logs.join("\n")).toContain(`Lead ${LEAD_ID}`);
});

describe("unchanged paths", () => {
  it("a duplicate the database ignored: no backup, no alert", async () => {
    insert = async () => Response.json([], { status: 201 });
    const res = await post();
    expect(res.status).toBe(200);
    expect((await res.json()).ok).toBe(true);
    expect(put).not.toHaveBeenCalled();
    expect(googleCalls()).toHaveLength(0);
  });

  it("a normal save: no backup, owner email still suppressed", async () => {
    const res = await post();
    expect(res.status).toBe(200);
    expect(await res.json()).toEqual({ ok: true, lead_id: LEAD_ID });
    expect(put).not.toHaveBeenCalled();
    expect(googleCalls()).toHaveLength(0);
  });
});

describe("when a fallback fails too", () => {
  beforeEach(() => { insert = async () => new Response("down", { status: 500 }); });

  it("succeeds on the backup alone when the alert fails", async () => {
    gmail = async () => new Response(lead.email, { status: 500 });
    expect((await post()).status).toBe(200);
    expect(puts).toHaveLength(1);
    expect(logs.join("\n")).toContain("lost-lead alert failed GmailSendError 500");
    expectNothingPrivateLogged();
  });

  it("succeeds on the alert alone when the backup fails", async () => {
    put.mockRejectedValue(new Error(`R2 down ${lead.email}`));
    expect((await post()).status).toBe(200);
    expect(alertHtml()).toContain("No private backup was confirmed.");
    expectNothingPrivateLogged();
  });

  it.each([
    ["an error", () => new Response("no", { status: 500 })],
    ["an empty id", () => Response.json({ id: "" })],
    ["no id", () => Response.json({})],
    ["a blank id", () => Response.json({ id: "   " })],
    ["a numeric id", () => Response.json({ id: 7 })],
  ])("fails when the backup fails and the alert gets %s", async (_label, reply) => {
    gmail = async () => reply();
    put.mockRejectedValue(new Error("R2 down"));
    const res = await post();
    expect(res.status).toBe(502);
    expect(await res.json()).toEqual({ ok: false, error: "not_saved" });
  });

  it.each([
    ["the bucket lookup", () => {
      const context = mocks.context.getMockImplementation()!;
      // First lookup is the rate limiter; the second is the bucket and hangs.
      mocks.context.mockImplementationOnce(context).mockImplementation(() => new Promise(() => {}));
    }],
    ["the backup write", () => put.mockImplementation(() => new Promise(() => {}))],
  ])("does not hang on %s", async (_label, hang) => {
    vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout"] });
    hang();
    const pending = post();
    await vi.dynamicImportSettled();
    await vi.advanceTimersByTimeAsync(30_000);
    expect((await pending).status).toBe(200);
    expect(alertHtml()).toContain("No private backup was confirmed.");
  });

  it("does not hang on the alert", async () => {
    vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout"] });
    put.mockRejectedValue(new Error("R2 down"));
    gmail = () => new Promise(() => {});
    const pending = post();
    await vi.dynamicImportSettled();
    await vi.advanceTimersByTimeAsync(30_000);
    expect((await pending).status).toBe(502);
  });
});

describe("when Gmail is not configured", () => {
  beforeEach(() => { vi.stubEnv("GMAIL_REFRESH_TOKEN_GRAYYACHTS", ""); });

  it.each([
    ["saved", () => Response.json([{ id: LEAD_ID }])],
    ["a duplicate", () => Response.json([])],
  ])("thanks the seller when the lead was released and %s", async (_label, reply) => {
    insert = async () => reply();
    const res = await post();
    expect(res.status).toBe(200);
    expect((await res.json()).ok).toBe(true);
    expect(fetchSpy.mock.calls.some((c: unknown[]) => String(c[0]) === `${DB}/rest/v1/valuation_leads`)).toBe(true);
    expect(put).not.toHaveBeenCalled();
    expect(googleCalls()).toHaveLength(0);
  });

  it("succeeds when an unsaved lead was backed up", async () => {
    insert = async () => new Response("down", { status: 500 });
    const res = await post();
    expect(res.status).toBe(200);
    expect(await res.json()).toEqual({ ok: true, lead_id: null });
    expect(puts).toHaveLength(1);
    expect(googleCalls()).toHaveLength(0);
  });

  it.each([["unsaved", notSaved], ["held", notReleased]])("asks for a retry when an %s lead was not backed up", async (_label, fail) => {
    fail();
    noBackup();
    await expectRetry(await post());
    expect(googleCalls()).toHaveLength(0);
  });

  it("succeeds when a held lead was backed up", async () => {
    notReleased();
    expect((await post()).status).toBe(200);
    expect(puts).toHaveLength(1);
  });
});

it.each(["one,two@example.org", "a;b@example.org", "owner(x)@example.org", "seller@b\u00fccher.test", "s\u00e9ller@example.org"])(
  "still alerts, without Reply-To, for %j",
  async (email) => {
    insert = async () => new Response("down", { status: 500 });
    const res = await post({ ...lead, email });
    expect(res.status).toBe(200);
    expect(gmailCalls()).toHaveLength(1);
    expect(mime()).not.toContain("Reply-To:");
    expect(alertHtml()).toContain(email);
    expect(alertHtml()).toContain("Replying to this email will not reach the seller. Use the contact details above.");
    expect(record().email).toBe(email);
  },
);

describe("route logs carry names and status only", () => {
  const leaky = () => Object.assign(new TypeError(`boom for ${lead.name} ${lead.email} ${lead.faq_question}`), { status: 502 });

  it("sell-engine forward and website question failures", async () => {
    vi.doMock("@/lib/sell-engine-forward", () => ({ forwardToSellEngine: async () => { throw leaky(); } }));
    vi.doMock("@/lib/website-questions-store", () => ({ insertWebsiteQuestion: async () => { throw leaky(); } }));
    try {
      expect((await post()).status).toBe(200);
      await vi.waitFor(() => expect(logs.join("\n")).toContain("follow-up failed TypeError 502"));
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
    expect(logs.join("\n")).toContain("unknown error 418");
    expect(logs.join("\n")).toContain("lead backup failed unknown error");
    expectNothingPrivateLogged();
  });

  it.each(["Error", "TypeError", "RangeError", "SyntaxError", "AbortError", "TimeoutError", "DOMException", "GmailSendError"])(
    "keeps the known name %s",
    async (name) => {
      const { safeErrorName } = await import("@/lib/valuation-backup");
      expect(safeErrorName(Object.assign(new Error("boom"), { name }))).toBe(name);
    },
  );

  it("a failed normal owner email", async () => {
    vi.stubEnv("GY_OWNER_EMAIL", "on");
    gmail = async () => { throw leaky(); };
    expect((await post()).status).toBe(200);
    expect(logs.join("\n")).toContain("gmail send failed GmailSendError");
    expectNothingPrivateLogged();
  });
});

describe("lead backups are not publicly readable", () => {
  async function read(path: string) {
    const get = vi.fn(async () => ({ arrayBuffer: async () => new ArrayBuffer(4), httpMetadata: { contentType: "image/jpeg" } }));
    mocks.context.mockImplementation(async () => ({ env: { YACHT_PHOTOS: { get } } }));
    const { GET } = await import("../listings/photos/[...key]/route");
    const res = await GET(new Request("https://grayyachts.com/"), { params: Promise.resolve({ key: path.split("/") }) });
    return { res, get };
  }

  it.each([
    "valuation-leads/x.json",
    "valuation-leads/x.jpg",
    "VALUATION-LEADS/x.jpg",
    " valuation-leads /x.jpg",
    "valuation-leads",
    "valuation-leads/",
    "valuation-leads-refused/x.jpg",
    "Valuation-Leads-Refused/x.json",
  ])("blocks %j", async (path) => {
    const { res, get } = await read(path);
    expect(res.status).toBe(400);
    expect(get).not.toHaveBeenCalled();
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
