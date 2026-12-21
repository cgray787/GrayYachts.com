import { describe, expect, it } from "vitest";
import {
  CLIENT_FOLDERS,
  groupByFolder,
  isClientFolder,
  isClientSafeDocument,
  safeDownloadName,
  toClientDocument,
  vesselRoleFor,
  type VesselDocumentRow,
} from "./access";
import {
  getAccessibleVessel,
  getDownloadableDocument,
  listAccessibleVessels,
  listVesselDocuments,
  type PortalDb,
} from "./server";
import {
  normalizeEmail,
  passwordResetRedirectTo,
  safeNextPath,
  validateNewPassword,
} from "./password-reset";
import { FakeDb } from "./fake-db.test-helper";

// People
const OWNER_A = "00000000-0000-4000-8000-00000000000a"; // owns vessel 1
const CO_OWNER = "00000000-0000-4000-8000-00000000000b";
const SPOUSE = "00000000-0000-4000-8000-00000000000c";
const CAPTAIN = "00000000-0000-4000-8000-00000000000d";
const REVOKED = "00000000-0000-4000-8000-00000000000e";
const OWNER_B = "00000000-0000-4000-8000-00000000000f"; // owns vessel 2
const STRANGER = "00000000-0000-4000-8000-000000000010";

// Vessels
const V1 = "10000000-0000-4000-8000-000000000001";
const V2 = "10000000-0000-4000-8000-000000000002";

// Documents
const D_LISTING = "20000000-0000-4000-8000-000000000001";
const D_MARKETING = "20000000-0000-4000-8000-000000000002";
const D_SURVEY = "20000000-0000-4000-8000-000000000003";
const D_OFFERS = "20000000-0000-4000-8000-000000000004";
const D_BROKER_FOLDER = "20000000-0000-4000-8000-000000000005";
const D_HIDDEN = "20000000-0000-4000-8000-000000000006";
const D_NOTE = "20000000-0000-4000-8000-000000000007";
const D_COMPS = "20000000-0000-4000-8000-000000000008";
const D_ADMIN = "20000000-0000-4000-8000-000000000009";
const D_ARCHIVED = "20000000-0000-4000-8000-00000000000a";
const D_V2 = "20000000-0000-4000-8000-00000000000b";

function vessel(id: string, user_id: string, name: string) {
  return { id, user_id, name, manufacturer: "Builder", model: "Model", year: 2019, length_m: "11.6", type: "motor_yacht", status: "for_sale", image_url: null };
}

function doc(id: string, yacht_id: string, folder: string, over: Partial<VesselDocumentRow> = {}): VesselDocumentRow {
  return {
    id, yacht_id, folder, client_visible: true, internal_kind: null, status: "active",
    title: "Doc " + id.slice(-2), description: null, file_name: "file-" + id.slice(-2) + ".pdf",
    file_type: "application/pdf", file_size: 1000, storage_bucket: "portal-vessel-documents",
    storage_path: yacht_id + "/" + id + ".pdf", source: "broker_upload", created_at: "2026-12-19T00:00:00Z",
    ...over,
  };
}

function db(): PortalDb {
  return new FakeDb({
    yachts: [vessel(V1, OWNER_A, "Sea Sprite"), vessel(V2, OWNER_B, "North Wind")],
    portal_vessel_members: [
      { yacht_id: V1, profile_id: CO_OWNER, role: "co_owner", revoked_at: null },
      { yacht_id: V1, profile_id: SPOUSE, role: "spouse", revoked_at: null },
      { yacht_id: V1, profile_id: CAPTAIN, role: "captain", revoked_at: null },
      { yacht_id: V1, profile_id: REVOKED, role: "captain", revoked_at: "2026-12-20T00:00:00Z" },
    ],
    portal_vessel_documents: [
      doc(D_LISTING, V1, "listing_agreement"),
      doc(D_MARKETING, V1, "marketing_assets"),
      doc(D_SURVEY, V1, "survey_mechanical"),
      doc(D_OFFERS, V1, "offers_closing"),
      doc(D_BROKER_FOLDER, V1, "broker_only", { client_visible: false }),
      doc(D_HIDDEN, V1, "offers_closing", { client_visible: false }),
      doc(D_NOTE, V1, "listing_agreement", { internal_kind: "broker_note" }),
      doc(D_COMPS, V1, "marketing_assets", { internal_kind: "comps" }),
      doc(D_ADMIN, V1, "survey_mechanical", { internal_kind: "admin_link" }),
      doc(D_ARCHIVED, V1, "listing_agreement", { status: "archived" }),
      doc(D_V2, V2, "listing_agreement"),
    ],
  }) as unknown as PortalDb;
}

const ids = (folders: { documents: { id: string }[] }[]) => folders.flatMap((f) => f.documents.map((d) => d.id)).sort();

