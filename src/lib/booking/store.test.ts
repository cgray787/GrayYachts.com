import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { bookingStoreConfigured, insertBookedCall, type BookedCallRow } from "./store";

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
  vi.unstubAllEnvs();
  vi.restoreAllMocks();
});

describe("bookingStoreConfigured", () => {
  it("reflects whether both variables are present", () => {
    expect(bookingStoreConfigured()).toBe(true);
    vi.stubEnv("SUPABASE_SERVICE_ROLE_KEY", "");
    expect(bookingStoreConfigured()).toBe(false);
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
