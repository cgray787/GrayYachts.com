// The real storage client over a fake network. Synthetic data only.
import { createClient } from "@supabase/supabase-js";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { FakeDb } from "./fake-db.test-helper";

const ME = "11111111-1111-4111-8111-111111111111";
const BOAT = "10000000-0000-4000-8000-000000000001";
const DOC = "20000000-0000-4000-8000-000000000001";
let storage: () => Promise<Response>;
vi.mock("@/lib/supabase/server", () => ({
  createClient: async () => ({
    auth: { getUser: async () => ({ data: { user: { id: ME } } }) },
    from: (table: string) =>
      new FakeDb({
        yachts: [{ id: BOAT, user_id: ME, name: "Example One" }],
        portal_vessel_members: [],
        portal_vessel_documents: [{ id: DOC, yacht_id: BOAT, folder: "survey_mechanical", client_visible: true, internal_kind: null, status: "active", title: "Survey", file_name: "survey.pdf", file_type: "application/pdf", storage_bucket: "b", storage_path: "p" }],
      }).from(table),
  }),
}));
vi.mock("@/lib/supabase/admin", () => ({ createAdminClient: () => createClient("https://db.example.test", "synthetic", { global: { fetch: () => storage() } }) }));
import { GET } from "@/app/api/portal/documents/[documentId]/download/route";

beforeEach(() => void vi.spyOn(console, "error").mockImplementation(() => {}));
afterEach(() => void vi.restoreAllMocks());

const status = async (answer: () => Promise<Response>) => {
  storage = answer;
  return (await GET(new Request("https://x.test"), { params: Promise.resolve({ documentId: DOC }) })).status;
};
const says = (http: number, statusCode: string, message: string) => async () => Response.json({ statusCode, error: "e", message }, { status: http });

it("sends the file", async () => {
  expect(await status(async () => new Response("file"))).toBe(200);
});

it("answers not found only when the file itself is missing", async () => {
  expect(await status(says(400, "404", "Object not found"))).toBe(404);
  expect(await status(says(404, "NoSuchKey", "Object not found"))).toBe(404);
});

it.each([
  ["the service is down", async () => new Response("bad gateway", { status: 502 })],
  ["the key is refused", says(400, "403", "Unauthorized")],
  ["the bucket is missing", says(400, "404", "Bucket not found")],
  ["it is asked too often", says(429, "429", "Too many requests")],
  ["the network fails", async () => Promise.reject(new TypeError("fetch failed"))],
])("says it is unavailable when %s", async (_name, answer) => {
  expect(await status(answer)).toBe(503);
});
