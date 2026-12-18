import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

// Synthetic data only. The signed-in user is whatever `currentUser` holds.
let currentUser: { id: string } | null = null;
vi.mock("@/lib/supabase/server", () => ({
  createClient: async () => ({
    auth: { getUser: async () => ({ data: { user: currentUser } }) },
  }),
}));

import {
  countWaitingForSignature,
  downloadForUser,
  getGraySign,
  isGraySignEnabled,
  signRedirect,
  splitEnvelopes,
  type PortalEnvelope,
} from "./server";
import { createMockGraySign, MOCK_SIGN_TOKEN } from "./mock";
import { POST as signRoute } from "@/app/(portal)/portal/contracts/[id]/sign/route";
import { GET as pdfRoute } from "@/app/(portal)/portal/contracts/[id]/signed-pdf/route";
import { GET as certificateRoute } from "@/app/(portal)/portal/contracts/[id]/certificate/route";

const USER_A = "11111111-1111-4111-8111-111111111111";
const USER_B = "22222222-2222-4222-8222-222222222222";
const API_TOKEN = "service-token-synthetic";

function envelope(id: string, over: Partial<PortalEnvelope> = {}): PortalEnvelope {
  return {
    id,
    title: `Listing Agreement ${id}`,
    status: "sent",
    senderName: "Test Broker",
    sentAt: "2026-12-01T00:00:00Z",
    recipientStatus: "invited",
    certificateAvailable: false,
    documents: [{ id: `doc-${id}`, name: "agreement.pdf" }],
    ...over,
  };
}
const done = (id: string) =>
  envelope(id, { status: "completed", recipientStatus: "signed", certificateAvailable: true, completedAt: "2026-12-05T00:00:00Z" });

const data = () => ({
  [USER_A]: [envelope("a-open"), done("a-done")],
  [USER_B]: [envelope("b-open"), done("b-done")],
});

const ctx = (id: string) => ({ params: Promise.resolve({ id }) });

afterEach(() => {
  vi.unstubAllEnvs();
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
  currentUser = null;
});

describe("off switch", () => {
  it("is off unless both variables are set", () => {
    expect(isGraySignEnabled({})).toBe(false);
    expect(isGraySignEnabled({ GRAYSIGN_API_URL: "https://api.example.test" })).toBe(false);
    expect(isGraySignEnabled({ GRAYSIGN_API_TOKEN: API_TOKEN })).toBe(false);
    expect(getGraySign({})).toBeNull();
    expect(isGraySignEnabled({ GRAYSIGN_API_URL: "https://api.example.test", GRAYSIGN_API_TOKEN: API_TOKEN })).toBe(true);
  });

  it("makes no request and 404s every route when off", async () => {
    vi.stubEnv("GRAYSIGN_API_URL", "");
    vi.stubEnv("GRAYSIGN_API_TOKEN", "");
    const fetchSpy = vi.fn();
    vi.stubGlobal("fetch", fetchSpy);
    currentUser = { id: USER_A };

    expect(await countWaitingForSignature()).toBe(0);
    expect((await signRoute(new Request("https://portal.example.test/x", { method: "POST" }), ctx("a-open"))).status).toBe(404);
    expect((await pdfRoute(new Request("https://portal.example.test/x"), ctx("a-done"))).status).toBe(404);
    expect((await certificateRoute(new Request("https://portal.example.test/x"), ctx("a-done"))).status).toBe(404);
    expect(fetchSpy).not.toHaveBeenCalled();
  });
});

describe("HTTP client", () => {
  it("sends the bearer token in a header and the given profile id, never the token in a URL", async () => {
    const seen: { url: string; init: RequestInit }[] = [];
    const fakeFetch = (async (url: URL | string, init: RequestInit) => {
      seen.push({ url: String(url), init });
      return Response.json({ envelopes: [envelope("a-open")], url: `https://sign.example.test/s#${MOCK_SIGN_TOKEN}` });
    }) as unknown as typeof fetch;
    const api = getGraySign({ GRAYSIGN_API_URL: "https://api.example.test/", GRAYSIGN_API_TOKEN: API_TOKEN }, fakeFetch)!;

    await api.listEnvelopes(USER_A);
    await api.createSigningLink(USER_A, "a-open");

    expect(seen[0].url).toBe(`https://api.example.test/api/v1/portal/envelopes?profileId=${USER_A}`);
    expect(seen[1].url).toBe("https://api.example.test/api/v1/portal/envelopes/a-open/signing-link");
    expect(seen[1].init.method).toBe("POST");
    expect(JSON.parse(String(seen[1].init.body))).toEqual({ profileId: USER_A });
    for (const call of seen) {
      expect(call.url).not.toContain(API_TOKEN);
      expect((call.init.headers as Record<string, string>).Authorization).toBe(`Bearer ${API_TOKEN}`);
    }
  });

  it("throws without quoting the response body", async () => {
    const fakeFetch = (async () => new Response("secret detail", { status: 500 })) as unknown as typeof fetch;
    const api = getGraySign({ GRAYSIGN_API_URL: "https://api.example.test", GRAYSIGN_API_TOKEN: API_TOKEN }, fakeFetch)!;
    await expect(api.listEnvelopes(USER_A)).rejects.toThrow("GraySign request failed (500)");
  });
});

