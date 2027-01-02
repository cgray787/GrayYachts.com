import { afterEach, beforeEach, expect, it, vi } from "vitest";

const files = new Map<string, string>();
const store = vi.hoisted(() => ({ insertLead: vi.fn(), uploadPhoto: vi.fn(), attachPhotos: vi.fn(), findRecentLead: vi.fn(), findLeadById: vi.fn(), listStrandedLeads: vi.fn() }));
const { LeadRefusedError } = vi.hoisted(() => ({ LeadRefusedError: class extends Error {} }));
vi.mock("@/lib/valuation-store", () => ({ ...store, LeadRefusedError }));
vi.mock("@/lib/yacht-photo-store", () => ({
  photoBucket: async () => ({
    put: async (key: string, value: ArrayBuffer) => void files.set(key, new TextDecoder().decode(value)),
    get: async (key: string) => (files.has(key) ? { arrayBuffer: async () => new TextEncoder().encode(files.get(key)!).buffer } : null),
    list: async ({ prefix }: { prefix: string }) => ({ truncated: false, objects: [...files.keys()].filter((key) => key.startsWith(prefix)).map((key) => ({ key })) }),
    delete: async (key: string) => void files.delete(key),
  }),
}));

import { POST } from "@/app/api/internal/valuation-backups/route";
import { restoreLeadBackups, saveLeadBackup } from "./valuation-backup";

const lead = { name: "Owner", email: "owner@example.com", phone: "4255550100", answers: { year_make_model: "1999 Zephyra 48" }, photos: [{ filename: "a.jpg", content: "/9j/" }] };
const ID = "00000000-0000-4000-8000-000000000001";

beforeEach(() => {
  files.clear();
  vi.spyOn(console, "error").mockImplementation(() => {});
  for (const fn of Object.values(store)) fn.mockReset();
  store.findRecentLead.mockResolvedValue(null);
  store.findLeadById.mockResolvedValue(null);
  store.insertLead.mockResolvedValue(ID);
  store.uploadPhoto.mockResolvedValue({ url: "u", path: "p", bytes: 1 });
  store.attachPhotos.mockResolvedValue(true);
  store.listStrandedLeads.mockResolvedValue([]);
});
afterEach(() => { vi.restoreAllMocks(); vi.unstubAllEnvs(); });

it("puts a lead back with its photos and its original time, then removes the copy", async () => {
  await saveLeadBackup(lead);
  expect(await restoreLeadBackups()).toEqual({ restored: 1, waiting: 0, refused: 0 });
  expect(store.insertLead.mock.calls[0][0]).toMatchObject({ email: lead.email, createdAt: expect.stringMatching(/^20/), attribution: { restored_from_backup: "true" } });
  expect(store.attachPhotos).toHaveBeenCalledWith(ID, [{ url: "u", path: "p", bytes: 1 }]);
  expect(files.size).toBe(0);
  expect(await restoreLeadBackups()).toEqual({ restored: 0, waiting: 0, refused: 0 });
  expect(store.insertLead).toHaveBeenCalledTimes(1);
});

it("keeps the copy while the database is still down", async () => {
  await saveLeadBackup(lead);
  store.findRecentLead.mockRejectedValue(new Error("Lead lookup HTTP 503"));
  expect(await restoreLeadBackups()).toEqual({ restored: 0, waiting: 1, refused: 0 });
  store.findRecentLead.mockResolvedValue(null);
  store.insertLead.mockRejectedValue(new Error("Lead insert HTTP 503"));
  expect(await restoreLeadBackups()).toEqual({ restored: 0, waiting: 1, refused: 0 });
  expect(files.size).toBe(1);
});

it("never adds a seller who is already on file, and finishes one left on hold", async () => {
  await saveLeadBackup(lead);
  store.findRecentLead.mockResolvedValue({ id: ID, status: "sent" });
  expect(await restoreLeadBackups()).toEqual({ restored: 1, waiting: 0, refused: 0 });
  expect(store.attachPhotos).not.toHaveBeenCalled();

  await saveLeadBackup(lead);
  store.findRecentLead.mockResolvedValue({ id: ID, status: "held" });
  await restoreLeadBackups();
  expect(store.attachPhotos).toHaveBeenCalledWith(ID, expect.any(Array));
  expect(store.insertLead).not.toHaveBeenCalled();
});

it("keeps the copy, photos and all, until the photos are attached and the lead released", async () => {
  await saveLeadBackup({ ...lead, lead_id: ID });
  store.uploadPhoto.mockRejectedValue(new Error("storage down"));
  expect(await restoreLeadBackups()).toEqual({ restored: 0, waiting: 1, refused: 0 });
  expect(store.attachPhotos).not.toHaveBeenCalled();
  store.uploadPhoto.mockResolvedValue({ url: "u", path: "p", bytes: 1 });
  store.attachPhotos.mockResolvedValue(false);
  expect(await restoreLeadBackups()).toEqual({ restored: 0, waiting: 1, refused: 0 });
  expect(JSON.parse([...files.values()][0]).photos).toHaveLength(1);
  store.attachPhotos.mockResolvedValue(true);
  expect(await restoreLeadBackups()).toEqual({ restored: 1, waiting: 0, refused: 0 });
  expect(store.attachPhotos).toHaveBeenLastCalledWith(ID, [{ url: "u", path: "p", bytes: 1 }]);
});

