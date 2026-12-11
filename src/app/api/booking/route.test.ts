import { getCloudflareContext } from "@opennextjs/cloudflare";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { fakeLimiterNamespace } from "@/test/limiter-namespace";
import { clearDiscoveryCache } from "@/lib/booking/caldav";
import { insertBookedCall } from "@/lib/booking/store";
import { sendOwnerAlert } from "@/lib/booking/notify";
import { BOOKING_LIMIT } from "@/lib/rate-limit";
import { POST } from "./route";

vi.mock("@opennextjs/cloudflare", () => ({ getCloudflareContext: vi.fn() }));
vi.mock("@/lib/booking/store", () => ({ insertBookedCall: vi.fn() }));
vi.mock("@/lib/booking/notify", async importOriginal => {
  const actual = await importOriginal<typeof import("@/lib/booking/notify")>();
  return { ...actual, sendOwnerAlert: vi.fn() };
});

const PRINCIPAL_XML = `<multistatus xmlns="DAV:"><response><href>/</href>
  <propstat><prop><current-user-principal><href>/1/principal/</href></current-user-principal></prop></propstat>
</response></multistatus>`;
const HOME_XML = `<multistatus xmlns="DAV:" xmlns:c="urn:ietf:params:xml:ns:caldav"><response><href>/1/principal/</href>
  <propstat><prop><c:calendar-home-set><href>https://p42-caldav.icloud.com/1/calendars/</href></c:calendar-home-set></prop></propstat>
</response></multistatus>`;
const CALENDARS_XML = `<multistatus xmlns="DAV:" xmlns:c="urn:ietf:params:xml:ns:caldav"><response>
  <href>/1/calendars/work/</href>
  <propstat><prop><displayname>Bookings</displayname>
    <resourcetype><collection/><c:calendar/></resourcetype>
    <c:supported-calendar-component-set><c:comp name="VEVENT"/></c:supported-calendar-component-set>
  </prop></propstat></response></multistatus>`;

function dav(body: string, url: string, status = 207) {
  const res = new Response(body, { status });
  Object.defineProperty(res, "url", { value: url });
  return res;
}

function reportXml(ics: string) {
  const escaped = ics.replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;");
  return `<multistatus xmlns="DAV:" xmlns:c="urn:ietf:params:xml:ns:caldav"><response>
    <href>/1/calendars/work/a.ics</href>
    <propstat><prop><c:calendar-data>${escaped}</c:calendar-data></prop></propstat>
  </response></multistatus>`;
}

type ServerOptions = { busyIcs?: string; putStatus?: number; reportStatus?: number };

/** Stub global fetch for CalDAV discovery, REPORT and PUT. */
function stubServer(opts: ServerOptions = {}) {
  const calls: { url: string; method: string; body?: string }[] = [];
  const spy = vi.spyOn(global, "fetch").mockImplementation((async (url: string, init?: RequestInit) => {
    const method = (init?.method ?? "GET").toUpperCase();
    calls.push({ url, method, body: init?.body ? String(init.body) : undefined });
    if (method === "PROPFIND" && url === "https://caldav.icloud.com/") return dav(PRINCIPAL_XML, url);
    if (method === "PROPFIND" && url.includes("/principal/")) return dav(HOME_XML, "https://caldav.icloud.com/1/principal/");
    if (method === "PROPFIND") return dav(CALENDARS_XML, "https://p42-caldav.icloud.com/1/calendars/");
    if (method === "REPORT") {
      if ((opts.reportStatus ?? 207) >= 400) return dav("nope", url, opts.reportStatus);
      return dav(reportXml(opts.busyIcs ?? "BEGIN:VCALENDAR\r\nEND:VCALENDAR"), url);
    }
    if (method === "PUT") return new Response("", { status: opts.putStatus ?? 201 });
    return new Response("", { status: 405 });
  }) as unknown as typeof fetch);
  return { spy, calls };
}

/** 2026-10-26 is a Monday; 09:00 PDT is 16:00Z. "Now" is six days earlier. */
const SLOT = "2026-10-26T16:00:00.000Z";
const NOW = new Date("2026-10-20T12:00:00Z");

const valid = {
  name: "Connor Buyer",
  phone: "425-555-0100",
  email: "buyer@example.com",
  boat: "2018 Boston Whaler 280",
  location: "Shilshole Bay Marina, Seattle",
  intent: "selling",
  slot_start: SLOT,
};

function post(body: unknown, headers: Record<string, string> = {}) {
  return POST(
    new Request("https://grayyachts.com/api/booking", {
      method: "POST",
      headers: { "content-type": "application/json", "cf-connecting-ip": "203.0.113.20", ...headers },
      body: typeof body === "string" ? body : JSON.stringify(body),
    }),
  );
}

