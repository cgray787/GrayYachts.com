// The real Home and Your Boat pages over a fake database without row-level
// security and a fake GrayYachts Sign. Synthetic data only.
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
      if (broken.has(table)) Object.assign(query, { then: (ok: (v: unknown) => unknown) => Promise.resolve({ data: null, error: { code: "57014", message: "down" } }).then(ok) });
      return query;
    },
  }),
}));
vi.mock("next/navigation", () => ({
  redirect: (to: string) => {
    throw new Error(`REDIRECT ${to}`);
  },
  usePathname: () => "/portal/dashboard",
}));

import YourBoatPage from "@/app/(portal)/portal/boat/page";
import HomePage from "@/app/(portal)/portal/dashboard/page";
import { Sidebar } from "@/components/portal/sidebar";

const A = { id: "11111111-1111-4111-8111-111111111111", email: "client.a@example.test", email_confirmed_at: "2026-11-01T00:00:00Z" };
const B = { id: "22222222-2222-4222-8222-222222222222", email: "client.b@example.test", email_confirmed_at: "2026-11-01T00:00:00Z" };
const REVOKED = { id: "33333333-3333-4333-8333-333333333333", email: "client.c@example.test", email_confirmed_at: "2026-11-01T00:00:00Z" };
const BOAT_A = "10000000-0000-4000-8000-000000000001";
const BOAT_B = "10000000-0000-4000-8000-000000000002";

const doc = (id: string, yacht_id: string, over: object = {}) => ({
  id, yacht_id, folder: "marketing_assets", client_visible: true, internal_kind: null, status: "active", title: `Photo ${id}`, description: null,
  file_name: "p.jpg", file_type: "image/jpeg", file_size: 1, storage_bucket: "portal-vessel-documents", storage_path: `secret-path/${id}`, source: "broker_upload", created_at: null, ...over,
});
const envelope = (id: string, over: Partial<PortalEnvelope> = {}): PortalEnvelope => ({
  id, title: `Agreement ${id}`, status: "sent", recipientStatus: "invited", certificateAvailable: false, documents: [{ id: `doc-${id}`, name: "a.pdf" }], ...over,
});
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
      { id: BOAT_A, user_id: A.id, name: "Example One", builder: "Example", model: "40", year: 2020, length_m: "12.2", type: null, status: "for_sale", location: "Seattle", notes: "INTERNAL NOTE" },
      { id: BOAT_B, user_id: B.id, name: "Private Boat B", builder: null, model: null, year: null, length_m: null, type: null, status: null, location: null },
    ],
    portal_vessel_members: [
      { yacht_id: BOAT_A, profile_id: A.id, role: "owner", revoked_at: null },
      { yacht_id: BOAT_A, profile_id: REVOKED.id, role: "spouse", revoked_at: "2026-12-01T00:00:00Z" },
    ],
    portal_vessel_documents: [
      doc("mine", BOAT_A),
      doc("comps", BOAT_A, { internal_kind: "comps" }),
      doc("hidden", BOAT_A, { client_visible: false }),
      doc("brochure", BOAT_A, { file_type: "application/pdf" }),
      doc("vector", BOAT_A, { file_type: "image/svg+xml" }),
      doc("theirs", BOAT_B),
    ],
  });
});
afterEach(() => {
  broken.clear();
  vi.unstubAllEnvs();
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
});

const show = async (page: typeof HomePage, vessel?: string) =>
  renderToStaticMarkup(createElement("div", null, (await page({ searchParams: Promise.resolve(vessel ? { vessel } : {}) })) as ReactElement));