describe("lists", () => {
  it("splits into waiting and completed, hiding drafts, voided and not-yet-my-turn", () => {
    const { waiting, completed } = splitEnvelopes([
      envelope("open"),
      envelope("viewed", { status: "partially_signed", recipientStatus: "viewed" }),
      envelope("not-my-turn", { recipientStatus: "pending" }),
      envelope("i-signed", { status: "partially_signed", recipientStatus: "signed" }),
      envelope("voided", { status: "voided" }),
      done("done"),
    ]);
    expect(waiting.map((e) => e.id)).toEqual(["open", "viewed"]);
    expect(completed.map((e) => e.id)).toEqual(["done"]);
  });

  it("user A's list never contains user B's envelopes", async () => {
    const { api } = createMockGraySign(data());
    const ids = (await api.listEnvelopes(USER_A)).map((e) => e.id);
    expect(ids).toEqual(["a-open", "a-done"]);
  });
});

describe("signing redirect", () => {
  it("redirects to GraySign with the token in the fragment only, and logs nothing", async () => {
    const logs = (["log", "info", "warn", "error", "debug"] as const).map((m) =>
      vi.spyOn(console, m).mockImplementation(() => {})
    );
    const { api } = createMockGraySign(data());

    const res = await signRedirect(api, USER_A, "a-open");

    expect(res.status).toBe(303);
    const location = new URL(res.headers.get("Location")!);
    expect(location.search).toBe("");
    expect(location.hash).toBe(`#${MOCK_SIGN_TOKEN}`);
    expect(location.href.split("#")[0]).not.toContain(MOCK_SIGN_TOKEN);
    expect(res.headers.get("Referrer-Policy")).toBe("no-referrer");
    expect(res.headers.get("Cache-Control")).toBe("no-store");
    for (const spy of logs) expect(spy).not.toHaveBeenCalled();
  });

  it("refuses a link that carries anything in a query string, or is not https", async () => {
    const logs = vi.spyOn(console, "error").mockImplementation(() => {});
    for (const bad of [
      `https://sign.example.test/s?token=${MOCK_SIGN_TOKEN}`,
      `https://sign.example.test/s?t=${MOCK_SIGN_TOKEN}#x`,
      `http://sign.example.test/s#${MOCK_SIGN_TOKEN}`,
      "https://sign.example.test/s",
      "not a url",
    ]) {
      const { api } = createMockGraySign(data());
      api.createSigningLink = async () => bad;
      const res = await signRedirect(api, USER_A, "a-open");
      expect(res.status).toBe(502);
      expect(res.headers.get("Location")).toBeNull();
      expect(await res.text()).not.toContain(MOCK_SIGN_TOKEN);
    }
    expect(logs).not.toHaveBeenCalled();
  });

  it("404s for another client's envelope without minting a link", async () => {
    const { api, calls } = createMockGraySign(data());
    const res = await signRedirect(api, USER_A, "b-open");
    expect(res.status).toBe(404);
    expect(calls.some((c) => c.method === "createSigningLink")).toBe(false);
  });

  it("404s for an envelope that is not waiting for this user", async () => {
    const { api } = createMockGraySign(data());
    expect((await signRedirect(api, USER_A, "a-done")).status).toBe(404);
  });
});