let ns: ReturnType<typeof fakeLimiterNamespace>;
beforeEach(() => {
  vi.useFakeTimers();
  vi.setSystemTime(NOW);
  clearDiscoveryCache();
  ns = fakeLimiterNamespace();
  vi.mocked(getCloudflareContext).mockResolvedValue({ env: { RATE_LIMITER: ns } } as never);
  vi.mocked(insertBookedCall).mockResolvedValue("row-1");
  vi.mocked(sendOwnerAlert).mockResolvedValue(true);
  vi.stubEnv("ICLOUD_CALDAV_USER", "broker@example.com");
  vi.stubEnv("ICLOUD_CALDAV_APP_PASSWORD", "app-specific");
  vi.stubEnv("ICLOUD_CALENDAR_NAME", "Bookings");
});
afterEach(() => {
  vi.useRealTimers();
  vi.unstubAllEnvs();
  vi.restoreAllMocks();
  vi.resetAllMocks();
  clearDiscoveryCache();
});

describe("honeypot", () => {
  it("returns 200 and does nothing when company is filled", async () => {
    const { spy } = stubServer();

    const res = await post({ ...valid, company: "Acme Bots" });

    expect(res.status).toBe(200);
    expect(await res.json()).toEqual({ ok: true });
    expect(spy).not.toHaveBeenCalled();
    expect(insertBookedCall).not.toHaveBeenCalled();
    expect(sendOwnerAlert).not.toHaveBeenCalled();
  });

  it("books normally when the honeypot is empty or absent", async () => {
    stubServer();
    expect((await post({ ...valid, company: "" })).status).toBe(200);
    expect(insertBookedCall).toHaveBeenCalledTimes(1);
  });
});

describe("validation", () => {
  it("returns 400 with per-field errors", async () => {
    const { spy } = stubServer();

    const res = await post({ ...valid, name: "", phone: "123", email: "nope", intent: "maybe" });
    const body = await res.json();

    expect(res.status).toBe(400);
    expect(body.code).toBe("invalid");
    expect(Object.keys(body.errors).sort()).toEqual(["email", "intent", "name", "phone"]);
    expect(spy).not.toHaveBeenCalled();
  });

  it("returns 400 for a body that is not JSON", async () => {
    const res = await post("not json");
    expect(res.status).toBe(400);
    expect((await res.json()).code).toBe("bad_request");
  });

  it("returns 400 when required boat and location are missing", async () => {
    const res = await post({ ...valid, boat: "", location: "" });
    expect(res.status).toBe(400);
    expect(Object.keys((await res.json()).errors).sort()).toEqual(["boat", "location"]);
  });
});

describe("configuration", () => {
  it("returns 503 with the phone fallback when a booking secret is missing", async () => {
    vi.stubEnv("ICLOUD_CALENDAR_NAME", "");
    const { spy } = stubServer();

    const res = await post(valid);

    expect(res.status).toBe(503);
    expect(await res.json()).toEqual({
      ok: false,
      code: "booking_unavailable",
      error: "Booking is temporarily unavailable, please call (425) 671-8474.",
    });
    expect(spy).not.toHaveBeenCalled();
  });
});

describe("slot conflicts", () => {
  it("returns 409 when the slot was taken since the page loaded", async () => {
    const { calls } = stubServer({
      busyIcs: ["BEGIN:VEVENT", "DTSTART:20261026T160000Z", "DTEND:20261026T163000Z", "END:VEVENT"].join("\r\n"),
    });

    const res = await post(valid);

    expect(res.status).toBe(409);
    expect(await res.json()).toMatchObject({
      ok: false,
      code: "slot_taken",
      error: "That time was just taken. Please choose another time.",
    });
    expect(calls.some(c => c.method === "PUT")).toBe(false);
    expect(insertBookedCall).not.toHaveBeenCalled();
    expect(sendOwnerAlert).not.toHaveBeenCalled();
  });

  it("returns 409 when a 15 minute engine call sits inside the buffer", async () => {
    // A 15 minute engine-booked call at 8:45-9:00 AM PDT (15:45-16:00Z) only
    // touches the 9:00 slot, but the buffer extends it to 9:15, so the slot is
    // no longer bookable and no event is written.
    const { calls } = stubServer({
      busyIcs: ["BEGIN:VEVENT", "DTSTART:20261026T154500Z", "DTEND:20261026T160000Z", "END:VEVENT"].join("\r\n"),
    });

    const res = await post(valid);

    expect(res.status).toBe(409);
    expect((await res.json()).code).toBe("slot_taken");
    expect(calls.some(c => c.method === "PUT")).toBe(false);
  });

  it("books a slot that clears the buffer", async () => {
    // Busy 8:00-8:45 AM PDT (15:00-15:45Z): buffered it ends at 9:00, exactly
    // where the slot starts, so they only touch and the booking goes through.
    stubServer({
      busyIcs: ["BEGIN:VEVENT", "DTSTART:20261026T150000Z", "DTEND:20261026T154500Z", "END:VEVENT"].join("\r\n"),
    });

    expect((await post(valid)).status).toBe(200);
  });

  it("returns 409 for a slot before opening", async () => {
    stubServer();
    // 15:30Z is 8:30 AM PDT, half an hour before the first slot.
    const res = await post({ ...valid, slot_start: "2026-10-26T15:30:00.000Z" });
    expect(res.status).toBe(409);
  });

  it("returns 409 for a slot after closing", async () => {
    stubServer();
    // 00:00Z on the 27th is 5 PM PDT on the 26th, past the 4:30 PM last start.
    const res = await post({ ...valid, slot_start: "2026-10-27T00:00:00.000Z" });
    expect(res.status).toBe(409);
  });

  it("returns 409 for a start off the 30 minute grid", async () => {
    stubServer();
    const res = await post({ ...valid, slot_start: "2026-10-26T16:15:00.000Z" });
    expect(res.status).toBe(409);
  });

  it("returns 409 for a Sunday", async () => {
    stubServer();
    const res = await post({ ...valid, slot_start: "2026-11-01T17:00:00.000Z" }); // Sunday
    expect(res.status).toBe(409);
  });

  it("returns 409 inside the two hour notice window", async () => {
    vi.setSystemTime(new Date("2026-10-26T14:30:00Z")); // 90 minutes before 9 AM PDT
    stubServer();
    const res = await post(valid);
    expect(res.status).toBe(409);
  });
});