describe("portal Home", () => {
  it("shows the client's own boat, photos and an honest empty state", async () => {
    const html = await show(HomePage);
    for (const text of ["Welcome, Sample", "Example One", "40 ft", "Seattle", "Nothing to do right now.", "Nothing to sign right now."]) expect(html).toContain(text);
    expect(html).toContain("/api/portal/documents/mine/download");
    expect(html).not.toContain("Missing:");
  });

  it.each([HomePage, YourBoatPage])("never shows another client's records, even when their boat is asked for", async (page) => {
    const html = await show(page, BOAT_B);
    expect(html).toContain("Example One");
    expect(html).not.toMatch(/Private Boat B|theirs|private-to-b|Other Person/);
  });

  it.each([HomePage, YourBoatPage])("shows no internal files, notes or storage details", async (page) => {
    expect(await show(page)).not.toMatch(/comps|hidden|brochure|vector|INTERNAL NOTE|secret-path|service-token/);
  });

  it.each([HomePage, YourBoatPage])("shows nothing of the boat once access is revoked", async (page) => {
    currentUser = REVOKED;
    const html = await show(page, BOAT_A);
    expect(html).toContain("No boat on file yet");
    expect(html).not.toContain("Example One");
  });

  it.each([HomePage, YourBoatPage])("sends a signed-out visitor to login", async (page) => {
    currentUser = null;
    await expect(show(page)).rejects.toThrow("REDIRECT /login");
  });

  it("puts the agreement to sign first, then its later states", async () => {
    envelopes = { [A.id]: [envelope("one"), envelope("two"), envelope("mid", { status: "partially_signed", recipientStatus: "signed" }), envelope("done", { status: "completed", recipientStatus: "signed" }), envelope("later", { recipientStatus: "pending" })] };
    const html = await show(HomePage);
    expect(html).toContain("Agreement one is ready to sign");
    expect(html).toContain("/portal/contracts/one/sign");
    expect(html).toContain("1 more to sign");
    expect(html).toContain("Signed by you. Waiting for the other signatures");
    expect(html).toContain("/portal/contracts/done/signed-pdf?doc=doc-done");
    expect(html).not.toContain("Agreement later");
  });

  it("lists missing boat details and asks for them", async () => {
    currentUser = B;
    envelopes = {};
    const html = await show(HomePage);
    expect(html).toContain("Missing: year, builder, model, length, location");
    expect(html).toContain("Send us your boat&#x27;s year, builder, model, length, location");
  });

  it("says what could not load, and never that there is nothing", async () => {
    envelopes = null;
    let html = await show(HomePage);
    expect(html).toContain("Your agreements can&#x27;t be loaded");
    expect(html).toContain("Your next step can&#x27;t be loaded");
    expect(html).toContain("Example One");
    envelopes = {};
    broken.add("yachts");
    html = await show(HomePage);
    expect(html).toContain("Your boat can&#x27;t be loaded");
    expect(html).not.toMatch(/No boat on file|Nothing to do/);
    broken.clear();
    broken.add("portal_vessel_documents");
    html = await show(YourBoatPage);
    expect(html).toContain("Your photos can&#x27;t be loaded");
    expect(html).not.toContain("No photos yet");
  });

  it("treats an unconfirmed email as not loadable, without asking GrayYachts Sign", async () => {
    currentUser = { id: A.id, email: A.email };
    expect(await show(HomePage)).toContain("Your agreements can&#x27;t be loaded");
  });

  it("leaves agreements out when GrayYachts Sign is off", async () => {
    vi.stubEnv("GRAYSIGN_API_TOKEN", "");
    const html = await show(HomePage);
    expect(html).not.toContain("Agreements");
    expect(html).toContain("Nothing to do right now.");
  });
});

describe("the client menu", () => {
  const links = (isAdminUser: boolean) =>
    [...new Set([...renderToStaticMarkup(createElement(Sidebar, { contractsEnabled: true, isAdminUser })).matchAll(/href="([^"]+)"/g)].map((m) => m[1]))].filter((h) => h !== "/");

  it("is Home, Agreements, Your Boat and Documents", () => {
    expect(links(false)).toEqual(["/portal/dashboard", "/portal/contracts", "/portal/boat", "/portal/documents"]);
  });

  it("keeps the other pages for staff", () => {
    expect(links(true)).toEqual(expect.arrayContaining(["/catalog", "/compare", "/portal/leads", "/portal/marine-tech"]));
  });
});
