// Signed agreements and the Offers & Closing folder are for a boat's owners and
// co-owners only. The fake
// database has no row-level security, so the checks in code are what is tested.
// Synthetic data.
import { createElement, type ReactElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { FakeDb } from "./fake-db.test-helper";

const ME = "11111111-1111-4111-8111-111111111111";
const BOAT = "10000000-0000-4000-8000-000000000001";
let db: FakeDb;
const download = vi.fn(async () => ({ data: new Blob(["file"]), error: null }));
vi.mock("@/lib/supabase/server", () => ({
  createClient: async () => ({
    auth: { getUser: async () => ({ data: { user: { id: ME, email: "me@example.test", email_confirmed_at: "2026-11-01T00:00:00Z" } } }) },
    from: (table: string) => db.from(table),
  }),
}));
vi.mock("@/lib/supabase/admin", () => ({ createAdminClient: () => ({ storage: { from: () => ({ download }) } }) }));
vi.mock("next/navigation", () => ({
  redirect: (to: string) => {
    throw new Error(`REDIRECT ${to}`);
  },
  notFound: () => {
    throw new Error("NOT_FOUND");
  },
}));

import ContractsPage from "@/app/(portal)/portal/contracts/page";
import DashboardPage from "@/app/(portal)/portal/dashboard/page";
import YachtPage from "@/app/(portal)/portal/my-yachts/[id]/page";
import MyYachtsPage from "@/app/(portal)/portal/my-yachts/page";
import { GET as downloadRoute } from "@/app/api/portal/documents/[documentId]/download/route";
import { GET as listRoute } from "@/app/api/portal/vessels/[vesselId]/documents/route";

const ID = { filed: "20000000-0000-4000-8000-000000000001", other: "20000000-0000-4000-8000-000000000002", byHand: "20000000-0000-4000-8000-000000000003", survey: "20000000-0000-4000-8000-000000000004", offer: "20000000-0000-4000-8000-000000000005" };
const doc = (id: string, folder: string, source: string, name: string) => ({
  id, yacht_id: BOAT, folder, client_visible: true, internal_kind: null, status: "active", title: name, description: null, file_name: `${name}.pdf`,
  file_type: "application/pdf", file_size: 2048, storage_bucket: "portal-vessel-documents", storage_path: id, source, created_at: "2026-12-10T20:00:00Z",
});
const member = (role: unknown, revoked_at: string | null = null) => (db.tables.portal_vessel_members = [{ yacht_id: BOAT, profile_id: ME, role, revoked_at } as object]);
let envelopes: object[];

beforeEach(() => {
  vi.stubEnv("GRAYSIGN_API_URL", "https://api.example.test");
  vi.stubEnv("GRAYSIGN_API_TOKEN", "service-token-synthetic");
  vi.stubGlobal("fetch", async () => Response.json({ envelopes }));
  download.mockClear();
  envelopes = [];
  db = new FakeDb({
    profiles: [{ id: ME, full_name: "Sample Person" }],
    yachts: [{ id: BOAT, user_id: "99999999-9999-4999-8999-999999999999", name: "Example One", builder: "Example", model: "40", year: 2020, length_m: null, type: null, status: null, location: null }],
    portal_vessel_documents: [
      doc(ID.filed, "listing_agreement", "graysign", "secret-listing"),
      // Filed by the signing service in another folder: the source marks it.
      doc(ID.other, "offers_closing", "graysign", "secret-addendum"),
      // Filed by hand: the folder marks it.
      doc(ID.byHand, "listing_agreement", "broker_upload", "secret-by-hand"),
      doc(ID.offer, "offers_closing", "broker_upload", "secret-offer"),
      doc(ID.survey, "survey_mechanical", "broker_upload", "Survey"),
    ],
    maintenance_records: [],
    activity_log: [],
    portal_profile_builds: [{ envelope_id: "env-1", yacht_id: BOAT }],
  });
});
afterEach(() => {
  vi.unstubAllEnvs();
  vi.unstubAllGlobals();
});

const html = async (page: () => Promise<unknown>) => renderToStaticMarkup(createElement("div", null, (await page()) as ReactElement));
const yacht = () => html(() => YachtPage({ params: Promise.resolve({ id: BOAT }) }));
const open = (documentId: string) => downloadRoute(new Request("https://x.test"), { params: Promise.resolve({ documentId }) });
const list = (query = "") => listRoute(new Request(`https://x.test/${query}`), { params: Promise.resolve({ vesselId: BOAT }) });
const AGREEMENTS = [ID.filed, ID.other, ID.byHand, ID.offer];
const TRACE = /secret|agreement|offer|closing/i;

describe.each(["spouse", "captain", "crew", "viewer", "Owner", "", null, undefined])("a person on the boat with role %j", (role) => {
  beforeEach(() => void member(role));

  it("cannot open a signed agreement by its address", async () => {
    for (const id of AGREEMENTS) expect((await open(id)).status).toBe(404);
    expect(download).not.toHaveBeenCalled();
    expect((await open(ID.survey)).status).toBe(200);
  });

  it("finds no trace of one in the document list", async () => {
    const body = await (await list()).text();
    expect(body).not.toMatch(TRACE);
    expect(body).toContain("Survey");
    expect(await (await list("?folder=listing_agreement")).json()).toMatchObject({ folders: [] });
    expect(await (await list("?folder=offers_closing")).json()).toMatchObject({ folders: [] });
  });

  it("finds no trace of one on any page, count or activity", async () => {
    const dashboard = await html(DashboardPage);
    expect(dashboard).toMatch(/>1<\/p><p[^>]*>Documents/);
    expect(dashboard).toContain("Survey added to Documents");
    for (const page of [dashboard, await html(MyYachtsPage), await yacht()]) {
      expect(page).not.toMatch(TRACE);
      expect(page).toContain("Example One");
    }
    expect(await yacht()).not.toMatch(/contracts to show|contracts can/);
  });

  it("sees no free-text activity, which could name an agreement or an offer", async () => {
    db.tables.activity_log = [{ id: "1", user_id: ME, yacht_id: BOAT, action: "secret offer received", created_at: "2026-12-12T20:00:00Z" }];
    expect(await html(DashboardPage)).not.toMatch(TRACE);
  });

  it("sees exactly the same pages when the boat has no agreement at all", async () => {
    const pages = async () => [await (await list()).text(), await html(DashboardPage), await yacht(), await html(ContractsPage)];
    const withAgreements = await pages();
    db.tables.portal_vessel_documents = db.tables.portal_vessel_documents.filter((d) => !AGREEMENTS.includes((d as { id: string }).id));
    db.tables.portal_profile_builds = [];
    expect(await pages()).toEqual(withAgreements);
  });

  it("still sees their own copy in Contracts when they signed it, without a boat link", async () => {
    envelopes = [{ id: "env-1", title: "Signed by me", status: "completed", recipientStatus: "signed", certificateAvailable: false, sentAt: null, documents: [{ id: "d", name: "a.pdf" }] }];
    const page = await html(ContractsPage);
    expect(page).toContain("Signed by me");
    expect(page).not.toContain("View yacht");
    expect(await yacht()).not.toContain("Signed by me");
  });
});

describe.each(["owner", "co_owner"])("a person on the boat with role %s", (role) => {
  it("sees and opens every signed agreement", async () => {
    member(role);
    for (const id of AGREEMENTS) expect((await open(id)).status).toBe(200);
    const body = await (await list()).text();
    for (const name of ["secret-listing", "secret-addendum", "secret-by-hand", "secret-offer", "Offers & Closing"]) expect(body).toContain(name);
    expect(await html(DashboardPage)).toMatch(/>5<\/p><p[^>]*>Documents/);
    expect(await yacht()).toContain("Contracts</h2>");
    db.tables.portal_vessel_documents = [];
    db.tables.activity_log = [{ id: "1", user_id: ME, yacht_id: BOAT, action: "Offer received", created_at: "2026-12-12T20:00:00Z" }];
    expect(await html(DashboardPage)).toContain("Offer received");
  });

  it("sees nothing once removed from the boat", async () => {
    member(role, "2026-12-01T00:00:00Z");
    for (const id of [...AGREEMENTS, ID.survey]) expect((await open(id)).status).toBe(404);
    expect((await list()).status).toBe(404);
    await expect(yacht()).rejects.toThrow("NOT_FOUND");
    expect(await html(DashboardPage)).not.toMatch(/secret|Example One/);
    expect(download).not.toHaveBeenCalled();
  });
});

it("the boat's direct owner sees every signed agreement", async () => {
  (db.tables.yachts[0] as { user_id: string }).user_id = ME;
  for (const id of AGREEMENTS) expect((await open(id)).status).toBe(200);
});