describe("folder taxonomy", () => {
  it("has exactly the four client-safe folders", () => {
    expect([...CLIENT_FOLDERS]).toEqual(["listing_agreement", "marketing_assets", "survey_mechanical", "offers_closing"]);
  });
  it.each(["listing_agreement", "marketing_assets", "survey_mechanical", "offers_closing"])("accepts %s", (f) => {
    expect(isClientFolder(f)).toBe(true);
  });
  it.each(["broker_only", "comps", "Listing Agreement", "", "admin", null, 3])("rejects %s", (f) => {
    expect(isClientFolder(f)).toBe(false);
  });
  it("always returns all four folders in order", () => {
    expect(groupByFolder([]).map((g) => g.label)).toEqual(["Listing Agreement", "Marketing Assets", "Survey/Mechanical", "Offers & Closing"]);
  });
});

describe("client-safe document rule", () => {
  const base = doc(D_LISTING, V1, "listing_agreement");
  it("accepts a visible, active, unmarked document in a client folder", () => {
    expect(isClientSafeDocument(base)).toBe(true);
  });
  it.each([
    ["broker_only folder", { folder: "broker_only" }],
    ["not client visible", { client_visible: false }],
    ["null visibility", { client_visible: null }],
    ["broker note", { internal_kind: "broker_note" }],
    ["comps", { internal_kind: "comps" }],
    ["admin link", { internal_kind: "admin_link" }],
    ["archived", { status: "archived" }],
  ])("rejects %s", (_label, over) => {
    expect(isClientSafeDocument({ ...base, ...over } as VesselDocumentRow)).toBe(false);
  });
  it("never exposes storage location or visibility fields", () => {
    const out = toClientDocument(base) as unknown as Record<string, unknown>;
    for (const key of ["storage_path", "storage_bucket", "client_visible", "internal_kind", "storagePath"]) {
      expect(out).not.toHaveProperty(key);
    }
    expect(out.downloadUrl).toBe("/api/portal/documents/" + D_LISTING + "/download");
  });
});

describe("vessel access", () => {
  it("owner sees own vessel", async () => {
    expect((await listAccessibleVessels(db(), OWNER_A)).map((v) => [v.id, v.role])).toEqual([[V1, "owner"]]);
  });
  it.each([
    [CO_OWNER, "co_owner"],
    [SPOUSE, "spouse"],
    [CAPTAIN, "captain"],
  ])("shared member %s sees vessel 1 as %s", async (user, role) => {
    const vessels = await listAccessibleVessels(db(), user);
    expect(vessels.map((v) => v.id)).toEqual([V1]);
    expect(vessels[0].role).toBe(role);
    expect(vessels[0].access).toBe("member");
  });
  it("revoked member loses access, others keep it", async () => {
    expect(await listAccessibleVessels(db(), REVOKED)).toEqual([]);
    expect(await getAccessibleVessel(db(), REVOKED, V1)).toBeNull();
    expect(await getAccessibleVessel(db(), CAPTAIN, V1)).not.toBeNull();
  });
  it("never returns owner ids", async () => {
    const [v] = await listAccessibleVessels(db(), CO_OWNER);
    expect(v).not.toHaveProperty("user_id");
  });
  it("role helper ignores other people's memberships", () => {
    expect(vesselRoleFor(STRANGER, { id: V1, user_id: OWNER_A }, [{ yacht_id: V1, profile_id: CO_OWNER, role: "co_owner", revoked_at: null }])).toBeNull();
  });
});

describe("cross-vessel isolation", () => {
  it("user on vessel 1 cannot list vessel 2", async () => {
    for (const user of [OWNER_A, CO_OWNER, SPOUSE, CAPTAIN]) {
      expect((await listAccessibleVessels(db(), user)).map((v) => v.id)).not.toContain(V2);
      expect(await getAccessibleVessel(db(), user, V2)).toBeNull();
    }
  });
  it("user on vessel 1 cannot list vessel 2 documents", async () => {
    for (const user of [OWNER_A, CO_OWNER, SPOUSE, CAPTAIN, STRANGER]) {
      expect(await listVesselDocuments(db(), user, V2)).toBeNull();
    }
  });
  it("user on vessel 1 cannot download a vessel 2 document", async () => {
    for (const user of [OWNER_A, CO_OWNER, CAPTAIN]) {
      expect(await getDownloadableDocument(db(), user, D_V2)).toBeNull();
    }
  });
  it("vessel 2 owner cannot read vessel 1 or its documents", async () => {
    expect(await listVesselDocuments(db(), OWNER_B, V1)).toBeNull();
    expect(await getDownloadableDocument(db(), OWNER_B, D_LISTING)).toBeNull();
    expect(ids((await listVesselDocuments(db(), OWNER_B, V2) as { folders: { documents: { id: string }[] }[] }).folders)).toEqual([D_V2]);
  });
  it("malformed ids are rejected", async () => {
    expect(await getAccessibleVessel(db(), OWNER_A, "not-a-uuid")).toBeNull();
    expect(await getDownloadableDocument(db(), OWNER_A, "../etc")).toBeNull();
  });
});

