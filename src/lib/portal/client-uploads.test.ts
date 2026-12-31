// A client sending files: who may, what is accepted, and what is stored. Synthetic data only.
import { beforeEach, expect, it, vi } from "vitest";
import { FakeDb } from "./fake-db.test-helper";
import { coverPhoto } from "./records";
import { sniffType, uploadKindsFor, uploadName } from "./uploads";

const ME = "11111111-1111-4111-8111-111111111111", OTHER = "22222222-2222-4222-8222-222222222222";
const BOAT = "10000000-0000-4000-8000-000000000001", THEIRS = "10000000-0000-4000-8000-000000000002";
type Row = Record<string, unknown>;
let role: string | null, docs: Row[], files: Map<string, Uint8Array>, insertFails: boolean, signedIn: boolean, held: number | null, limited: boolean;

vi.mock("@/lib/supabase/server", () => ({
  createClient: async () => ({
    auth: { getUser: async () => ({ data: { user: signedIn ? { id: ME } : null } }) },
    from: (table: string) => new FakeDb({
      yachts: [{ id: BOAT, user_id: role ? OTHER : ME, name: "Example One" }, { id: THEIRS, user_id: OTHER, name: "Example Two" }],
      portal_vessel_members: role ? [{ yacht_id: BOAT, profile_id: ME, role, revoked_at: null }] : [],
    }).from(table),
  }),
}));
vi.mock("@/lib/rate-limit", () => ({ PORTAL_UPLOAD_LIMIT: {}, rateLimited: async () => ({ limited }) }));
vi.mock("@/lib/supabase/admin", () => ({
  createAdminClient: () => ({
    from: () => {
      const match: [string, unknown][] = [];
      let insert: Row | null = null, head = false;
      const q = {
        select: (_c: string, o?: { head?: boolean }) => { head = Boolean(o?.head); return q; },
        eq: (c: string, v: unknown) => { match.push([c, v]); return q; },
        limit: () => q,
        insert: (row: Row) => { insert = row; return q; },
        single: async () => {
          if (insertFails) return { data: null, error: { code: "23514" } };
          const row = { id: "30000000-0000-4000-8000-000000000001", status: "active", internal_kind: null, created_at: "2026-12-31T00:00:00Z", ...insert };
          docs.push(row);
          return { data: row, error: null };
        },
        then: (ok: (v: unknown) => unknown) => {
          const found = docs.filter((d) => match.every(([c, v]) => d[c] === v));
          return Promise.resolve(head ? { count: held ?? found.length, error: null } : { data: found, error: null }).then(ok);
        },
      };
      return q;
    },
    storage: { from: () => ({
      upload: async (path: string, bytes: Uint8Array) => { files.set(path, bytes); return { error: null }; },
      remove: async (paths: string[]) => { paths.forEach((p) => files.delete(p)); return { error: null }; },
    }) },
  }),
}));
import { POST } from "@/app/api/portal/vessels/[vesselId]/documents/route";

const PDF = new TextEncoder().encode("%PDF-1.7 example");
const JPG = new Uint8Array([0xff, 0xd8, 0xff, 0xe0, 1, 2, 3]);
beforeEach(() => {
  role = null; docs = []; files = new Map(); insertFails = false; signedIn = true; held = null; limited = false;
  vi.spyOn(console, "error").mockImplementation(() => {});
});
async function send(body: Uint8Array, { kind = "service", name = "Report.pdf", boat = BOAT, origin = "https://grayyachts.com" as string | null } = {}) {
  const headers: Record<string, string> = { "x-upload-kind": kind, "x-file-name": encodeURIComponent(name) };
  if (origin) headers.origin = origin;
  const res = await POST(new Request("https://grayyachts.com/x", { method: "POST", headers, body: body as Uint8Array<ArrayBuffer> }), { params: Promise.resolve({ vesselId: boat }) });
  return { status: res.status, body: (await res.json()) as { error?: string; already?: boolean; document?: Row } };
}

