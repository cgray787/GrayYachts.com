// A removed login whose session is still valid must be refused by every site
// gate that goes on to use the server's own credentials. Synthetic data only.
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { NextRequest } from "next/server";

type User = Record<string, unknown> & { id: string; email: string };
let currentUser: User | null = null;
let currentClaims: Record<string, unknown> = {};
const updatePassword = vi.fn();

const supabase = {
  auth: {
    getUser: async () => ({ data: { user: currentUser } }),
    getClaims: async () => ({ data: { claims: currentClaims }, error: null }),
    updateUser: updatePassword,
  },
};
vi.mock("@/lib/supabase/server", () => ({ createClient: async () => supabase }));
vi.mock("@supabase/ssr", () => ({ createServerClient: () => supabase }));
vi.mock("@/lib/supabase/config", () => ({
  isSupabaseConfigured: () => true,
  getSupabaseConfig: () => ({ url: "https://db.example.test", anonKey: "anon-synthetic" }),
}));
// Reaching a privileged client means the gate let the caller through.
const reached = vi.fn(() => {
  throw new Error("REACHED");
});
vi.mock("@/lib/supabase/admin", () => ({ createAdminClient: () => reached() }));
vi.mock("@/lib/marine-tech/supabase", () => ({ createMarineTechClient: () => reached() }));
vi.mock("next/navigation", () => ({
  redirect: (to: string) => {
    throw new Error(`REDIRECT ${to}`);
  },
  notFound: () => {
    throw new Error("NOT_FOUND");
  },
}));

import { isPortalUserRemoved } from "./removed-login";
import { portalSession } from "./server";
import { graySignSession } from "@/lib/graysign/server";
import { POST as signRoute } from "@/app/(portal)/portal/contracts/[id]/sign/route";
import { GET as pdfRoute } from "@/app/(portal)/portal/contracts/[id]/signed-pdf/route";
import { GET as certificateRoute } from "@/app/(portal)/portal/contracts/[id]/certificate/route";
import { POST as passwordRoute } from "@/app/api/portal/auth/password-update/route";
import { middleware } from "@/middleware";
import ResetPasswordPage from "@/app/(auth)/reset-password/page";
import { ExpiredLink } from "@/app/(auth)/reset-password/expired-link";
import { SetPasswordForm } from "@/app/(auth)/reset-password/set-password-form";
import { requireMarineTechAdmin } from "@/lib/marine-tech/guard";
import { setStage } from "@/app/(portal)/portal/leads/actions";
import { addFacebookLead } from "@/app/(portal)/portal/leads/new/actions";
import { saveLeadProfile } from "@/app/(portal)/portal/leads/[id]/profile-actions";
import { approveOutreach } from "@/app/(portal)/portal/content-review/actions";
import { updateJobSchedule } from "@/app/(portal)/portal/marine-tech/actions";
import LeadsPage from "@/app/(portal)/portal/leads/page";
import NewLeadPage from "@/app/(portal)/portal/leads/new/page";
import AllLeadsPage from "@/app/(portal)/portal/leads/all/page";
import LeadPage from "@/app/(portal)/portal/leads/[id]/page";
import ContentReviewPage from "@/app/(portal)/portal/content-review/page";
import OutreachPage from "@/app/(portal)/portal/content-review/outreach/page";
import BlogQueuePage from "@/app/(portal)/portal/content-review/blog/page";
import BlogDetailPage from "@/app/(portal)/portal/content-review/blog/[id]/page";
import MarineTechPage from "@/app/(portal)/portal/marine-tech/page";
import JobsPage from "@/app/(portal)/portal/marine-tech/jobs/page";
import CampaignsPage from "@/app/(portal)/portal/marine-tech/campaigns/page";
import ReportPage from "@/app/(portal)/portal/marine-tech/reports/[id]/page";

const FUTURE = "2999-01-01T00:00:00Z";
const ACTIVE: User = {
  id: "11111111-1111-4111-8111-111111111111",
  email: "connorgray41@gmail.com", // the admin allow-list address
  email_confirmed_at: "2026-11-01T00:00:00Z",
  app_metadata: {},
};
const REMOVED: [string, Record<string, unknown>][] = [
  ["banned", { banned_until: FUTURE }],
  ["banned with an unreadable date", { banned_until: "forever" }],
  ["marked removed", { app_metadata: { portal_access_disabled_at: "2026-12-23T10:00:00Z" } }],
  ["soft deleted", { deleted_at: "2026-12-23T10:00:00Z" }],
];

const params = <T>(value: T) => Promise.resolve(value);
const pages: [string, () => unknown][] = [
  ["leads", () => LeadsPage()],
  ["new lead", () => NewLeadPage()],
  ["all leads", () => AllLeadsPage()],
  ["lead", () => LeadPage({ params: params({ id: "1" }) })],
  ["content review", () => ContentReviewPage()],
  ["outreach", () => OutreachPage()],
  ["blog queue", () => BlogQueuePage()],
  ["blog draft", () => BlogDetailPage({ params: params({ id: "1" }) })],
  ["marine tech", () => MarineTechPage({ searchParams: params({}) })],
  ["jobs", () => JobsPage({ searchParams: params({}) })],
  ["campaigns", () => CampaignsPage()],
  ["report", () => ReportPage({ params: params({ id: "1" }) })],
];
const actions: [string, () => Promise<unknown>, RegExp][] = [
  ["setStage", () => setStage("1", "opener_sent"), /forbidden/],
  ["addFacebookLead", () => addFacebookLead({} as never), /forbidden/],
  ["saveLeadProfile", () => saveLeadProfile("1", {} as never), /forbidden/],
  ["approveOutreach", () => approveOutreach("1"), /forbidden/],
  ["updateJobSchedule", () => updateJobSchedule(new FormData()), /Not authorized/],
];