describe("upstream failures", () => {
  it("returns 502 when the free/busy re-check fails, writing nothing", async () => {
    const { calls } = stubServer({ reportStatus: 503 });

    const res = await post(valid);

    expect(res.status).toBe(502);
    expect((await res.json()).code).toBe("booking_upstream");
    expect(calls.some(c => c.method === "PUT")).toBe(false);
    expect(insertBookedCall).not.toHaveBeenCalled();
    expect(sendOwnerAlert).not.toHaveBeenCalled();
  });

  it("refuses to book when discovery finds zero calendars", async () => {
    // Fail closed: an empty calendar list used to read as "nothing is booked",
    // so the slot looked free and the booking went through.
    const calls: { method: string }[] = [];
    vi.spyOn(global, "fetch").mockImplementation((async (url: string, init?: RequestInit) => {
      const method = (init?.method ?? "GET").toUpperCase();
      calls.push({ method });
      if (method === "PROPFIND" && url === "https://caldav.icloud.com/") return dav(PRINCIPAL_XML, url);
      if (method === "PROPFIND" && url.includes("/principal/")) {
        return dav(HOME_XML, "https://caldav.icloud.com/1/principal/");
      }
      return dav(
        `<multistatus xmlns="DAV:"><response><href>/1/calendars/</href>
           <propstat><prop><resourcetype><collection/></resourcetype></prop></propstat>
         </response></multistatus>`,
        "https://p42-caldav.icloud.com/1/calendars/",
      );
    }) as unknown as typeof fetch);

    const res = await post(valid);

    expect(res.status).toBe(502);
    expect(await res.json()).toEqual({
      ok: false,
      code: "booking_upstream",
      error: "Booking is temporarily unavailable, please call (425) 671-8474.",
    });
    expect(calls.some(c => c.method === "PUT")).toBe(false);
    expect(insertBookedCall).not.toHaveBeenCalled();
    expect(sendOwnerAlert).not.toHaveBeenCalled();
  });

  it("refuses to book when the configured calendar is not among the discovered ones", async () => {
    vi.stubEnv("ICLOUD_CALENDAR_NAME", "Not The Calendar");
    const { calls } = stubServer();

    const res = await post(valid);

    expect(res.status).toBe(502);
    expect((await res.json()).code).toBe("booking_upstream");
    expect(calls.some(c => c.method === "PUT")).toBe(false);
    expect(insertBookedCall).not.toHaveBeenCalled();
    expect(sendOwnerAlert).not.toHaveBeenCalled();
  });

  it("returns 502 and writes nothing else when the PUT fails", async () => {
    stubServer({ putStatus: 507 });

    const res = await post(valid);

    expect(res.status).toBe(502);
    expect(await res.json()).toMatchObject({
      ok: false,
      code: "booking_upstream",
      error: "Booking is temporarily unavailable, please call (425) 671-8474.",
    });
    expect(insertBookedCall).not.toHaveBeenCalled();
    expect(sendOwnerAlert).not.toHaveBeenCalled();
  });
});

