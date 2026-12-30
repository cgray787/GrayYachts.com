import { createElement, type ReactElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

// Synthetic data only. Renders the real Contracts page over a fake GraySign.
let currentUser: { id: string; email?: string; email_confirmed_at?: string } | null = null;
vi.mock("@/lib/supabase/server", () => ({
  createClient: async () => ({ auth: { getUser: async () => ({ data: { user: currentUser } }) } }),
}));
vi.mock("next/navigation", () => ({
  notFound: () => {
    throw new Error("NOT_FOUND");
  },
  redirect: (to: string) => {
    throw new Error(`REDIRECT ${to}`);
  },
}));

import ContractsPage from "@/app/(portal)/portal/contracts/page";
import { downloadForUser, GraySignError, type PortalEnvelope } from "./server";
import { createMockGraySign } from "./mock";

const CLIENT = { id: "11111111-1111-4111-8111-111111111111", email: "client.a@example.test" };
const OTHER = { id: "22222222-2222-4222-8222-222222222222", email: "client.b@example.test" };
const CONFIRMED = "2026-11-01T00:00:00Z";

function envelope(id: string, over: Partial<PortalEnvelope> = {}): PortalEnvelope {
  return {
    id,
    title: `Agreement ${id}`,
    status: "sent",
    recipientStatus: "invited",
    certificateAvailable: false,
    documents: [{ id: `doc-${id}`, name: "agreement.pdf" }],
    ...over,
  };
}

// Sent before the client had an account: the recipient is linked to no one.
const { api } = createMockGraySign([
  {
    id: null,
    email: CLIENT.email,
    envelopes: [
      envelope("to-sign"),
      envelope("not-my-turn", { recipientStatus: "pending" }),
      envelope("i-signed", { status: "partially_signed", recipientStatus: "signed" }),
      envelope("done", { status: "completed", recipientStatus: "signed", certificateAvailable: true }),
    ],
  },
  { id: OTHER.id, email: OTHER.email, envelopes: [envelope("private-to-b")] },
]);

let answer: (client: { id: string; email: string }) => Promise<Response>;
let requests = 0;

beforeEach(() => {
  vi.stubEnv("GRAYSIGN_API_URL", "https://api.example.test");
  vi.stubEnv("GRAYSIGN_API_TOKEN", "service-token-synthetic");
  requests = 0;
  answer = async (client) => Response.json({ envelopes: await api.listEnvelopes(client) });
  vi.stubGlobal("fetch", async (_input: URL | string, init: RequestInit = {}) => {
    requests += 1;
    const headers = new Headers(init.headers);
    return answer({
      id: headers.get("X-GraySign-Acting-User-Id") ?? "",
      email: headers.get("X-GraySign-Acting-User-Email") ?? "",
    });
  });
});

afterEach(() => {
  vi.unstubAllEnvs();
  vi.unstubAllGlobals();
  currentUser = null;
});

const render = async () => renderToStaticMarkup(createElement("div", null, (await ContractsPage()) as ReactElement));

describe("Contracts page", () => {
  it("shows waiting, signed and completed agreements sent before the client had an account", async () => {
    currentUser = { ...CLIENT, email_confirmed_at: CONFIRMED };
    const html = await render();
    expect(html).toContain("Agreement to-sign");
    expect(html).toContain("/portal/contracts/to-sign/sign");
    expect(html).toContain("Signed by you");
    expect(html).toContain("Agreement i-signed");
    expect(html).not.toContain("/portal/contracts/i-signed/");
    expect(html).toContain('/portal/contracts/done/signed-pdf?doc=doc-done"');
    expect(html).toContain("/portal/contracts/done/signed-pdf?doc=doc-done&amp;view=1");
    expect(html).toContain("/portal/contracts/done/certificate");
    // Not their turn yet, and another client's.
    expect(html).not.toContain("not-my-turn");
    expect(html).not.toContain("private-to-b");
    expect(html).not.toContain("service-token-synthetic");
  });

  it("shows the Pacific date for an agreement completed in the evening", async () => {
    currentUser = { ...CLIENT, email_confirmed_at: CONFIRMED };
    // 9:30 PM on December 29 in Seattle is already December 30 in UTC, which is what the server runs in.
    const done = envelope("done", { status: "completed", recipientStatus: "signed", completedAt: "2026-12-30T05:30:00Z" });
    answer = async () => Response.json({ envelopes: [done] });
    vi.stubEnv("TZ", "UTC");
    const html = await render();
    expect(html).toContain("Dec 29, 2026");
    expect(html).not.toContain("Dec 30, 2026");
  });

  it("another client sees only their own", async () => {
    currentUser = { ...OTHER, email_confirmed_at: CONFIRMED };
    const html = await render();
    expect(html).toContain("Agreement private-to-b");
    for (const id of ["to-sign", "i-signed", "done", "not-my-turn"]) expect(html).not.toContain(`Agreement ${id}`);
  });

  it("sends a signed out visitor and an unconfirmed email to login without asking GraySign", async () => {
    currentUser = null;
    await expect(render()).rejects.toThrow("REDIRECT /login");
    currentUser = { ...CLIENT };
    await expect(render()).rejects.toThrow("REDIRECT /login");
    expect(requests).toBe(0);
  });

  it.each([
    ["an error", async () => new Response("{}", { status: 503 })],
    ["a refused connection", async () => Promise.reject(new Error("unreachable"))],
    ["an answer without a list", async () => Response.json({ ok: true })],
    ["an empty JSON answer", async () => Response.json(null)],
  ])("says it could not load after %s, never that there are none", async (_name, failing) => {
    currentUser = { ...CLIENT, email_confirmed_at: CONFIRMED };
    answer = failing;
    const html = await render();
    expect(html).toContain("be loaded right now");
    expect(html).not.toContain("nothing to sign");
  });

  it("says there is nothing only when GraySign answered with an empty list", async () => {
    currentUser = { ...CLIENT, email_confirmed_at: CONFIRMED };
    answer = async () => Response.json({ envelopes: [] });
    expect(await render()).toContain("You have nothing to sign and no signed contracts right now.");
  });
});

describe("a download that fails", () => {
  it("says it failed on an outage, and is not found only when GraySign says so", async () => {
    const failing = (status: number) => ({ ...api, downloadSignedPdf: async () => Promise.reject(new GraySignError(status)) });
    for (const status of [500, 503, 401]) {
      const res = await downloadForUser(failing(status), CLIENT, "done", "pdf");
      expect(res.status).toBe(502);
      expect(await res.text()).toContain("be loaded right now");
    }
    expect((await downloadForUser(failing(404), CLIENT, "done", "pdf")).status).toBe(404);
    const listDown = { ...api, listEnvelopes: async () => Promise.reject(new Error("unreachable")) };
    expect((await downloadForUser(listDown, CLIENT, "done", "certificate")).status).toBe(502);
  });
});
