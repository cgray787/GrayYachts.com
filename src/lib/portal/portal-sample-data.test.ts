// Clients never see made-up boats, records or activity in the portal.
import { createElement, type ReactElement } from "react";
import { readdirSync, readFileSync, statSync } from "node:fs";
import path from "node:path";
import { renderToStaticMarkup } from "react-dom/server";
import { afterEach, describe, expect, it, vi } from "vitest";
import { FakeDb } from "./fake-db.test-helper";

let supabase: () => unknown;
vi.mock("@/lib/supabase/server", () => ({ createClient: async () => supabase() }));
vi.mock("next/navigation", () => ({
  redirect: (to: string) => {
    throw new Error(`REDIRECT ${to}`);
  },
  unstable_rethrow: (error: unknown) => {
    if (error instanceof Error && error.message.startsWith("REDIRECT")) throw error;
  },
}));

import DashboardPage from "@/app/(portal)/portal/dashboard/page";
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

afterEach(() => vi.unstubAllEnvs());

describe("sample data is out of the portal", () => {
  it("no portal page carries the old sample boats", () => {
    for (const file of files(PORTAL)) expect([file, SAMPLES.test(readFileSync(file, "utf8"))]).toEqual([file, false]);
  });

  it("the sample pages send old links to a real page", () => {
    expect(() => MaintenancePage()).toThrow("REDIRECT /portal/dashboard");
    expect(() => MyYachtsPage()).toThrow("REDIRECT /portal/documents");
    expect(() => MyYachtPage()).toThrow("REDIRECT /portal/documents");
    expect(readFileSync(path.resolve(__dirname, "../../components/portal/sidebar.tsx"), "utf8")).not.toContain("/portal/maintenance");
  });

  it("a dashboard that cannot load says so", async () => {
    vi.stubEnv("NEXT_PUBLIC_SUPABASE_URL", "https://db.example.test");
    supabase = () => {
      throw new Error("unreachable");
    };
    const html = renderToStaticMarkup(createElement("div", null, (await DashboardPage()) as ReactElement));
    expect(html).toContain("be loaded right now");
    expect(html).not.toMatch(/No yachts on file|No activity yet/);
  });

  it("a signed-out visitor goes to login", async () => {
    vi.stubEnv("NEXT_PUBLIC_SUPABASE_URL", "https://db.example.test");
    supabase = () => Object.assign(new FakeDb({}), { auth: { getUser: async () => ({ data: { user: null } }) } });
    await expect(DashboardPage()).rejects.toThrow("REDIRECT /login");
  });
});
