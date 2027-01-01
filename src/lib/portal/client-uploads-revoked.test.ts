// A removed login whose session is still valid can neither send nor read boat
// files. The person owns the boat throughout, so only the session gate can
// refuse them. Synthetic data only.
import { beforeEach, describe, expect, it, vi } from "vitest";
import { FakeDb } from "./fake-db.test-helper";

type Row = Record<string, unknown>;
const ME = "11111111-1111-4111-8111-111111111111";
const BOAT = "10000000-0000-4000-8000-000000000001";
const DOC = "30000000-0000-4000-8000-000000000001";
const ACTIVE: Row = { id: ME, email: "client@example.invalid", app_metadata: {} };
const existing: Row = {
  id: DOC, yacht_id: BOAT, folder: "survey_mechanical", client_visible: true, internal_kind: null, status: "active",
  title: "Survey", description: null, file_name: "Survey.pdf", file_type: "application/pdf", file_size: 8,
  storage_bucket: "portal-vessel-documents", storage_path: `${BOAT}/survey.pdf`, source: "broker_upload", created_at: "2026-12-01T00:00:00Z",
};

let user: Row | null;
let saved: Row[];
const readDb = vi.fn((table: string) => new FakeDb({ yachts: [{ id: BOAT, user_id: ME, name: "Example One" }], portal_vessel_documents: [existing] }).from(table));
const rateLimited = vi.fn(async () => ({ limited: false }));
const upload = vi.fn(async () => ({ error: null }));
const download = vi.fn(async () => ({ data: new Blob(["%PDF-1.7"]), error: null }));
const createAdminClient = vi.fn(() => ({
  from: () => {
    let insert: Row = {}, head = false;
    const q = {
      select: (_c: string, o?: { head?: boolean }) => { head = Boolean(o?.head); return q; },
      eq: () => q,
      limit: () => q,
      insert: (row: Row) => { insert = row; return q; },
      single: async () => {
        const row = { ...existing, ...insert };
        saved.push(row);
        return { data: row, error: null };
      },
      then: (ok: (v: unknown) => unknown) => Promise.resolve(head ? { count: 0, error: null } : { data: [], error: null }).then(ok),
    };
    return q;
  },
  storage: { from: () => ({ upload, download }) },
}));

vi.mock("@/lib/supabase/server", () => ({
  createClient: async () => ({
    auth: { getUser: async () => ({ data: { user }, error: user ? null : { code: "user_not_found" } }) },
    from: (table: string) => readDb(table),
  }),
}));
vi.mock("@/lib/rate-limit", () => ({ PORTAL_UPLOAD_LIMIT: {}, rateLimited: () => rateLimited() }));
vi.mock("@/lib/supabase/admin", () => ({ createAdminClient: () => createAdminClient() }));

import { GET, POST } from "@/app/api/portal/vessels/[vesselId]/documents/route";
import { GET as downloadRoute } from "@/app/api/portal/documents/[documentId]/download/route";

const context = { params: Promise.resolve({ vesselId: BOAT }) };
const url = `https://grayyachts.com/api/portal/vessels/${BOAT}/documents`;
const uploadRequest = () => new Request(url, {
  method: "POST",
  headers: { origin: "https://grayyachts.com", "x-upload-kind": "service", "x-file-name": "Report.pdf" },
  body: "%PDF-1.7 example",
});
const send = (request = uploadRequest()) => POST(request, context);
const list = () => GET(new Request(url), context);
const fetchFile = () => downloadRoute(new Request("https://grayyachts.com/x"), { params: Promise.resolve({ documentId: DOC }) });

beforeEach(() => {
  vi.clearAllMocks();
  user = ACTIVE;
  saved = [];
});

async function expectRefused(res: Response) {
  expect(res.status).toBe(401);
  expect(await res.json()).toEqual({ error: "unauthorized" });
  // Refused at the gate: nothing looked up, and no service-role client made.
  expect(readDb).not.toHaveBeenCalled();
  expect(createAdminClient).not.toHaveBeenCalled();
}

describe.each<[string, Row | null]>([
  ["banned", { ...ACTIVE, banned_until: "2999-01-01T00:00:00Z" }],
  ["soft-deleted", { ...ACTIVE, deleted_at: "2026-12-23T10:00:00Z" }],
  ["access-disabled", { ...ACTIVE, app_metadata: { portal_access_disabled_at: "2026-12-23T10:00:00Z" } }],
  ["hard-deleted", null],
])("a %s login", (_label, state) => {
  beforeEach(() => {
    user = state;
  });

  it("cannot upload: 401, the file is not read, and nothing is saved", async () => {
    const request = uploadRequest();
    await expectRefused(await send(request));
    expect(request.bodyUsed).toBe(false);
    expect(rateLimited).not.toHaveBeenCalled();
    expect(upload).not.toHaveBeenCalled();
    expect(saved).toEqual([]);
  });

  it("cannot list the boat's files", async () => {
    await expectRefused(await list());
  });

  it("cannot download a file", async () => {
    await expectRefused(await fetchFile());
    expect(download).not.toHaveBeenCalled();
  });
});

it.each<[string, Row]>([
  ["an active login", ACTIVE],
  ["a login whose ban has expired", { ...ACTIVE, banned_until: "2020-01-01T00:00:00Z" }],
])("%s can upload, list and download", async (_label, state) => {
  user = state;
  expect((await send()).status).toBe(201);
  expect(upload).toHaveBeenCalledTimes(1);
  expect(saved).toMatchObject([{ yacht_id: BOAT, uploaded_by: ME, source: "client_upload" }]);
  const listed = await list();
  expect(listed.status).toBe(200);
  expect(JSON.stringify(await listed.json())).toContain(DOC);
  expect((await fetchFile()).status).toBe(200);
});

it("removal takes effect on the very next request", async () => {
  expect((await send()).status).toBe(201);
  expect((await list()).status).toBe(200);
  user = { ...ACTIVE, app_metadata: { portal_access_disabled_at: "2026-12-23T10:00:00Z" } };
  expect((await send()).status).toBe(401);
  expect((await list()).status).toBe(401);
  expect(upload).toHaveBeenCalledTimes(1);
  expect(saved).toHaveLength(1);
});
