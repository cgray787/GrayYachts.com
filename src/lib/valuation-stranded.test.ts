// SE-210: a lead left "held" with no backup and no alert is released by the
// hourly check. The real route, store and backup code run against an in-memory
// database, photo storage and R2, so nothing touches the network.
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { fakeLimiterNamespace } from "@/test/limiter-namespace";

const mocks = vi.hoisted(() => ({ context: vi.fn() }));
vi.mock("@opennextjs/cloudflare", () => ({ getCloudflareContext: mocks.context }));

type Row = Record<string, unknown> & { id: string };
const DB = "https://db.example.test";
const TOKEN = "t".repeat(40);
const jpeg = Buffer.from([0xff, 0xd8, 0xff, 0xe0, 1, 2, 3, 4]).toString("base64");
const lead = {
  name: "Test Owner", email: "owner@example.com", phone: "+1 206 555 0100", year_make_model: "2021 Axopar 37",
  photos: [{ filename: "a.jpg", content: jpeg }, { filename: "b.jpg", content: jpeg }],
};

let rows: Row[];
let files: Map<string, number>;
let backups: Map<string, ArrayBuffer>;
let down: { patch: boolean; photos: boolean; photoList: boolean; r2: boolean; r2List: boolean };
let pageSize: number;
let logs: string[];
let now: number;

function matches(row: Row, query: URLSearchParams) {
  for (const [column, filter] of query) {
    if (["select", "order", "limit"].includes(column)) continue;
    const [, op, want] = filter.match(/^(\w+)\.(.*)$/)!;
    const have = row[column];
    if (have === null || have === undefined) return false;
    const [a, b] = column === "created_at" ? [Date.parse(String(have)), Date.parse(want)] : [String(have), want];
    if (!{ eq: a === b, neq: a !== b, lt: a < b, lte: a <= b, gt: a > b, gte: a >= b }[op]) return false;
  }
  return true;
}

function database(url: URL, init: RequestInit): Response {
  const method = init.method ?? "GET";
  if (url.pathname === "/rest/v1/valuation_leads") {
    if (method === "POST") {
      const row = JSON.parse(String(init.body)) as Row;
      rows.push({ photos: null, last_error: null, created_at: new Date(now).toISOString(), ...row });
      return Response.json([{ id: row.id }], { status: 201 });
    }
    const found = rows.filter((row) => matches(row, url.searchParams));
    if (method === "PATCH") {
      if (down.patch) return new Response(lead.email, { status: 500 });
      for (const row of found) Object.assign(row, JSON.parse(String(init.body)));
    } else if (url.searchParams.get("order") === "created_at.asc") {
      found.sort((a, b) => Date.parse(String(a.created_at)) - Date.parse(String(b.created_at)));
    }
    return Response.json(found);
  }
  if (url.pathname === "/storage/v1/object/list/valuation-photos") {
    if (down.photoList) return new Response("no", { status: 500 });
    const { prefix } = JSON.parse(String(init.body)) as { prefix: string };
    return Response.json([...files].filter(([path]) => path.startsWith(prefix))
      .map(([path, size]) => ({ name: path.slice(prefix.length), metadata: { size } })).reverse());
  }
  if (url.pathname.startsWith("/storage/v1/object/valuation-photos/")) {
    if (down.photos) return new Response("no", { status: 500 });
    files.set(url.pathname.split("/valuation-photos/")[1], (init.body as Uint8Array).byteLength);
    return Response.json({});
  }
  return Response.json([]);
}

