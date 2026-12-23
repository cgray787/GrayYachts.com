// Vessel column mapping and failed-query behaviour for the client portal.
import { afterEach, describe, expect, it, vi } from "vitest";
import { toClientVessel, type VesselRow } from "./access";
import {
  getAccessibleVessel,
  listAccessibleVessels,
  listVesselDocuments,
  PortalDataError,
  VESSEL_COLUMNS,
  type PortalDb,
} from "./server";
import { listVesselPeople } from "./members";
import { FakeDb } from "./fake-db.test-helper";

const OWNER = "00000000-0000-4000-8000-00000000000a";
const MEMBER = "00000000-0000-4000-8000-00000000000b";
const V1 = "10000000-0000-4000-8000-000000000001";
const V2 = "10000000-0000-4000-8000-000000000002";

const liveRow: VesselRow = {
  id: V1,
  user_id: OWNER,
  name: "Sea Sprite",
  builder: "Nordic Tug",
  model: "37",
  year: 2004,
  length_m: "11.6",
  type: "trawler",
  status: "for_sale",
};

/** FakeDb that records selected columns and can fail chosen tables the way PostgREST does. */
type AnyQuery = Record<string, unknown>;

class RecordingDb extends FakeDb {
  selects: { table: string; columns: string }[] = [];
  constructor(tables: Record<string, object[]>, private failing: Record<string, { code: string; message: string }> = {}) {
    super(tables);
  }
  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  from(table: string): any {
    const q = super.from(table) as unknown as AnyQuery;
    const origSelect = (q.select as (...a: unknown[]) => unknown).bind(q);
    q.select = (columns?: string, ...rest: unknown[]) => {
      this.selects.push({ table, columns: columns ?? "*" });
      return origSelect(columns, ...rest);
    };
    const failure = this.failing[table];
    if (failure) {
      q.then = (resolve: (v: unknown) => unknown) => Promise.resolve({ data: null, error: failure }).then(resolve);
    }
    return q;
  }
}

afterEach(() => vi.restoreAllMocks());

describe("vessel rows use the live yachts columns", () => {
  it("selects builder and no photo column", async () => {
    const db = new RecordingDb({ yachts: [liveRow], portal_vessel_members: [] });
    await listAccessibleVessels(db as unknown as PortalDb, OWNER);
    const yachtSelects = db.selects.filter((s) => s.table === "yachts");
    expect(yachtSelects.length).toBeGreaterThan(0);
    for (const s of yachtSelects) {
      const cols = s.columns.split(",").map((c) => c.trim());
      expect(cols).toContain("builder");
      expect(cols).not.toContain("manufacturer");
      expect(cols).not.toContain("image_url");
    }
    expect(VESSEL_COLUMNS).not.toMatch(/manufacturer|image_url/);
  });

  it("shows builder as the manufacturer and the no-photo state", async () => {
    const db = new FakeDb({ yachts: [liveRow], portal_vessel_members: [] });
    const vessels = await listAccessibleVessels(db as unknown as PortalDb, OWNER);
    expect(vessels).toHaveLength(1);
    expect(vessels[0].manufacturer).toBe("Nordic Tug");
    expect(vessels[0].imageUrl).toBeNull();
  });

  it("maps a missing builder to null", () => {
    const v = toClientVessel({ ...liveRow, builder: null }, { role: "owner", access: "owner" });
    expect(v.manufacturer).toBeNull();
    expect(v.imageUrl).toBeNull();
  });
});

describe("a failed portal query is an error, logged, never an empty list", () => {
  const missingColumn = { code: "42703", message: "column yachts.manufacturer does not exist" };

  it("listAccessibleVessels throws and logs when the owned vessels query fails", async () => {
    const log = vi.spyOn(console, "error").mockImplementation(() => {});
    const db = new RecordingDb({ yachts: [liveRow], portal_vessel_members: [] }, { yachts: missingColumn });
    await expect(listAccessibleVessels(db as unknown as PortalDb, OWNER)).rejects.toBeInstanceOf(PortalDataError);
    expect(log).toHaveBeenCalledWith("[portal] query failed:", "owned vessels", "42703", "column yachts.manufacturer does not exist");
  });

  it("listAccessibleVessels throws when the memberships query fails", async () => {
    vi.spyOn(console, "error").mockImplementation(() => {});
    const db = new RecordingDb({ yachts: [], portal_vessel_members: [] }, { portal_vessel_members: { code: "42501", message: "permission denied" } });
    await expect(listAccessibleVessels(db as unknown as PortalDb, OWNER)).rejects.toBeInstanceOf(PortalDataError);
  });

  it("listAccessibleVessels throws when the shared vessels query fails", async () => {
    vi.spyOn(console, "error").mockImplementation(() => {});
    const shared = { ...liveRow, id: V2, user_id: "00000000-0000-4000-8000-00000000000f" };
    const base = new RecordingDb({
      yachts: [shared],
      portal_vessel_members: [{ yacht_id: V2, profile_id: MEMBER, role: "spouse", revoked_at: null }],
    });
    // Fail only the second yachts query (the .in lookup for member vessels).
    let yachtCalls = 0;
    const db: PortalDb = {
      from(table: string) {
        const q = base.from(table) as AnyQuery;
        if (table === "yachts" && ++yachtCalls === 2) {
          q.then = (resolve: (v: unknown) => unknown) =>
            Promise.resolve({ data: null, error: missingColumn }).then(resolve);
        }
        return q;
      },
    };
    await expect(listAccessibleVessels(db, MEMBER)).rejects.toBeInstanceOf(PortalDataError);
  });

  it("getAccessibleVessel and listVesselDocuments throw when the vessel lookup fails", async () => {
    vi.spyOn(console, "error").mockImplementation(() => {});
    const db = new RecordingDb({ yachts: [liveRow], portal_vessel_members: [], portal_vessel_documents: [] }, { yachts: missingColumn });
    await expect(getAccessibleVessel(db as unknown as PortalDb, OWNER, V1)).rejects.toBeInstanceOf(PortalDataError);
    await expect(listVesselDocuments(db as unknown as PortalDb, OWNER, V1)).rejects.toBeInstanceOf(PortalDataError);
  });

  it("listVesselDocuments throws when the documents query fails", async () => {
    vi.spyOn(console, "error").mockImplementation(() => {});
    const db = new RecordingDb(
      { yachts: [liveRow], portal_vessel_members: [], portal_vessel_documents: [] },
      { portal_vessel_documents: { code: "42703", message: "column does not exist" } },
    );
    await expect(listVesselDocuments(db as unknown as PortalDb, OWNER, V1)).rejects.toBeInstanceOf(PortalDataError);
  });

  it("listVesselPeople logs and throws when the owner lookup fails", async () => {
    const log = vi.spyOn(console, "error").mockImplementation(() => {});
    const db = new FakeDb({ yachts: [liveRow], portal_vessel_members: [] });
    const admin = new RecordingDb({ yachts: [liveRow] }, { yachts: { code: "XX000", message: "boom 'secret value'" } });
    await expect(listVesselPeople(db as unknown as PortalDb, admin, OWNER, V1)).rejects.toThrow("owner lookup failed");
    expect(log).toHaveBeenCalledWith("[portal] query failed:", "vessel owner", "XX000", "boom '?'");
  });

  it("returns an empty list only when the queries succeed with no rows", async () => {
    const db = new FakeDb({ yachts: [], portal_vessel_members: [] });
    await expect(listAccessibleVessels(db as unknown as PortalDb, OWNER)).resolves.toEqual([]);
  });
});
