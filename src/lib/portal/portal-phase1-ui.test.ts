import { describe, expect, it } from "vitest";
import { readFileSync } from "node:fs";
import { isAdminNavHref, visibleNavItems } from "./nav";
import { buildPeople, displayName, listVesselPeople } from "./members";
import {
  countDocuments,
  countLabel,
  fileKindLabel,
  fileSizeLabel,
  peopleLabel,
  pickVessel,
  roleLabel,
  statusLabel,
  vesselSpec,
} from "./ui";
import { FakeDb } from "./fake-db.test-helper";
import type { ClientVessel, FolderGroup } from "./access";
import type { PortalDb } from "./server";

const src = (p: string) => readFileSync(new URL("../../" + p, import.meta.url), "utf8");

const NAV = [
  { href: "/portal/dashboard" },
  { href: "/catalog" },
  { href: "/portal/documents" },
  { href: "/portal/contracts" },
  { href: "/portal/services", subItems: [{ href: "/portal/services/insurance" }] },
  { href: "/portal/marine-tech" },
  { href: "/portal/content-review", subItems: [{ href: "/portal/content-review/blog" }] },
  { href: "/portal/leads" },
];

describe("sidebar admin gating", () => {
  it("hides every admin link from clients", () => {
    const hrefs = visibleNavItems(NAV, false).flatMap((i) => [i.href, ...(i.subItems ?? []).map((s) => s.href)]);
    for (const admin of ["/portal/marine-tech", "/portal/content-review", "/portal/content-review/blog", "/portal/leads"]) {
      expect(hrefs).not.toContain(admin);
    }
    expect(hrefs).toContain("/portal/documents");
    expect(hrefs).toContain("/portal/contracts");
    expect(hrefs).toContain("/portal/services/insurance");
  });
  it("keeps the full navigation for admins", () => {
    expect(visibleNavItems(NAV, true)).toEqual(NAV);
  });
  it("matches admin prefixes exactly, not lookalikes", () => {
    expect(isAdminNavHref("/portal/leads/all")).toBe(true);
    expect(isAdminNavHref("/portal/leads?tab=1")).toBe(true);
    expect(isAdminNavHref("/portal/leadsomething")).toBe(false);
    expect(isAdminNavHref("/portal/documents")).toBe(false);
  });
  it("sidebar uses the gate and defaults to hidden; layout passes the verified admin check", () => {
    const sidebar = src("components/portal/sidebar.tsx");
    expect(sidebar).toContain("visibleNavItems(allItems, isAdminUser)");
    expect(sidebar).toContain("isAdminUser = false");
    const layout = src("app/(portal)/layout.tsx");
    expect(layout).toContain("adminUser = isAdmin(user?.email)");
    expect(layout).toContain("isAdminUser={adminUser}");
  });
});

const V1 = "10000000-0000-4000-8000-000000000001";
const V2 = "10000000-0000-4000-8000-000000000002";
const OWNER = "00000000-0000-4000-8000-00000000000a";
const CO = "00000000-0000-4000-8000-00000000000b";
const CAPT = "00000000-0000-4000-8000-00000000000d";
const REVOKED = "00000000-0000-4000-8000-00000000000e";
const OTHER = "00000000-0000-4000-8000-00000000000f";

function tables() {
  return {
    yachts: [
      { id: V1, user_id: OWNER, name: "Sea Sprite" },
      { id: V2, user_id: OTHER, name: "North Wind" },
    ],
    portal_vessel_members: [
      { yacht_id: V1, profile_id: CO, role: "co_owner", revoked_at: null },
      { yacht_id: V1, profile_id: CAPT, role: "captain", revoked_at: null },
      { yacht_id: V1, profile_id: REVOKED, role: "spouse", revoked_at: "2026-12-20T00:00:00Z" },
    ],
    profiles: [
      { id: OWNER, full_name: "Jordan Reyes", email: "owner@example.invalid" },
      { id: CO, full_name: "Morgan Reyes", email: "co@example.invalid" },
      { id: CAPT, full_name: "", email: "capt@example.invalid" },
      { id: REVOKED, full_name: "Revoked Person" },
      { id: OTHER, full_name: "Other Owner" },
    ],
  };
}

describe("people with access", () => {
  it("lists owner and active members with roles, marking the caller", async () => {
    const db = new FakeDb(tables()) as unknown as PortalDb;
    const people = await listVesselPeople(db, db, CO, V1);
    expect(people).toEqual([
      { name: "Jordan Reyes", role: "owner", isYou: false },
      { name: "Morgan Reyes", role: "co_owner", isYou: true },
      { name: "Portal member", role: "captain", isYou: false },
    ]);
  });
  it("never exposes emails, profile ids, or revoked people", async () => {
    const db = new FakeDb(tables()) as unknown as PortalDb;
    const text = JSON.stringify(await listVesselPeople(db, db, OWNER, V1));
    expect(text).not.toMatch(/@|example|00000000|Revoked/);
  });
  it("refuses users without access to the vessel", async () => {
    const db = new FakeDb(tables()) as unknown as PortalDb;
    expect(await listVesselPeople(db, db, OTHER, V1)).toBeNull();
    expect(await listVesselPeople(db, db, CO, V2)).toBeNull();
    expect(await listVesselPeople(db, db, REVOKED, V1)).toBeNull();
    expect(await listVesselPeople(db, db, CO, "bad-id")).toBeNull();
  });
  it("ignores members from another vessel and falls back for blank names", () => {
    const people = buildPeople(
      V1,
      OWNER,
      [{ yacht_id: V2, profile_id: OTHER, role: "captain", revoked_at: null }],
      new Map([[OWNER, "  Jordan   Reyes "]]),
      OWNER,
    );
    expect(people).toEqual([{ name: "Jordan Reyes", role: "owner", isYou: true }]);
    expect(displayName(null)).toBe("Portal member");
  });
});