beforeEach(() => {
  vi.resetModules();
  rows = [];
  files = new Map();
  backups = new Map();
  down = { patch: false, photos: false, photoList: false, r2: false, r2List: false };
  pageSize = 1000;
  logs = [];
  now = Date.parse("2027-01-01T12:00:00Z");
  vi.spyOn(Date, "now").mockImplementation(() => now);
  const bucket = {
    put: async (key: string, value: ArrayBuffer) => { if (down.r2) throw new Error("R2 down"); backups.set(key, value); },
    get: async (key: string) => (backups.has(key) ? { arrayBuffer: async () => backups.get(key)! } : null),
    delete: async (key: string) => void backups.delete(key),
    list: async ({ prefix, cursor }: { prefix: string; cursor?: string }) => {
      if (down.r2List) throw new Error("R2 down");
      const keys = [...backups.keys()].filter((key) => key.startsWith(prefix)).sort();
      const from = Number(cursor ?? 0);
      const truncated = from + pageSize < keys.length;
      return { objects: keys.slice(from, from + pageSize).map((key) => ({ key })), truncated, cursor: truncated ? String(from + pageSize) : undefined };
    },
  };
  mocks.context.mockReset().mockImplementation(async () => ({ env: { RATE_LIMITER: fakeLimiterNamespace(), YACHT_PHOTOS: bucket } }));
  vi.stubEnv("NEXT_PUBLIC_SUPABASE_URL", DB);
  vi.stubEnv("SUPABASE_SERVICE_ROLE_KEY", "service-key");
  vi.stubEnv("VALUATION_SIGNAL_TOKEN", TOKEN);
  vi.stubEnv("VALUATION_SIGNAL_URL", "");
  vi.stubEnv("SELL_ENGINE_URL", "");
  vi.stubEnv("GMAIL_REFRESH_TOKEN_GRAYYACHTS", "");
  vi.stubEnv("LEAD_SAVE_FAILURE_ALERT", "off");
  for (const level of ["log", "error", "warn"] as const) {
    vi.spyOn(console, level).mockImplementation((...args) => { logs.push(args.map(String).join(" ")); });
  }
  vi.spyOn(global, "fetch").mockImplementation((async (input: string, init: RequestInit = {}) => {
    const url = new URL(String(input));
    if (url.origin !== DB) throw new Error("unexpected fetch");
    return database(url, init);
  }) as unknown as typeof fetch);
});
afterEach(() => {
  expect(logs.join("\n")).not.toContain(lead.email);
  vi.restoreAllMocks();
  vi.unstubAllEnvs();
});

async function submit(body: unknown = lead) {
  const { POST } = await import("@/app/api/valuation/route");
  return POST(new Request("https://grayyachts.com/api/valuation", {
    method: "POST", headers: { "cf-connecting-ip": "203.0.113.9" }, body: JSON.stringify(body),
  }));
}
async function hourlyCheck() {
  const { POST } = await import("@/app/api/internal/valuation-backups/route");
  const res = await POST(new Request("https://grayyachts.com/api/internal/valuation-backups", {
    method: "POST", headers: { authorization: `Bearer ${TOKEN}` },
  }));
  expect(res.status).toBe(200);
  return (await res.json()) as { restored: number; held: Record<string, number> | null };
}
const later = (minutes: number) => { now += minutes * 60_000; };

/** A submission whose release and backup both failed. */
async function strand(body: unknown = lead) {
  down.patch = down.r2 = true;
  const res = await submit(body);
  expect(res.status).toBe(502);
  down.patch = down.r2 = false;
  return rows.at(-1)!;
}

it("releases the held lead with the photos that were uploaded, once", async () => {
  const row = await strand();
  expect(row).toMatchObject({ status: "held", photos: null });
  later(31);
  expect((await hourlyCheck()).held).toEqual({ released: 1, superseded: 0, waiting: 0 });
  expect(row).toMatchObject({ status: "new", last_error: null });
  expect(row.photos).toEqual([1, 2].map((n) => ({
    url: `${DB}/storage/v1/object/public/valuation-photos/${row.id}/${n}.jpg`, path: `${row.id}/${n}.jpg`, bytes: 8,
  })));
  row.status = "sent";
  expect((await hourlyCheck()).held).toEqual({ released: 0, superseded: 0, waiting: 0 });
  expect(row.status).toBe("sent");
});

