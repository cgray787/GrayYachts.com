import { readdirSync, readFileSync, statSync } from "node:fs";
import path from "node:path";
import { expect, it } from "vitest";
import { toMaintenanceRecord } from "./records";

it("keeps no invented person, boat, price or contact in the portal's client pages", () => {
  const root = path.resolve(__dirname, "../../app/(portal)/portal");
  const files = (dir: string): string[] => readdirSync(dir).flatMap((n) => (statSync(path.join(dir, n)).isDirectory() ? files(path.join(dir, n)) : [path.join(dir, n)]));
  const source = ["services"].flatMap((d) => files(path.join(root, d))).map((f) => readFileSync(f, "utf8")).join("\n");
  expect(source).not.toMatch(/Serenity|Windchaser|Aegean|Monaco|"James"|DEMO_|\) 555-|Torres|Lindgren|Nakamura|Swenson|Rogers|Morrison|Lisa Chen|Medina|Reeves|\$\d/);
  // Marina claims nobody has confirmed.
  expect(source).not.toMatch(/priority access|priority placement|preferred rates|"Total Slips", value: "\d/i);
  // Nobody is on file, so nothing may say that someone is vetted, insured or available.
  expect(source).not.toMatch(/trusted|recommended by|partners|expert|professional|experienced c|insured|on schedule|service available|captain available|crew available|services offered|we help with|curated|eco-friendly/i);
});

it("the shared helpers bring no server code into the browser", () => {
  const source = readFileSync(path.resolve(__dirname, "records.ts"), "utf8");
  expect(source).not.toMatch(/^import (?!type)[^;]*(graysign\/server|\.\/server|records-data)"/m);
});

it("keeps the recorded day whatever the time zone", () => {
  const at = (day: string, now: string) => toMaintenanceRecord({ id: "x", yacht_id: null, service_date: day, category: "engine", title: "Job", description: null, technician: null, cost: null }, [], new Date(now));
  expect(at("2026-03-01", "2026-03-01T12:00:00Z")).toMatchObject({ date: "Mar 1, 2026", month: "March 2026", upcoming: true });
  // 11 PM in Seattle on Mar 1 is already Mar 2 in UTC.
  expect(at("2026-03-01", "2026-03-02T07:00:00Z").upcoming).toBe(true);
  expect(at("2026-03-01", "2026-03-02T09:00:00Z").upcoming).toBe(false);
});