const portalRequest = () => new NextRequest("https://site.example.test/portal/dashboard");
const contractContext = { params: params({ id: "envelope-1" }) };
const contractRequest = () => new Request("https://site.example.test/portal/contracts/envelope-1/sign", {
  method: "POST",
  headers: { origin: "https://site.example.test" },
});
const passwordRequest = () => new Request("https://site.example.test/api/portal/auth/password-update", {
  method: "POST",
  headers: { origin: "null", "sec-fetch-site": "same-origin" },
  body: "{}",
});

const graySignFetch = vi.fn(async () => Response.json({ envelopes: [] }));

beforeEach(() => {
  vi.stubEnv("GRAYSIGN_API_URL", "https://sign.example.test");
  vi.stubEnv("GRAYSIGN_API_TOKEN", "service-token-synthetic");
  vi.stubGlobal("fetch", graySignFetch);
});
afterEach(() => {
  vi.unstubAllEnvs();
  vi.unstubAllGlobals();
  vi.clearAllMocks();
  currentUser = null;
  currentClaims = {};
});

// A session fresh from a recovery link, which would otherwise get the form.
const linkClaims = () => ({ sub: ACTIVE.id, amr: [{ method: "otp", timestamp: Math.floor(Date.now() / 1000) }] });
const resetPage = () => ResetPasswordPage({ searchParams: params({}) });

describe("isPortalUserRemoved", () => {
  it.each(REMOVED)("%s", (_label, change) => {
    expect(isPortalUserRemoved({ ...ACTIVE, ...change })).toBe(true);
  });

  it.each([
    ["no removal fields", {}],
    ["an expired ban", { banned_until: "2020-01-01T00:00:00Z" }],
    ["empty values", { banned_until: "", deleted_at: "", app_metadata: { portal_access_disabled_at: "" } }],
    ["cleared values", { banned_until: null, deleted_at: null, app_metadata: { portal_access_disabled_at: null } }],
    ["a client-edited marker", { user_metadata: { portal_access_disabled_at: FUTURE } }],
  ])("allows %s", (_label, change) => {
    expect(isPortalUserRemoved({ ...ACTIVE, ...change })).toBe(false);
  });
});

describe.each(REMOVED)("a %s login with a live session", (_label, change) => {
  beforeEach(() => {
    currentUser = { ...ACTIVE, ...change };
  });

  it("has no portal or GraySign session", async () => {
    expect(await portalSession()).toBeNull();
    expect(await graySignSession()).toBeNull();
  });

  it("cannot sign or download an envelope, and GraySign is never called", async () => {
    for (const route of [signRoute, pdfRoute, certificateRoute]) {
      const res = await route(contractRequest(), contractContext);
      expect(res.headers.get("Content-Type") ?? "").not.toContain("pdf");
      expect(res.ok).toBe(false);
    }
    expect(graySignFetch).not.toHaveBeenCalled();
  });

  it("cannot change the password or open portal pages", async () => {
    expect((await passwordRoute(passwordRequest())).status).toBe(401);
    expect(updatePassword).not.toHaveBeenCalled();
    expect((await middleware(portalRequest())).headers.get("location")).toContain("/login");
  });

  it("is not shown the set-password form, even from a fresh link session", async () => {
    currentClaims = linkClaims();
    expect((await resetPage()).type).toBe(ExpiredLink);
  });

  it("is refused by every admin gate before any privileged client is made", async () => {
    expect(await requireMarineTechAdmin()).toEqual({ ok: false, status: 403 });
    for (const [name, run, refusal] of actions) await expect(run(), name).rejects.toThrow(refusal);
    for (const [name, render] of pages) await expect(async () => render(), name).rejects.toThrow(/REDIRECT \/login/);
    expect(reached).not.toHaveBeenCalled();
  });
});

describe("an active login", () => {
  beforeEach(() => {
    currentUser = ACTIVE;
  });

  it("gets portal and GraySign sessions and portal pages", async () => {
    expect((await portalSession())?.userId).toBe(ACTIVE.id);
    expect((await graySignSession())?.client).toEqual({ id: ACTIVE.id, email: ACTIVE.email });
    expect((await middleware(portalRequest())).headers.get("location")).toBeNull();
  });

  it("is shown the set-password form from a fresh link session", async () => {
    currentClaims = linkClaims();
    expect((await resetPage()).type).toBe(SetPasswordForm);
  });

  it("reaches GraySign from each envelope route", async () => {
    for (const route of [signRoute, pdfRoute, certificateRoute]) {
      graySignFetch.mockClear();
      await route(contractRequest(), contractContext);
      expect(graySignFetch).toHaveBeenCalled();
    }
  });

  it("passes the admin gates", async () => {
    expect((await requireMarineTechAdmin()).ok).toBe(true);
    await expect(setStage("1", "opener_sent")).rejects.toThrow("REACHED");
    await expect(approveOutreach("1")).rejects.toThrow("REACHED");
    await expect(LeadsPage()).rejects.toThrow("REACHED");
  });
});