it("answers the seller after a day even if a photo never uploads", async () => {
  files.set("valuation-leads/old.json", JSON.stringify({ ...lead, lead_id: ID, saved_at: "2026-01-01T00:00:00.000Z" }));
  store.uploadPhoto.mockResolvedValue(null);
  expect(await restoreLeadBackups()).toEqual({ restored: 1, waiting: 0, refused: 0 });
  expect(store.attachPhotos).toHaveBeenCalledWith(ID, []);
});

it("two restores at once save the lead under one id", async () => {
  await saveLeadBackup({ ...lead, lead_id: ID });
  await Promise.all([restoreLeadBackups(), restoreLeadBackups()]);
  expect(new Set(store.insertLead.mock.calls.map(([input]) => input.id))).toEqual(new Set([ID]));
});

it("gives an older copy without an id the one in its file name, every time", async () => {
  await saveLeadBackup(lead);
  const inName = [...files.keys()][0].match(/([0-9a-f-]{36})\.json$/)![1];
  await restoreLeadBackups();
  expect(store.insertLead.mock.calls[0][0].id).toBe(inName);
});

it("restores only for the worker's own token and answers with counts, not people", async () => {
  await saveLeadBackup(lead);
  const call = (auth?: string) => POST(new Request("https://grayyachts.com/api/internal/valuation-backups", { method: "POST", headers: auth ? { authorization: auth } : {} }));
  expect((await call("Bearer x")).status).toBe(401);
  vi.stubEnv("VALUATION_SIGNAL_TOKEN", "t".repeat(40));
  expect((await call()).status).toBe(401);
  expect(store.insertLead).not.toHaveBeenCalled();
  const ok = await call(`Bearer ${"t".repeat(40)}`);
  expect([ok.status, await ok.text()]).toEqual([200, JSON.stringify({ restored: 1, waiting: 0, refused: 0, held: { released: 0, superseded: 0, waiting: 0 } })]);
});

it("sets aside copies the database refuses so they never block newer sellers", async () => {
  for (let i = 0; i < 10; i++) files.set(`valuation-leads/2026-01-0${i}.json`, i % 2 ? "not json" : JSON.stringify({ name: "No contact" }));
  await saveLeadBackup(lead);
  expect(await restoreLeadBackups()).toEqual({ restored: 0, waiting: 1, refused: 10 });
  expect(await restoreLeadBackups()).toEqual({ restored: 1, waiting: 0, refused: 0 });
  expect([...files.keys()].every((key) => key.startsWith("valuation-leads-refused/"))).toBe(true);

  await saveLeadBackup(lead);
  store.insertLead.mockResolvedValue(null);
  expect(await restoreLeadBackups()).toEqual({ restored: 0, waiting: 0, refused: 1 });

  await saveLeadBackup(lead);
  store.findRecentLead.mockRejectedValue(new LeadRefusedError("Lead lookup HTTP 400"));
  expect(await restoreLeadBackups()).toEqual({ restored: 0, waiting: 0, refused: 1 });
});

it("restores a copy from before the time was kept inside it, using the file name", async () => {
  const uuid = "11111111-1111-4111-8111-111111111111";
  files.set(`valuation-leads/2026-12-28T18:30:00.123Z-${uuid}.json`, JSON.stringify({ ...lead, vessel: "1999 Zephyra 48" }));
  expect(await restoreLeadBackups()).toEqual({ restored: 1, waiting: 0, refused: 0 });
  expect(store.findRecentLead).toHaveBeenCalledWith(lead.email, "1999 Zephyra 48", "2026-12-28T18:30:00.123Z");
  expect(store.insertLead.mock.calls[0][0]).toMatchObject({ id: uuid, createdAt: "2026-12-28T18:30:00.123Z" });
});

it("goes by its own lead, not an earlier answered one from the same seller about the same boat", async () => {
  store.findRecentLead.mockResolvedValue({ id: "00000000-0000-4000-8000-0000000000ff", status: "sent" });
  store.findLeadById.mockResolvedValue({ id: ID, status: "held" });
  await saveLeadBackup({ ...lead, lead_id: ID });
  expect(await restoreLeadBackups()).toEqual({ restored: 1, waiting: 0, refused: 0 });
  expect(store.findLeadById).toHaveBeenCalledWith(ID);
  expect(store.attachPhotos).toHaveBeenCalledWith(ID, [{ url: "u", path: "p", bytes: 1 }]);
  expect(store.insertLead).not.toHaveBeenCalled();
});