describe("success", () => {
  it("PUTs the event once, inserts one row and sends one alert", async () => {
    const { calls } = stubServer();

    const res = await post(valid);
    const body = await res.json();

    expect(res.status).toBe(200);
    expect(body.ok).toBe(true);
    expect(body.slot_start).toBe(SLOT);
    expect(body.label).toContain("Pacific");
    expect(body.label).toContain("9:00 AM");

    const puts = calls.filter(c => c.method === "PUT");
    expect(puts).toHaveLength(1);
    expect(puts[0].url).toContain("/calendars/work/");
    expect(puts[0].body).toContain("SUMMARY:Call Connor Buyer");

    expect(insertBookedCall).toHaveBeenCalledTimes(1);
    expect(vi.mocked(insertBookedCall).mock.calls[0][0]).toMatchObject({
      name: "Connor Buyer",
      phone: "(425) 555-0100",
      email: "buyer@example.com",
      boat: "2018 Boston Whaler 280",
      location: "Shilshole Bay Marina, Seattle",
      intent: "selling",
      slot_start: SLOT,
      source: "grayyachts_book",
    });
    expect(vi.mocked(insertBookedCall).mock.calls[0][0].calendar_event_uid).toMatch(/@grayyachts\.com$/);

    expect(sendOwnerAlert).toHaveBeenCalledTimes(1);
    expect(vi.mocked(sendOwnerAlert).mock.calls[0][0]).toMatchObject({ name: "Connor Buyer", intent: "selling" });
  });

  it("stores the uid that was written to the calendar", async () => {
    const { calls } = stubServer();
    await post(valid);
    const uid = vi.mocked(insertBookedCall).mock.calls[0][0].calendar_event_uid;
    expect(calls.find(c => c.method === "PUT")?.url).toContain(encodeURIComponent(uid));
  });

  it("books a buying call too", async () => {
    const { calls } = stubServer();
    const res = await post({ ...valid, intent: "Buying" });
    expect(res.status).toBe(200);
    expect(calls.find(c => c.method === "PUT")?.body).toContain("buying");
    expect(vi.mocked(insertBookedCall).mock.calls[0][0].intent).toBe("buying");
  });

  it("sets Cache-Control: no-store", async () => {
    stubServer();
    expect((await post(valid)).headers.get("Cache-Control")).toBe("no-store");
  });
});

describe("post-calendar failures are not the visitor's problem", () => {
  it("still returns 200 when the row insert fails", async () => {
    stubServer();
    vi.mocked(insertBookedCall).mockRejectedValue(new Error("supabase down"));

    const res = await post(valid);

    expect(res.status).toBe(200);
    expect((await res.json()).ok).toBe(true);
    expect(sendOwnerAlert).toHaveBeenCalledTimes(1);
  });

  it("still returns 200 when the owner alert fails", async () => {
    stubServer();
    vi.mocked(sendOwnerAlert).mockRejectedValue(new Error("resend down"));

    const res = await post(valid);

    expect(res.status).toBe(200);
    expect((await res.json()).ok).toBe(true);
  });

  it("still returns 200 when both fail", async () => {
    stubServer();
    vi.mocked(insertBookedCall).mockRejectedValue(new Error("supabase down"));
    vi.mocked(sendOwnerAlert).mockRejectedValue(new Error("resend down"));

    const res = await post(valid);

    expect(res.status).toBe(200);
    expect((await res.json()).ok).toBe(true);
  });

  it("does not log the full phone or email on failure", async () => {
    stubServer();
    const errors: string[] = [];
    vi.spyOn(console, "error").mockImplementation((...args) => { errors.push(args.join(" ")); });
    vi.mocked(insertBookedCall).mockRejectedValue(new Error("supabase down"));

    await post(valid);

    const logged = errors.join("\n");
    expect(logged).not.toContain("buyer@example.com");
    expect(logged).not.toContain("425-555-0100");
    expect(logged).not.toContain("(425) 555-0100");
  });
});

describe("rate limiting", () => {
  it("returns 429 once the per-IP booking quota is used up", async () => {
    const { spy } = stubServer();
    const ip = "203.0.113.99";
    await ns.seed(`${BOOKING_LIMIT.prefix}:${ip}`, BOOKING_LIMIT.limit, BOOKING_LIMIT.limit, BOOKING_LIMIT.windowS);

    const res = await post(valid, { "cf-connecting-ip": ip });

    expect(res.status).toBe(429);
    expect((await res.json()).code).toBe("rate_limited");
    expect(res.headers.get("Retry-After")).toBeTruthy();
    expect(spy).not.toHaveBeenCalled();
    expect(insertBookedCall).not.toHaveBeenCalled();
  });

  it("allows the fifth booking and blocks the sixth", async () => {
    stubServer();
    const ip = "203.0.113.98";
    for (let i = 0; i < BOOKING_LIMIT.limit; i++) {
      const res = await post(valid, { "cf-connecting-ip": ip });
      expect(res.status).toBe(200);
    }
    expect((await post(valid, { "cf-connecting-ip": ip })).status).toBe(429);
  });
});
