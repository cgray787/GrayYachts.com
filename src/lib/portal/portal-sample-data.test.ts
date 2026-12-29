// Clients never see made-up boats, records or activity in the portal.
import { readdirSync, readFileSync, statSync } from "node:fs";
import path from "node:path";
import { describe, expect, it, vi } from "vitest";

vi.mock("next/navigation", () => ({
  redirect: (to: string) => {
    throw new Error(`REDIRECT ${to}`);
  },
}));

import MaintenancePage from "@/app/(portal)/portal/maintenance/page";
import MyYachtsPage from "@/app/(portal)/portal/my-yachts/page";
import MyYachtPage from "@/app/(portal)/portal/my-yachts/[id]/page";

const SAMPLES = /Serenity|Windchaser|Aegean Star|\$12,450|James/;
const PORTAL = path.resolve(__dirname, "../../app/(portal)");

function files(dir: string): string[] {
  return readdirSync(dir).flatMap((name) => {
    const p = path.join(dir, name);
    return statSync(p).isDirectory() ? files(p) : [p];
  });
}

describe("sample data is out of the portal", () => {
  it("no portal page carries the old sample boats", () => {
    for (const file of files(PORTAL)) expect([file, SAMPLES.test(readFileSync(file, "utf8"))]).toEqual([file, false]);
  });

  it("the sample pages send old links to a real page", () => {
    expect(() => MaintenancePage()).toThrow("REDIRECT /portal/dashboard");
    expect(() => MyYachtsPage()).toThrow("REDIRECT /portal/boat");
    expect(() => MyYachtPage()).toThrow("REDIRECT /portal/boat");
    expect(readFileSync(path.resolve(__dirname, "../../components/portal/sidebar.tsx"), "utf8")).not.toContain("/portal/maintenance");
  });
});