it("leaves a lead alone while its own request could still be running", async () => {
  const row = await strand();
  later(29);
  expect((await hourlyCheck()).held).toEqual({ released: 0, superseded: 0, waiting: 0 });
  expect(row.status).toBe("held");
});

it("leaves leads held for any other reason alone", async () => {
  const row = await strand();
  const released = { ...row, id: "00000000-0000-4000-8000-000000000001", last_error: null };
  const other = { ...row, id: "00000000-0000-4000-8000-000000000002", last_error: "duplicate identity" };
  rows = [released, other];
  later(600);
  expect((await hourlyCheck()).held).toEqual({ released: 0, superseded: 0, waiting: 0 });
  expect(rows.map((r) => r.status)).toEqual(["held", "held"]);
});

it("does not release an answered lead that a person later puts on hold", async () => {
  expect((await submit()).status).toBe(200);
  rows[0].status = "held";
  later(600);
  expect((await hourlyCheck()).held).toMatchObject({ released: 0 });
  expect(rows[0].status).toBe("held");
});

describe("a lead whose backup is still queued", () => {
  it.each([1, 1000])("is left to the backup, which has photos storage does not (list pages of %i)", async (size) => {
    pageSize = size;
    backups.set("valuation-leads-refused/x.json", new ArrayBuffer(0));
    down.patch = down.photos = true;
    expect((await submit()).status).toBe(200);
    expect((await submit({ ...lead, year_make_model: "1999 Zephyra 48" })).status).toBe(200);
    down.patch = false;
    later(31);
    // Photos still cannot be uploaded, so the backup waits and so must the lead.
    expect((await hourlyCheck()).held).toEqual({ released: 0, superseded: 0, waiting: 0 });
    expect(rows.map((r) => r.status)).toEqual(["held", "held"]);
    down.photos = false;
    // With one backup per page each check restores one, and must leave the other waiting.
    for (let i = 0; i < 2; i++) expect((await hourlyCheck()).held).toMatchObject({ released: 0 });
    expect(backups.size).toBe(1);
    expect(rows.map((r) => [r.status, (r.photos as unknown[]).length])).toEqual([["new", 2], ["new", 2]]);
  });

  it("releases nothing when the backups cannot be listed", async () => {
    const row = await strand();
    later(31);
    down.r2List = true;
    const { releaseStrandedLeads } = await import("./valuation-backup");
    await expect(releaseStrandedLeads()).rejects.toThrow();
    expect(row.status).toBe("held");
  });
});

it("waits when it cannot tell which photos were uploaded, then finishes", async () => {
  const row = await strand();
  later(31);
  down.photoList = true;
  expect((await hourlyCheck()).held).toEqual({ released: 0, superseded: 0, waiting: 1 });
  expect(row.status).toBe("held");
  down.photoList = false;
  expect((await hourlyCheck()).held).toMatchObject({ released: 1 });
});

it("answers a seller who pressed send again only once, and keeps the first copy's photos on it", async () => {
  const first = await strand();
  later(1);
  const second = await strand();
  later(1);
  expect((await submit()).status).toBe(200);
  later(31);
  expect((await hourlyCheck()).held).toEqual({ released: 0, superseded: 2, waiting: 0 });
  expect(rows.map((r) => r.status)).toEqual(["held", "held", "new"]);
  expect(first.photos).toHaveLength(2);
  expect(second.photos).toHaveLength(2);
  expect((await hourlyCheck()).held).toEqual({ released: 0, superseded: 0, waiting: 0 });
});

it("releases only the last of several failed tries", async () => {
  await strand();
  later(1);
  await strand();
  later(31);
  expect((await hourlyCheck()).held).toEqual({ released: 1, superseded: 1, waiting: 0 });
  expect(rows.map((r) => r.status)).toEqual(["held", "new"]);
});

it("treats the same seller's other boat as its own lead", async () => {
  await strand();
  later(1);
  await strand({ ...lead, year_make_model: "1999 Zephyra 48" });
  later(31);
  expect((await hourlyCheck()).held).toMatchObject({ released: 2, superseded: 0 });
});