describe("documents page view model", () => {
  const v = (id: string): ClientVessel => ({
    id, name: id, manufacturer: "Ocean", model: "38", year: 2019, lengthM: 11.6, type: "motor_yacht",
    status: "for_sale", location: null, imageUrl: null, role: "co_owner", access: "member",
  });
  it("labels roles", () => {
    expect(["owner", "co_owner", "spouse", "captain", "x"].map(roleLabel)).toEqual(["Owner", "Co-owner", "Spouse", "Captain", "Member"]);
  });
  it("builds vessel spec and status", () => {
    expect(vesselSpec(v("a"))).toBe("2019 Ocean 38 · 38 ft");
    expect(statusLabel("for_sale")).toBe("Listed for sale");
    expect(statusLabel(null)).toBeNull();
  });
  it("picks requested vessel only when accessible", () => {
    expect(pickVessel([v("a"), v("b")], "b")?.id).toBe("b");
    expect(pickVessel([v("a")], "zzz")?.id).toBe("a");
    expect(pickVessel([], "a")).toBeNull();
  });
  it("formats counts, sizes, and kinds", () => {
    expect(peopleLabel(1)).toBe("1 person has access");
    expect(peopleLabel(3)).toBe("3 people have access");
    expect(countLabel(1)).toBe("1 document");
    expect(fileSizeLabel(1536)).toBe("2 KB");
    expect(fileSizeLabel(2.5 * 1024 * 1024)).toBe("2.5 MB");
    expect(fileKindLabel("application/pdf", "x.pdf")).toBe("PDF");
    expect(fileKindLabel(null, "photos.zip")).toBe("ZIP");
  });
  it("counts documents across folders", () => {
    const folders = [{ documents: [1, 2] }, { documents: [] }, { documents: [3] }] as unknown as FolderGroup[];
    expect(countDocuments(folders)).toBe(3);
  });
});

describe("reset and documents pages", () => {
  it("login links Forgot password to /forgot-password", () => {
    const login = src("app/(auth)/login/page.tsx");
    expect(login).toContain('href="/forgot-password"');
    expect(login).not.toContain("contact your Gray Yachts advisor to reset");
  });
  it("forgot-password posts to the reset API and shows the generic message", () => {
    // The approved screens moved the form into a shared component and the
    // confirmation into the "Check Your Email" screen.
    const page = src("app/(auth)/forgot-password/page.tsx");
    const form = src("app/(auth)/reset-password/request-link-form.tsx");
    const sent = src("app/(auth)/reset-password/link-sent.tsx");
    expect(page).toContain("RequestLinkForm");
    expect(page).toContain("<LinkSent />");
    expect(form).toContain('"/api/portal/auth/password-reset"');
    expect(sent).toContain("If an account exists for that email, a link to set your password is on its way.");
  });
  it("reset-password posts to the update API, validates confirmation, and redirects", () => {
    const page = src("app/(auth)/reset-password/page.tsx");
    const form = src("app/(auth)/reset-password/set-password-form.tsx");
    const expired = src("app/(auth)/reset-password/expired-link.tsx");
    expect(page).toContain("<SetPasswordForm");
    expect(form).toContain('"/api/portal/auth/password-update"');
    expect(form).toContain("password !== confirm");
    expect(form).toContain('router.push("/portal/dashboard")');
    expect(expired).toContain('"Email Me a New Link"');
  });
  it("documents page uses the Phase 1 APIs and has no sample documents", () => {
    const page = src("app/(portal)/portal/documents/seller-documents-client.tsx");
    expect(page).toContain('"/api/portal/vessels"');
    expect(page).toContain('"/documents"');
    expect(page).toContain("doc.downloadUrl");
    expect(page).toContain('href="/portal/contracts"');
    expect(page).toContain("GrayYachts Sign");
    expect(page).not.toMatch(/USCG Certificate|Serenity II|supabase/);
    expect(page).not.toMatch(/Jeff Brown|JBY/);
  });
  it("Contracts card is gated on GrayYachts Sign availability, like the sidebar", () => {
    const client = src("app/(portal)/portal/documents/seller-documents-client.tsx");
    const page = src("app/(portal)/portal/documents/page.tsx");
    expect(page).toContain("contractsEnabled={isGraySignEnabled()}");
    expect(client).toContain("{contractsEnabled && (");
    expect(client).toContain("contractsEnabled = false");
  });
});