it("keeps the file privately, visible to the boat's people, and hides where it is stored", async () => {
  const r = await send(PDF, { name: "Engine  service.PDF" });
  expect(r.status).toBe(201);
  expect(docs[0]).toMatchObject({ yacht_id: BOAT, folder: "survey_mechanical", client_visible: true, source: "client_upload", uploaded_by: ME, file_type: "application/pdf", file_name: "Engine service.pdf", title: "Engine service", storage_bucket: "portal-vessel-documents" });
  expect([...files.keys()][0]).toMatch(new RegExp(`^${BOAT}/client/[0-9a-f-]{36}\\.pdf$`));
  expect(JSON.stringify(r.body)).not.toMatch(/storage|sha256|uploaded_by/);
});

it("never touches a boat that is not theirs, or anything when signed out or sent from another site", async () => {
  expect((await send(PDF, { boat: THEIRS })).status).toBe(404);
  expect((await send(PDF, { origin: "https://evil.example" })).status).toBe(403);
  expect((await send(PDF, { origin: null })).status).toBe(403);
  signedIn = false;
  expect((await send(PDF)).status).toBe(401);
  expect([docs.length, files.size]).toEqual([0, 0]);
});

it("registration and title are for owners only, and an unknown role sends nothing", async () => {
  expect(uploadKindsFor("co_owner")).toContain("registration");
  for (const r of ["captain", "spouse"]) {
    role = r;
    expect((await send(PDF, { kind: "registration" })).status).toBe(403);
    expect((await send(PDF)).status).toBe(201);
    docs = [];
  }
  role = "crew";
  expect((await send(PDF)).status).toBe(403);
  for (const kind of ["", "constructor", "offers_closing"]) { role = null; expect((await send(PDF, { kind })).status).toBe(403); }
});

it("goes by what the file is, not what it says it is", async () => {
  expect((await send(new TextEncoder().encode("<html><script>"), { name: "photo.jpg", kind: "photos" })).body.error).toBe("wrong_type");
  expect((await send(PDF, { kind: "photos", name: "photo.jpg" })).body.error).toBe("photos_only");
  expect((await send(new Uint8Array())).body.error).toBe("empty");
  expect((await send(JPG, { kind: "photos", name: "../../a/b.exe" })).status).toBe(201);
  expect(docs[0].file_name).toBe("b.jpg");
  expect(sniffType(new TextEncoder().encode("\0\0\0\x18ftypheic"))?.ext).toBe("heic");
  expect(uploadName("", "pdf")).toBe("Upload.pdf");
});

it("stops at 20 MB, at the file limit, and when sent too fast", async () => {
  const big = new Uint8Array(20 * 1024 * 1024 + 1); big.set(PDF);
  expect((await send(big)).status).toBe(413);
  held = 200;
  expect((await send(PDF)).body.error).toBe("full");
  limited = true;
  expect((await send(PDF)).status).toBe(429);
  expect(files.size).toBe(0);
});

it("the same file twice is kept once, and a failed record leaves no stray file", async () => {
  await send(PDF);
  expect(await send(PDF)).toMatchObject({ status: 200, body: { already: true } });
  expect([docs.length, files.size]).toEqual([1, 1]);
  insertFails = true;
  expect((await send(JPG)).status).toBe(503);
  expect(files.size).toBe(1);
});

it("a client's photo never replaces the listing photo", () => {
  const photo = (id: string, source: string, createdAt: string) => ({ downloadUrl: id, source, createdAt, folder: "marketing_assets", fileType: "image/jpeg" }) as never;
  expect(coverPhoto([photo("theirs", "client_upload", "2026-12-31"), photo("ours", "broker_upload", "2026-12-01")], "listing")).toBe("ours");
  expect(coverPhoto([photo("theirs", "client_upload", "2026-12-31")], "listing")).toBe("listing");
  expect(coverPhoto([photo("theirs", "client_upload", "2026-12-31")])).toBe("theirs");
  expect(coverPhoto([])).toBeNull();
});
