import { afterEach, beforeEach, expect, it, vi } from "vitest";

const files = new Map<string, string>();
const store = vi.hoisted(() => ({ insertLead: vi.fn(), uploadPhoto: vi.fn(), attachPhotos: vi.fn(), releaseLead: vi.fn(), findRecentLead: vi.fn() }));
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
  store.insertLead.mockResolvedValue(ID);
  store.uploadPhoto.mockResolvedValue({ url: "u", path: "p", bytes: 1 });
  store.attachPhotos.mockResolvedValue(true);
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

it("releases a lead that was saved but left on hold, and leaves a marker when a restored one is not released", async () => {
  await saveLeadBackup({ held_lead_id: ID });
  await restoreLeadBackups();
  expect(store.releaseLead).toHaveBeenCalledWith(ID);
  expect(files.size).toBe(0);

  store.attachPhotos.mockResolvedValue(false);
  await saveLeadBackup(lead);
  await restoreLeadBackups();
  expect([...files.values()].map((v) => JSON.parse(v).held_lead_id)).toEqual([ID]);
});

it("restores only for the worker's own token and answers with counts, not people", async () => {
  await saveLeadBackup(lead);
  const call = (auth?: string) => POST(new Request("https://grayyachts.com/api/internal/valuation-backups", { method: "POST", headers: auth ? { authorization: auth } : {} }));
  expect((await call("Bearer x")).status).toBe(401);
  vi.stubEnv("VALUATION_SIGNAL_TOKEN", "t".repeat(40));
  expect((await call()).status).toBe(401);
  expect(store.insertLead).not.toHaveBeenCalled();
  const ok = await call(`Bearer ${"t".repeat(40)}`);
  expect([ok.status, await ok.text()]).toEqual([200, JSON.stringify({ restored: 1, waiting: 0, refused: 0 })]);
});

it("sets aside copies the database refuses so they never block newer sellers", async () => {
  for (let i = 0; i < 10; i++) files.set(`valuation-leads/2026-01-0${i}.json`, i % 2 ? "not json" : JSON.stringify({ saved_at: "2026-01-01T00:00:00Z", name: "No contact" }));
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
