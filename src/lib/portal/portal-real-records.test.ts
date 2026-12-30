// The real portal pages over a fake database without row-level security and a
// fake GrayYachts Sign, so the checks in code are what is tested. Synthetic data.
import { readdirSync, readFileSync, statSync } from "node:fs";
import path from "node:path";
import { createElement, type ReactElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { PortalEnvelope } from "@/lib/graysign/server";
import { FakeDb } from "./fake-db.test-helper";

let currentUser: { id: string; email?: string; email_confirmed_at?: string } | null = null;
let db: FakeDb;
const broken = new Set<string>();
vi.mock("@/lib/supabase/server", () => ({
  createClient: async () => ({
    auth: { getUser: async () => ({ data: { user: currentUser } }) },
    from: (table: string) => {
      const query = db.from(table);
      if (broken.has(table)) Object.assign(query, { then: (ok: (v: unknown) => unknown) => Promise.resolve({ data: null, error: { code: "57014" } }).then(ok) });
      return query;
    },
  }),
}));
vi.mock("next/navigation", () => ({
  redirect: (to: string) => {
    throw new Error(`REDIRECT ${to}`);
  },
  notFound: () => {
    throw new Error("NOT_FOUND");
  },
  usePathname: () => "/portal/dashboard",
}));

import ContractsPage from "@/app/(portal)/portal/contracts/page";
import DashboardPage from "@/app/(portal)/portal/dashboard/page";
import MaintenancePage from "@/app/(portal)/portal/maintenance/page";
import YachtPage from "@/app/(portal)/portal/my-yachts/[id]/page";
import MyYachtsPage from "@/app/(portal)/portal/my-yachts/page";
import { Sidebar } from "@/components/portal/sidebar";
import { spentThisYear, toMaintenanceRecord } from "./records";

const user = (n: number, email: string) => ({ id: `${n}`.repeat(8) + "-1111-4111-8111-111111111111", email, email_confirmed_at: "2026-11-01T00:00:00Z" });
const A = user(1, "client.a@example.test");
const B = user(2, "client.b@example.test");
const REVOKED = user(3, "client.c@example.test");
const BOAT_A = "10000000-0000-4000-8000-000000000001";
const BOAT_B = "10000000-0000-4000-8000-000000000002";

const doc = (id: string, yacht_id: string, over: object = {}) => ({
  id, yacht_id, folder: "listing_agreement", client_visible: true, internal_kind: null, status: "active", title: `File ${id}`, description: null, file_name: "f.pdf",
  file_type: "application/pdf", file_size: 2048, storage_bucket: "portal-vessel-documents", storage_path: `secret-path/${id}`, source: "graysign", created_at: "2026-12-10T20:00:00Z", ...over,
});
const photo = { folder: "marketing_assets", file_type: "image/jpeg", source: "broker_upload" };
const envelope = (id: string, over: Partial<PortalEnvelope> = {}): PortalEnvelope => ({
  id, title: `Agreement ${id}`, status: "sent", recipientStatus: "invited", certificateAvailable: false, sentAt: "2026-12-11T20:00:00Z", documents: [{ id: `doc-${id}`, name: "a.pdf" }], ...over,
});
const SIGNED = { status: "partially_signed", recipientStatus: "signed" };
const job = (id: string, over: object = {}) => ({ id, user_id: A.id, yacht_id: BOAT_A, service_date: "2020-03-01", category: "engine", title: `Job ${id}`, description: null, technician: null, cost: "120.50", ...over });
let envelopes: Record<string, PortalEnvelope[]> | null;

beforeEach(() => {
  vi.spyOn(console, "error").mockImplementation(() => {});
  vi.stubEnv("GRAYSIGN_API_URL", "https://api.example.test");
  vi.stubEnv("GRAYSIGN_API_TOKEN", "service-token-synthetic");
  vi.stubGlobal("fetch", async (_url: unknown, init: RequestInit = {}) =>
    envelopes === null
      ? new Response("{}", { status: 503 })
      : Response.json({ envelopes: envelopes[new Headers(init.headers).get("X-GraySign-Acting-User-Id") ?? ""] ?? [] }),
  );
  currentUser = A;
  envelopes = { [A.id]: [], [B.id]: [envelope("private-to-b")] };
  db = new FakeDb({
    profiles: [{ id: A.id, full_name: "Sample Client" }, { id: B.id, full_name: "Other Person" }],
    yachts: [
      { id: BOAT_A, user_id: A.id, name: "Example One", builder: "Example", model: "40", year: 2020, length_m: "12.2", type: null, status: "active", location: "Seattle", notes: "INTERNAL NOTE" },
      { id: BOAT_B, user_id: B.id, name: "Private Boat B", builder: null, model: null, year: null, length_m: null, type: null, status: null, location: null },
    ],
    portal_vessel_members: [{ yacht_id: BOAT_A, profile_id: REVOKED.id, role: "spouse", revoked_at: "2026-12-01T00:00:00Z" }],
    portal_vessel_documents: [
      doc("contract", BOAT_A), doc("photo", BOAT_A, photo), doc("comps", BOAT_A, { internal_kind: "comps" }), doc("not-shared", BOAT_A, { client_visible: false }), doc("theirs", BOAT_B),
    ],
    maintenance_records: [job("past"), job("next", { service_date: "2099-05-15", cost: null }), job("b-job", { user_id: B.id, yacht_id: BOAT_B }), job("lost-boat", { yacht_id: BOAT_B })],
    activity_log: [
      { id: "1", user_id: A.id, yacht_id: BOAT_A, action: "Survey booked", created_at: "2026-12-12T20:00:00Z" },
      { id: "2", user_id: B.id, yacht_id: BOAT_B, action: "B activity", created_at: "2026-12-12T20:00:00Z" },
    ],
    portal_profile_builds: [{ envelope_id: "one", yacht_id: BOAT_A }, { envelope_id: "private-to-b", yacht_id: BOAT_B }],
  });
});
afterEach(() => {
  broken.clear();
  vi.useRealTimers();
  vi.unstubAllEnvs();
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
});

const html = async (page: () => Promise<unknown>) => renderToStaticMarkup(createElement("div", null, (await page()) as ReactElement));
const yacht = (id = BOAT_A) => html(() => YachtPage({ params: Promise.resolve({ id }) }));
const PAGES: [string, () => Promise<string>][] = [
  ["Dashboard", () => html(DashboardPage)],
  ["My Yachts", () => html(MyYachtsPage)],
  ["yacht page", () => yacht()],
  ["Maintenance", () => html(MaintenancePage)],
  ["Contracts", () => html(ContractsPage)],
];
const NOT_THEIRS = /Private Boat B|theirs|private-to-b|Other Person|b-job|lost-boat|B activity/;
const INTERNAL = /comps|not-shared|INTERNAL NOTE|secret-path|service-token/;

describe("every page", () => {
  it.each(PAGES)("%s shows only the client's own records", async (_name, show) => {
    const page = await show();
    expect(page).not.toMatch(NOT_THEIRS);
    expect(page).not.toMatch(INTERNAL);
  });

  it.each(PAGES)("%s sends a signed-out visitor to login", async (_name, show) => {
    currentUser = null;
    await expect(show()).rejects.toThrow("REDIRECT /login");
  });

  it("a removed person sees no boat, and another client's boat is not found", async () => {
    await expect(yacht(BOAT_B)).rejects.toThrow("NOT_FOUND");
    await expect(yacht("serenity-ii")).rejects.toThrow("NOT_FOUND");
    currentUser = REVOKED;
    await expect(yacht()).rejects.toThrow("NOT_FOUND");
    expect(await html(MyYachtsPage)).toContain("No yachts on file yet.");
    expect(await html(DashboardPage)).not.toContain("Example One");
  });

  it("keeps no invented person, boat, price or contact in the portal's client pages", () => {
    const root = path.resolve(__dirname, "../../app/(portal)/portal");
    const files = (dir: string): string[] => readdirSync(dir).flatMap((n) => (statSync(path.join(dir, n)).isDirectory() ? files(path.join(dir, n)) : [path.join(dir, n)]));
    const source = ["dashboard", "my-yachts", "maintenance", "services", "documents", "contracts"].flatMap((d) => files(path.join(root, d))).map((f) => readFileSync(f, "utf8")).join("\n");
    expect(source).not.toMatch(/Serenity|Windchaser|Aegean|Monaco|"James"|DEMO_|\) 555-|Torres|Lindgren|Nakamura|Swenson|Rogers|Morrison|Lisa Chen|Medina|Reeves|\$\d/);
    // Marina claims nobody has confirmed.
    expect(source).not.toMatch(/priority access|priority placement|preferred rates|"Total Slips", value: "\d/i);
    // Nobody is on file, so nothing may say that someone is vetted, insured or available.
    expect(source).not.toMatch(/trusted|recommended by|partners|expert|professional|experienced c|insured|on schedule|service available|captain available|crew available|services offered|we help with|curated|eco-friendly/i);
  });
});

describe("Dashboard", () => {
  it("counts and lists real records", async () => {
    const page = await html(DashboardPage);
    for (const text of ["Welcome back, Sample", "Example One", "2020 Example 40 · 40 ft", "May 15", "Survey booked", "Photo added", "File contract added to Documents"]) expect(page).toContain(text);
    expect(page).toMatch(/>1<\/p><p[^>]*>Active Vessels/);
    expect(page).toMatch(/>1<\/p><p[^>]*>Pending Services/);
    expect(page).toMatch(/>2<\/p><p[^>]*>Documents/);
    expect(page).toContain(`/portal/my-yachts/${BOAT_A}`);
    expect(page).toContain("/api/portal/documents/photo/download");
  });

  it("shows the to-sign bar, then Signed by you, then Completed", async () => {
    envelopes = { [A.id]: [envelope("one")] };
    expect(await html(DashboardPage)).toContain("You have 1 document to sign");
    envelopes = { [A.id]: [envelope("one", SIGNED)] };
    let page = await html(DashboardPage);
    expect(page).toContain("Agreement one: signed by you. Waiting for the other signatures");
    expect(page).not.toContain("to sign</span>");
    envelopes = { [A.id]: [envelope("one", { status: "completed", recipientStatus: "signed", completedAt: "2026-12-13T20:00:00Z" })] };
    page = await html(DashboardPage);
    expect(page).toContain("Agreement one completed");
    expect(page).not.toContain("signed by you");
  });

  it("shows honest empty states for a client with no records", async () => {
    currentUser = REVOKED;
    const page = await html(DashboardPage);
    for (const text of ["No yachts on file yet.", "No activity yet.", ">None<"]) expect(page).toContain(text);
  });

  it("never turns a failed read into zero or none", async () => {
    envelopes = null;
    for (const t of ["yachts", "activity_log"]) broken.add(t);
    const page = await html(DashboardPage);
    expect(page.match(/Can&#x27;t load right now/g)).toHaveLength(4);
    expect(page).toContain("Your contracts can&#x27;t be loaded");
    expect(page).toContain("Your yachts can&#x27;t be loaded");
    expect(page).toContain("Some activity can&#x27;t be loaded");
    expect(page).not.toMatch(/No yachts on file|No activity yet|>None</);
  });
});

describe("Dashboard activity", () => {
  const entry = (i: number, yacht_id: string | null) => ({ id: `x${i}`, user_id: A.id, yacht_id, action: `Hidden entry ${i}`, created_at: `2026-12-20T2${i}:00:00Z` });

  it("leaves out boats the client cannot open before it takes the newest five", async () => {
    // Six newer rows logged for this client on a boat that is not theirs, or on none.
    db.tables.activity_log.push(...[0, 1, 2].map((i) => entry(i, BOAT_B)), ...[3, 4].map((i) => entry(i, null)), { ...entry(5, BOAT_B), created_at: null });
    const page = await html(DashboardPage);
    expect(page).toContain("Survey booked");
    expect(page).not.toContain("Hidden entry");
  });

  it("says so when the server cut the activity or documents short", async () => {
    db.tables.activity_log = Array.from({ length: 1200 }, (_, i) => ({ ...entry(1, BOAT_A), id: `${i}` }));
    expect(await html(DashboardPage)).toContain("Some activity can&#x27;t be loaded");
    db.tables.activity_log = [];
    db.tables.portal_vessel_documents = Array.from({ length: 1200 }, (_, i) => doc(`${i}`, BOAT_A));
    const page = await html(DashboardPage);
    expect(page).toMatch(/>Can&#x27;t load right now<\/p><p[^>]*>Documents/);
    expect(page).toContain("Some activity can&#x27;t be loaded");
  });

  it("only loses the boat link when the links could not be read", async () => {
    broken.add("portal_profile_builds");
    envelopes = { [A.id]: [envelope("one", SIGNED)] };
    const page = await html(DashboardPage);
    expect(page).toContain("Agreement one: signed by you. Waiting for the other signatures");
    const contracts = await html(ContractsPage);
    expect(contracts).toContain("Agreement one");
    expect(contracts).not.toContain("View yacht");
  });
});

describe("the yacht page", () => {
  it("shows the boat's own details, records and documents", async () => {
    const page = await yacht();
    for (const text of ["Example One", "2020 Example 40 · 40 ft", "Job past", "$120.50", "File contract", "Signed contract", "Nothing on file for this yacht yet."]) expect(page).toContain(text);
    expect(page).not.toContain("Missing:");
  });

  it("lists missing details", async () => {
    currentUser = B;
    expect(await yacht(BOAT_B)).toContain("Missing: year, builder, model, length, location");
  });

  it("shows only agreements recorded for this boat, in each state", async () => {
    envelopes = { [A.id]: [envelope("one", SIGNED), envelope("unlinked")] };
    let page = await yacht();
    expect(page).toContain("Agreement one");
    expect(page).toContain("Signed by you. Waiting for the other signatures");
    expect(page).not.toContain("Agreement unlinked");
    envelopes = { [A.id]: [envelope("one", { status: "completed", recipientStatus: "signed" })] };
    page = await yacht();
    expect(page).toContain("/portal/contracts/one/signed-pdf?doc=doc-one");
    envelopes = { [A.id]: [envelope("unlinked")] };
    expect(await yacht()).toContain("You have no contracts to show for this yacht.");
  });

  it("never says there are no contracts when the boat links could not be read", async () => {
    // Also the state before the links table exists.
    broken.add("portal_profile_builds");
    envelopes = { [A.id]: [envelope("one", SIGNED)] };
    const page = await yacht();
    expect(page).toContain("contracts can&#x27;t be shown here right now.");
    expect(page).toContain("See all your contracts");
    expect(page).not.toMatch(/no contracts/i);
    envelopes = { [A.id]: [] };
    expect(await yacht()).toContain("You have no contracts to show for this yacht.");
  });

  it("says which part could not load", async () => {
    envelopes = null;
    broken.add("maintenance_records");
    broken.add("portal_vessel_documents");
    const page = await yacht();
    expect(page).toContain("Maintenance records can&#x27;t be loaded");
    expect(page).toContain("documents can&#x27;t be loaded");
    expect(page).toContain("contracts can&#x27;t be shown here right now.");
  });
});

describe("Contracts", () => {
  it("links an agreement to its boat and documents, only when recorded", async () => {
    envelopes = { [A.id]: [envelope("one", SIGNED), envelope("unlinked")] };
    const page = await html(ContractsPage);
    expect(page.match(/View yacht/g)).toHaveLength(1);
    expect(page).toContain(`/portal/documents?vessel=${BOAT_A}`);
  });
});

describe("Maintenance", () => {
  it("shows real records and totals, and never guesses what is overdue", async () => {
    const page = await html(MaintenancePage);
    for (const text of ["Job past", "Job next", "March 2020", "May 2099", "Not tracked yet", "Not on file"]) expect(page).toContain(text);
    expect(page).toMatch(/>2<\/p><p[^>]*>Total Records/);
    // Nothing is recorded this year, so no amount is claimed.
    expect(page).toMatch(/>Not on file<\/p><p[^>]*>Total Spent YTD/);
  });

  it("never counts an unknown cost as zero", async () => {
    vi.useFakeTimers({ toFake: ["Date"], now: new Date("2026-12-15T20:00:00Z") });
    const jobs = (...costs: (string | null)[]) => costs.map((cost, i) => job(`${i}`, { service_date: "2026-03-01", cost }));
    const spent = (...costs: (string | null)[]) => spentThisYear(jobs(...costs).map((row) => toMaintenanceRecord(row, [])));
    expect(spent("0", "20.50")).toEqual({ total: 20.5, withoutCost: 0 });
    expect(spent("0")).toEqual({ total: 0, withoutCost: 0 });
    expect(spent("20.50", null, "")).toEqual({ total: 20.5, withoutCost: 2 });
    expect(spent(null)).toEqual({ total: null, withoutCost: 1 });
    db.tables.maintenance_records = jobs("20.50", null);
    let page = await html(MaintenancePage);
    expect(page).toMatch(/>\$20\.50<\/p><p[^>]*>Total Spent YTD<\/p>/);
    expect(page).toContain("1 record has no cost");
    db.tables.maintenance_records = jobs(null, null);
    page = await html(MaintenancePage);
    expect(page).toMatch(/>Not on file<\/p><p[^>]*>Total Spent YTD<\/p>/);
    expect(page).toContain("2 records have no cost");
  });

  it("keeps the page with an honest empty state, or says it cannot load", async () => {
    db.tables.maintenance_records = [];
    expect(await html(MaintenancePage)).toContain("No maintenance records under your login.");
    broken.add("maintenance_records");
    const page = await html(MaintenancePage);
    expect(page).toContain("Your maintenance records can&#x27;t be loaded right now.");
    expect(page).not.toContain("under your login");
  });
});

describe("a list the server cut short", () => {
  it.each([
    ["maintenance_records", "Maintenance records can&#x27;t be loaded", (i: number) => job(`${i}`)],
    ["portal_vessel_documents", "documents can&#x27;t be loaded", (i: number) => doc(`${i}`, BOAT_A)],
    ["portal_profile_builds", "contracts can&#x27;t be shown here", (i: number) => ({ envelope_id: `e${i}`, yacht_id: BOAT_A })],
  ])("is never shown as the whole of %s", async (table, message, row) => {
    envelopes = { [A.id]: [envelope("one", SIGNED)] };
    db.tables[table] = Array.from({ length: 1000 }, (_, i) => row(i));
    expect(await yacht()).not.toContain(message);
    db.tables[table] = Array.from({ length: 1200 }, (_, i) => row(i));
    expect(await yacht()).toContain(message);
  });

  it("is never shown as the whole list of boats", async () => {
    db.maxRows = 0;
    expect(await html(MyYachtsPage)).toContain("Your yachts can&#x27;t be loaded right now.");
    currentUser = { ...REVOKED };
    Object.assign(db.tables.portal_vessel_members[0], { revoked_at: null });
    expect(await html(MyYachtsPage)).toContain("Your yachts can&#x27;t be loaded right now.");
  });
});

it("tells a person who is not the boat's owner only about their own maintenance records", async () => {
  Object.assign(db.tables.portal_vessel_members[0], { revoked_at: null });
  currentUser = REVOKED;
  const page = await yacht();
  expect(page).toContain("No maintenance records under your login.");
  expect(page).not.toMatch(/No maintenance records on file|Job past/);
});

it("keeps the recorded day whatever the time zone", () => {
  const at = (day: string, now: string) => toMaintenanceRecord(job("x", { service_date: day }), [], new Date(now));
  expect(at("2026-03-01", "2026-03-01T12:00:00Z")).toMatchObject({ date: "Mar 1, 2026", month: "March 2026", upcoming: true });
  // 11 PM in Seattle on Mar 1 is already Mar 2 in UTC.
  expect(at("2026-03-01", "2026-03-02T07:00:00Z").upcoming).toBe(true);
  expect(at("2026-03-01", "2026-03-02T09:00:00Z").upcoming).toBe(false);
});

it("the shared helpers bring no server code into the browser", () => {
  const source = readFileSync(path.resolve(__dirname, "records.ts"), "utf8");
  expect(source).not.toMatch(/^import (?!type)[^;]*(graysign\/server|\.\/server|records-data)"/m);
});

it("the client menu keeps every page it had and adds My Yachts", () => {
  const page = renderToStaticMarkup(createElement(Sidebar, { contractsEnabled: true }));
  for (const label of ["Dashboard", "My Yachts", "Yacht Catalog", "Compare Yachts", "Documents", "Contracts", "Maintenance", "Services"]) expect(page).toContain(label);
  expect(page).not.toMatch(/FB CRM|Marine Tech|Content Review/);
});