describe("client-safe documents per vessel", () => {
  it.each([OWNER_A, CO_OWNER, SPOUSE, CAPTAIN])("user %s sees only the four safe documents on vessel 1", async (user) => {
    const result = await listVesselDocuments(db(), user, V1);
    expect(result).not.toBeNull();
    const r = result as Exclude<typeof result, null | "invalid_folder">;
    expect(r.folders.map((f) => f.folder)).toEqual([...CLIENT_FOLDERS]);
    expect(ids(r.folders)).toEqual([D_LISTING, D_MARKETING, D_SURVEY, D_OFFERS].sort());
  });
  it("broker-only, hidden, notes, comps, admin links, archived never appear", async () => {
    const r = (await listVesselDocuments(db(), CO_OWNER, V1)) as { folders: { documents: { id: string }[] }[] };
    const got = ids(r.folders);
    for (const bad of [D_BROKER_FOLDER, D_HIDDEN, D_NOTE, D_COMPS, D_ADMIN, D_ARCHIVED, D_V2]) expect(got).not.toContain(bad);
    expect(JSON.stringify(r)).not.toMatch(/storage_path|internal_kind|client_visible/);
  });
  it("folder filter returns only that folder", async () => {
    const r = (await listVesselDocuments(db(), CAPTAIN, V1, "survey_mechanical")) as { folders: { folder: string; documents: { id: string }[] }[] };
    expect(r.folders.map((f) => f.folder)).toEqual(["survey_mechanical"]);
    expect(ids(r.folders)).toEqual([D_SURVEY]);
  });
  it.each(["broker_only", "comps", "admin"])("folder filter %s is rejected", async (f) => {
    expect(await listVesselDocuments(db(), OWNER_A, V1, f)).toBe("invalid_folder");
  });
  it.each([D_BROKER_FOLDER, D_HIDDEN, D_NOTE, D_COMPS, D_ADMIN, D_ARCHIVED])("download of non-client-safe doc %s is refused even for the owner", async (id) => {
    expect(await getDownloadableDocument(db(), OWNER_A, id)).toBeNull();
  });
  it("download of a safe doc works for co-owner and returns storage location only server-side", async () => {
    const found = await getDownloadableDocument(db(), CO_OWNER, D_OFFERS);
    expect(found?.document.id).toBe(D_OFFERS);
    expect(found?.bucket).toBe("portal-vessel-documents");
  });
  it("revoked member cannot download", async () => {
    expect(await getDownloadableDocument(db(), REVOKED, D_LISTING)).toBeNull();
  });
});

describe("password reset helpers", () => {
  it("normalizes valid emails and rejects bad ones", () => {
    expect(normalizeEmail("  Person@Example.COM ")).toBe("person@example.com");
    for (const bad of ["", "nope", "a@b", 5, null, "a b@example.com"]) expect(normalizeEmail(bad)).toBeNull();
  });
  it("builds a callback redirect to the set-new-password page", () => {
    expect(passwordResetRedirectTo("https://grayyachts.com/")).toBe("https://grayyachts.com/auth/callback?next=%2Freset-password");
  });
  it("only allows same-site relative next paths", () => {
    expect(safeNextPath("/reset-password")).toBe("/reset-password");
    for (const bad of ["https://evil.example", "//evil.example", "/\\evil", null, ""]) {
      expect(safeNextPath(bad)).toBe("/portal/dashboard");
    }
  });
  it("validates new passwords", () => {
    expect(validateNewPassword("short", "short")).toBe("password_too_short");
    expect(validateNewPassword("longenoughpw", "different1")).toBe("password_mismatch");
    expect(validateNewPassword("longenoughpw", "longenoughpw")).toBeNull();
  });
  it("sanitizes download names", () => {
    expect(safeDownloadName("../../etc/passwd")).toBe("passwd");
    expect(safeDownloadName('a"b.pdf')).toBe("a_b.pdf");
  });
});

describe("password reset email template", () => {
  it("links with the token hash as query parameters the callback can read", async () => {
    const { readFileSync } = await import("node:fs");
    const tpl = readFileSync(new URL("../../../supabase/templates/recovery.html", import.meta.url), "utf8");
    expect(tpl).toContain("{{ .RedirectTo }}&amp;token_hash={{ .TokenHash }}&amp;type=recovery");
    expect(tpl).not.toContain("{{ .ConfirmationURL }}");
  });
});