describe("downloads", () => {
  it("streams the user's own signed PDF and certificate", async () => {
    const { api } = createMockGraySign(data());
    const pdf = await downloadForUser(api, USER_A, "a-done", "pdf", "doc-a-done");
    expect(pdf.status).toBe(200);
    expect(pdf.headers.get("Content-Type")).toBe("application/pdf");
    expect(pdf.headers.get("Content-Disposition")).toBe('attachment; filename="agreement - signed.pdf"');
    expect(await pdf.text()).toBe("signed:a-done:doc-a-done");

    const cert = await downloadForUser(api, USER_A, "a-done", "certificate");
    expect(await cert.text()).toBe("certificate:a-done");
  });

  it("404s for another client's envelope, an unknown id, an open envelope and a foreign document id", async () => {
    const { api, calls } = createMockGraySign(data());
    expect((await downloadForUser(api, USER_A, "b-done", "pdf")).status).toBe(404);
    expect((await downloadForUser(api, USER_A, "b-done", "certificate")).status).toBe(404);
    expect((await downloadForUser(api, USER_A, "nope", "pdf")).status).toBe(404);
    expect((await downloadForUser(api, USER_A, "a-open", "pdf")).status).toBe(404);
    expect((await downloadForUser(api, USER_A, "a-done", "pdf", "doc-b-done")).status).toBe(404);
    expect(calls.every((c) => c.method === "listEnvelopes" && c.profileId === USER_A)).toBe(true);
  });
});

describe("routes take the user from the session, not the request", () => {
  let calls: { url: URL; body: unknown }[];

  beforeEach(() => {
    vi.stubEnv("GRAYSIGN_API_URL", "https://api.example.test");
    vi.stubEnv("GRAYSIGN_API_TOKEN", API_TOKEN);
    calls = [];
    const { api } = createMockGraySign(data());
    // A fake GraySign server over fetch, backed by the mock.
    vi.stubGlobal("fetch", async (input: URL | string, init: RequestInit = {}) => {
      const url = new URL(String(input));
      const body = init.body ? JSON.parse(String(init.body)) : undefined;
      calls.push({ url, body });
      const profileId = url.searchParams.get("profileId") ?? body?.profileId;
      const [, envelopeId, , documentId] = url.pathname.replace("/api/v1/portal/envelopes", "").split("/");
      try {
        if (!envelopeId) return Response.json({ envelopes: await api.listEnvelopes(profileId) });
        if (url.pathname.endsWith("/signing-link")) return Response.json({ url: await api.createSigningLink(profileId, envelopeId) });
        if (url.pathname.endsWith("/certificate")) return await api.downloadCertificate(profileId, envelopeId);
        return await api.downloadSignedPdf(profileId, envelopeId, documentId);
      } catch {
        return new Response("{}", { status: 404 });
      }
    });
  });

  const profileIdsSent = () => calls.map((c) => c.url.searchParams.get("profileId") ?? (c.body as { profileId?: string })?.profileId);

  it("ignores a profileId, userId or email supplied in the URL or body", async () => {
    currentUser = { id: USER_A };
    const res = await pdfRoute(
      new Request(`https://portal.example.test/portal/contracts/b-done/signed-pdf?profileId=${USER_B}&userId=${USER_B}&email=b@example.test`),
      ctx("b-done")
    );
    expect(res.status).toBe(404);

    const sign = await signRoute(
      new Request("https://portal.example.test/portal/contracts/b-open/sign", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ profileId: USER_B }),
      }),
      ctx("b-open")
    );
    expect(sign.status).toBe(404);

    expect(profileIdsSent().length).toBeGreaterThan(0);
    expect(profileIdsSent().every((id) => id === USER_A)).toBe(true);
  });

  it("serves user A their own files and signing link end to end", async () => {
    currentUser = { id: USER_A };
    const pdf = await pdfRoute(new Request("https://portal.example.test/x?doc=doc-a-done"), ctx("a-done"));
    expect(await pdf.text()).toBe("signed:a-done:doc-a-done");
    expect((await certificateRoute(new Request("https://portal.example.test/x"), ctx("a-done"))).status).toBe(200);

    const sign = await signRoute(new Request("https://portal.example.test/x", { method: "POST" }), ctx("a-open"));
    expect(sign.status).toBe(303);
    expect(new URL(sign.headers.get("Location")!).search).toBe("");
    expect(await countWaitingForSignature()).toBe(1);
  });

  it("user B gets 404 for every one of user A's envelopes", async () => {
    currentUser = { id: USER_B };
    expect((await pdfRoute(new Request("https://portal.example.test/x"), ctx("a-done"))).status).toBe(404);
    expect((await certificateRoute(new Request("https://portal.example.test/x"), ctx("a-done"))).status).toBe(404);
    expect((await signRoute(new Request("https://portal.example.test/x", { method: "POST" }), ctx("a-open"))).status).toBe(404);
    expect(profileIdsSent().every((id) => id === USER_B)).toBe(true);
  });

  it("404s when nobody is signed in, without calling GraySign", async () => {
    currentUser = null;
    expect((await pdfRoute(new Request("https://portal.example.test/x"), ctx("a-done"))).status).toBe(404);
    expect(calls).toHaveLength(0);
    expect(await countWaitingForSignature()).toBe(0);
  });
});
