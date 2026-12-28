import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { bookingStoreConfigured, insertBookedCall, type BookedCallRow } from "./store";

const cf = vi.hoisted(() => ({ env: {} as Record<string, unknown> }));
vi.mock("@opennextjs/cloudflare", () => ({ getCloudflareContext: async () => ({ env: cf.env }) }));

const row: BookedCallRow = {
  name: "Connor Buyer",
  phone: "(425) 555-0100",
  email: "buyer@example.com",
  boat: "2018 Boston Whaler 280",
  location: "Shilshole Bay Marina",
  intent: "selling",
  slot_start: "2026-10-26T16:00:00.000Z",
  calendar_event_uid: "abc-123@grayyachts.com",
};

beforeEach(() => {
  vi.stubEnv("NEXT_PUBLIC_SUPABASE_URL", "https://project.supabase.co");
  vi.stubEnv("SUPABASE_SERVICE_ROLE_KEY", "service-key");
});
afterEach(() => {
  cf.env = {};
  vi.unstubAllEnvs();
  vi.restoreAllMocks();
});

describe("bookingStoreConfigured", () => {
  it("reflects whether both variables are present", async () => {
    expect(await bookingStoreConfigured()).toBe(true);
    vi.stubEnv("SUPABASE_SERVICE_ROLE_KEY", "");
    expect(await bookingStoreConfigured()).toBe(false);
  });

  it("is true with only the Website DB configured", async () => {
    vi.stubEnv("SUPABASE_SERVICE_ROLE_KEY", "");
    cf.env = { WEBSITE_DB_VPC: { fetch: vi.fn() }, WEBSITE_DB_JWT: "website-jwt" };
    expect(await bookingStoreConfigured()).toBe(true);
  });
});

it("keeps the Supabase wording when neither database is configured", async () => {
  vi.stubEnv("SUPABASE_SERVICE_ROLE_KEY", "");
  const errorSpy = vi.spyOn(console, "error").mockImplementation(() => {});
  expect(await insertBookedCall(row)).toBeNull();
  expect(errorSpy).toHaveBeenCalledWith("[booking] Supabase not configured; booked call not stored");
});

describe("insertBookedCall through the Website DB", () => {
  function bind(answer: () => Promise<Response>) {
    const db = vi.fn((_url: string, _init: RequestInit) => answer());
    cf.env = { WEBSITE_DB_VPC: { fetch: db }, WEBSITE_DB_JWT: "website-jwt" };
    return { db, supabase: vi.spyOn(global, "fetch") };
  }

  it("POSTs the row asking for the id column only, and never calls Supabase", async () => {
    const { db, supabase } = bind(async () => new Response(JSON.stringify([{ id: "row-9" }]), { status: 201 }));
    const timeout = vi.spyOn(AbortSignal, "timeout");

    expect(await insertBookedCall(row)).toBe("row-9");

    const [url, init] = db.mock.calls[0];
    expect(url).toBe("http://grayyachts-web-pgrst/booked_calls?select=id");
    expect(init.method).toBe("POST");
    expect(timeout).toHaveBeenCalledWith(20000);
    const headers = new Headers(init.headers);
    expect(headers.get("Prefer")).toBe("return=representation");
    expect(headers.get("Authorization")).toBe("Bearer website-jwt");
    expect(JSON.parse(String(init.body))).toEqual({ ...row, source: "grayyachts_book" });
    expect(supabase).not.toHaveBeenCalled();
  });

  it.each([
    ["an error status", async () => new Response("denied", { status: 403 })],
    ["a network failure", async () => { throw new Error("website-jwt leaked"); }],
  ])("returns null on %s without logging the JWT or trying Supabase", async (_name, answer: () => Promise<Response>) => {
    const { supabase } = bind(answer);
    const errorSpy = vi.spyOn(console, "error").mockImplementation(() => {});

    expect(await insertBookedCall(row)).toBeNull();

    expect(errorSpy).toHaveBeenCalledTimes(1);
    expect(errorSpy.mock.calls.flat().join(" ")).not.toContain("website-jwt");
    expect(supabase).not.toHaveBeenCalled();
  });
});

describe("insertBookedCall", () => {
  it("POSTs the row to booked_calls with the service key and returns the id", async () => {
    const fetchSpy = vi
      .spyOn(global, "fetch")
      .mockResolvedValue(new Response(JSON.stringify([{ id: "row-1" }]), { status: 201 }));

    const id = await insertBookedCall(row);

    expect(id).toBe("row-1");
    expect(fetchSpy).toHaveBeenCalledTimes(1);
    const [url, init] = fetchSpy.mock.calls[0] as unknown as [string, RequestInit];
    expect(url).toBe("https://project.supabase.co/rest/v1/booked_calls");
    expect(init.method).toBe("POST");
    const headers = init.headers as Record<string, string>;
    expect(headers.apikey).toBe("service-key");
    expect(headers.Authorization).toBe("Bearer service-key");
    expect(headers.Prefer).toBe("return=representation");
    expect(JSON.parse(String(init.body))).toEqual({ ...row, source: "grayyachts_book" });
  });

  it("keeps an explicit source", async () => {
    vi.spyOn(global, "fetch").mockResolvedValue(new Response(JSON.stringify([{ id: "row-2" }]), { status: 201 }));
    await insertBookedCall({ ...row, source: "manual" });
    // The call above is the only one; read its body back.
    const body = JSON.parse(String(vi.mocked(global.fetch).mock.calls[0][1]?.body));
    expect(body.source).toBe("manual");
  });

  it("returns null and logs without the key when Supabase rejects", async () => {
    const errors: string[] = [];
    vi.spyOn(console, "error").mockImplementation((...a) => { errors.push(a.join(" ")); });
    vi.spyOn(global, "fetch").mockResolvedValue(new Response("denied", { status: 401 }));

    expect(await insertBookedCall(row)).toBeNull();
    expect(errors.join("\n")).not.toContain("service-key");
  });

  it("returns null when the request throws", async () => {
    const errors: string[] = [];
    vi.spyOn(console, "error").mockImplementation((...a) => { errors.push(a.join(" ")); });
    vi.spyOn(global, "fetch").mockRejectedValue(new Error("apikey service-key leaked"));

    expect(await insertBookedCall(row)).toBeNull();
    expect(errors.join("\n")).not.toContain("service-key");
  });

  it("returns null without calling out when Supabase is not configured", async () => {
    vi.stubEnv("NEXT_PUBLIC_SUPABASE_URL", "");
    vi.spyOn(console, "error").mockImplementation(() => {});
    const fetchSpy = vi.spyOn(global, "fetch");

    expect(await insertBookedCall(row)).toBeNull();
    expect(fetchSpy).not.toHaveBeenCalled();
  });

  it("returns null when the response carries no row", async () => {
    vi.spyOn(global, "fetch").mockResolvedValue(new Response("[]", { status: 201 }));
    expect(await insertBookedCall(row)).toBeNull();
  });
});
