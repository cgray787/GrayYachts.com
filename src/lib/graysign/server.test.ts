import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

// Synthetic data only. The signed-in user is whatever `currentUser` holds.
let currentUser: { id: string; email?: string; email_confirmed_at?: string } | null = null;
vi.mock("@/lib/supabase/server", () => ({
  createClient: async () => ({
    auth: { getUser: async () => ({ data: { user: currentUser } }) },
  }),
}));

import {
  DEFAULT_TIMEOUTS,
  GraySignFileTooLargeError,
  MAX_DOWNLOAD_BYTES,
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

const USER_A = { id: "11111111-1111-4111-8111-111111111111", email: "client.a@example.test" };
const USER_B = { id: "22222222-2222-4222-8222-222222222222", email: "client.b@example.test" };
const signedIn = (user: { id: string; email: string }) => ({ ...user, email_confirmed_at: "2026-11-01T00:00:00Z" });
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

const data = () => [
  { ...USER_A, envelopes: [envelope("a-open"), done("a-done")] },
  { ...USER_B, envelopes: [envelope("b-open"), done("b-done")] },
];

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
    currentUser = signedIn(USER_A);

    expect(await countWaitingForSignature()).toBe(0);
    expect((await signRoute(new Request("https://portal.example.test/x", { method: "POST" }), ctx("a-open"))).status).toBe(404);
    expect((await pdfRoute(new Request("https://portal.example.test/x"), ctx("a-done"))).status).toBe(404);
    expect((await certificateRoute(new Request("https://portal.example.test/x"), ctx("a-done"))).status).toBe(404);
    expect(fetchSpy).not.toHaveBeenCalled();
  });
});

describe("HTTP client", () => {
  it("sends the bearer token, the client's id and the client's email in headers, never the token in a URL", async () => {
    const seen: { url: string; init: RequestInit }[] = [];
    const fakeFetch = (async (url: URL | string, init: RequestInit) => {
      seen.push({ url: String(url), init });
      return Response.json({ envelopes: [envelope("a-open")], url: `https://sign.example.test/s#${MOCK_SIGN_TOKEN}` });
    }) as unknown as typeof fetch;
    const api = getGraySign({ GRAYSIGN_API_URL: "https://api.example.test/", GRAYSIGN_API_TOKEN: API_TOKEN }, fakeFetch)!;

    await api.listEnvelopes(USER_A);
    await api.createSigningLink(USER_A, "a-open");
    await api.downloadSignedPdf(USER_A, "a-done", "doc-a-done");
    await api.downloadCertificate(USER_A, "a-done");

    expect(seen.map((call) => call.url)).toEqual([
      `https://api.example.test/api/v1/portal/envelopes?profileId=${USER_A.id}`,
      "https://api.example.test/api/v1/portal/envelopes/a-open/signing-link",
      `https://api.example.test/api/v1/portal/envelopes/a-done/documents/doc-a-done/executed?profileId=${USER_A.id}`,
      `https://api.example.test/api/v1/portal/envelopes/a-done/certificate?profileId=${USER_A.id}`,
    ]);
    expect(seen[1].init.method).toBe("POST");
    expect(JSON.parse(String(seen[1].init.body))).toEqual({ profileId: USER_A.id });
    for (const call of seen) {
      expect(call.url).not.toContain(API_TOKEN);
      const headers = call.init.headers as Record<string, string>;
      expect(headers.Authorization).toBe(`Bearer ${API_TOKEN}`);
      expect(headers["X-GraySign-Acting-User-Id"]).toBe(USER_A.id);
      expect(headers["X-GraySign-Acting-User-Email"]).toBe(USER_A.email);
    }
  });

  it("throws without quoting the response body", async () => {
    const fakeFetch = (async () => new Response("secret detail", { status: 500 })) as unknown as typeof fetch;
    const api = getGraySign({ GRAYSIGN_API_URL: "https://api.example.test", GRAYSIGN_API_TOKEN: API_TOKEN }, fakeFetch)!;
    await expect(api.listEnvelopes(USER_A)).rejects.toThrow("GraySign request failed (500)");
  });
});

describe("timeouts", () => {
  const ENV = { GRAYSIGN_API_URL: "https://api.example.test", GRAYSIGN_API_TOKEN: API_TOKEN };
  const PDF_SIZE = 6 * 64 * 1024;

  /** A body that sends `chunks` chunks of 64 KiB, one every `everyMs`, then closes (or never closes). */
  function slowBody(chunks: number, everyMs: number, close = true) {
    let sent = 0;
    return new ReadableStream<Uint8Array>({
      async pull(controller) {
        if (sent === chunks) {
          if (close) controller.close();
          else await new Promise(() => {}); // Stalls forever.
          return;
        }
        await new Promise((r) => setTimeout(r, everyMs));
        controller.enqueue(new Uint8Array(64 * 1024).fill(sent + 1));
        sent += 1;
      },
    });
  }

  /** Fake GraySign: JSON list of one completed envelope; downloads use `pdfBody`. */
  function fakeServer(pdfBody: () => ReadableStream<Uint8Array>) {
    return (async (input: URL | string) => {
      const url = new URL(String(input));
      if (url.pathname.endsWith("/envelopes")) return Response.json({ envelopes: [done("a-done")] });
      return new Response(pdfBody(), { headers: { "Content-Type": "application/pdf" } });
    }) as unknown as typeof fetch;
  }

  beforeEach(() => vi.useFakeTimers());
  afterEach(() => vi.useRealTimers());

  it("a download whose body takes 30 s (past the 10 s JSON deadline) arrives whole, with its real length", async () => {
    const api = getGraySign(ENV, fakeServer(() => slowBody(6, 5_000)))!;
    const pending = downloadForUser(api, USER_A, "a-done", "pdf");
    await vi.advanceTimersByTimeAsync(31_000);
    const res = await pending;

    expect(res.status).toBe(200);
    expect(res.headers.get("Content-Length")).toBe(String(PDF_SIZE));
    const bytes = new Uint8Array(await res.arrayBuffer());
    expect(bytes.byteLength).toBe(PDF_SIZE);
    for (let i = 0; i < 6; i++) expect(bytes[i * 64 * 1024]).toBe(i + 1);
    expect(vi.getTimerCount()).toBe(0); // The deadline timer was cleared.
  });

  it("a certificate download is read in full by the API client itself", async () => {
    const api = getGraySign(ENV, fakeServer(() => slowBody(6, 3_000)))!;
    const pending = api.downloadCertificate(USER_A, "a-done");
    await vi.advanceTimersByTimeAsync(19_000);
    const file = await pending;
    expect(file.bytes.byteLength).toBe(PDF_SIZE);
  });

  it("a JSON body that stalls after the headers times out at 10 s", async () => {
    const stalled = (async () =>
      new Response(slowBody(0, 0, false), { headers: { "Content-Type": "application/json" } })) as unknown as typeof fetch;
    const api = getGraySign(ENV, stalled)!;
    const pending = api.listEnvelopes(USER_A);
    const outcome = expect(pending).rejects.toThrow("GraySign request failed (504)");
    await vi.advanceTimersByTimeAsync(9_999);
    let settled = false;
    pending.catch(() => {}).finally(() => (settled = true));
    await vi.advanceTimersByTimeAsync(0);
    expect(settled).toBe(false);
    await vi.advanceTimersByTimeAsync(2);
    await outcome;
    expect(vi.getTimerCount()).toBe(0);
  });

  it("aborts the upstream request when the deadline passes", async () => {
    let signal: AbortSignal | undefined;
    const hanging = (async (_: URL | string, init: RequestInit) => {
      signal = init.signal ?? undefined;
      return new Promise<Response>(() => {});
    }) as unknown as typeof fetch;
    const api = getGraySign(ENV, hanging)!;
    const outcome = expect(api.listEnvelopes(USER_A)).rejects.toThrow("(504)");
    await vi.advanceTimersByTimeAsync(10_001);
    await outcome;
    expect(signal?.aborted).toBe(true);
  });

  it("a PDF body that stalls past the 60 s download deadline gives 504, never a partial 200", async () => {
    const api = getGraySign(ENV, fakeServer(() => slowBody(2, 1_000, false)))!;
    const pending = downloadForUser(api, USER_A, "a-done", "pdf");
    await vi.advanceTimersByTimeAsync(59_000);
    let settled = false;
    pending.finally(() => (settled = true));
    await vi.advanceTimersByTimeAsync(0);
    expect(settled).toBe(false); // Still inside the deadline: nothing has been answered yet.
    await vi.advanceTimersByTimeAsync(2_000);
    const res = await pending;
    expect(res.status).toBe(504);
    expect(res.headers.get("Content-Type")).not.toBe("application/pdf");
    expect(res.headers.get("Content-Disposition")).toBeNull();
  });
});

describe("download size limit", () => {
  const ENV = { GRAYSIGN_API_URL: "https://api.example.test", GRAYSIGN_API_TOKEN: API_TOKEN };
  const MiB = 1024 * 1024;

  it("is 30 MiB by default", () => {
    expect(MAX_DOWNLOAD_BYTES).toBe(30 * MiB);
  });

  /** An endless body of 1 MiB chunks; records how many were pulled and whether it was cancelled. */
  function endlessBody() {
    const stats = { pulls: 0, cancelled: false };
    const stream = new ReadableStream<Uint8Array>(
      {
        pull(controller) {
          stats.pulls += 1;
          controller.enqueue(new Uint8Array(MiB));
        },
        cancel() {
          stats.cancelled = true;
        },
      },
      { highWaterMark: 0 }
    );
    return { stream, stats };
  }

  function serverWith(pdf: () => Response) {
    return (async (input: URL | string) => {
      const url = new URL(String(input));
      if (url.pathname.endsWith("/envelopes")) return Response.json({ envelopes: [done("a-done")] });
      return pdf();
    }) as unknown as typeof fetch;
  }

  it("cuts off an oversized body sent WITHOUT Content-Length at the cap: 502, no PDF headers, reader cancelled", async () => {
    const { stream, stats } = endlessBody();
    const api = getGraySign(ENV, serverWith(() => new Response(stream, { headers: { "Content-Type": "application/pdf" } })))!;

    const res = await downloadForUser(api, USER_A, "a-done", "pdf");

    expect(res.status).toBe(502);
    expect(res.headers.get("Content-Type")).not.toBe("application/pdf");
    expect(res.headers.get("Content-Disposition")).toBeNull();
    expect(res.headers.get("Content-Length")).not.toBe(String(30 * MiB));
    expect(stats.cancelled).toBe(true);
    expect(stats.pulls).toBe(31); // Stopped at the first chunk past 30 MiB.
  });

  it("the client itself rejects the oversized body with a clear error", async () => {
    const { stream, stats } = endlessBody();
    const api = getGraySign(ENV, serverWith(() => new Response(stream)), DEFAULT_TIMEOUTS, 3 * MiB)!;
    await expect(api.downloadCertificate(USER_A, "a-done")).rejects.toThrow(GraySignFileTooLargeError);
    expect(stats).toEqual({ pulls: 4, cancelled: true });
  });

  it("refuses a declared Content-Length over the cap before reading any of the body", async () => {
    const { stream, stats } = endlessBody();
    const api = getGraySign(
      ENV,
      serverWith(() => new Response(stream, { headers: { "Content-Type": "application/pdf", "Content-Length": String(40 * MiB) } }))
    )!;

    const res = await downloadForUser(api, USER_A, "a-done", "certificate");

    expect(res.status).toBe(502);
    expect(res.headers.get("Content-Disposition")).toBeNull();
    expect(stats.pulls).toBe(0);
    expect(stats.cancelled).toBe(true);
  });

  it("a normal multi-chunk file under the cap still arrives intact with its real length", async () => {
    const size = 2 * MiB + 123;
    const source = new Uint8Array(size).map((_, i) => i % 251);
    const api = getGraySign(
      ENV,
      serverWith(() => {
        let at = 0;
        const stream = new ReadableStream<Uint8Array>({
          pull(controller) {
            if (at >= size) return controller.close();
            controller.enqueue(source.slice(at, at + 500_000));
            at += 500_000;
          },
        });
        return new Response(stream, { headers: { "Content-Type": "application/pdf" } });
      })
    )!;

    const res = await downloadForUser(api, USER_A, "a-done", "pdf");

    expect(res.status).toBe(200);
    expect(res.headers.get("Content-Length")).toBe(String(size));
    expect(Buffer.from(await res.arrayBuffer()).equals(Buffer.from(source))).toBe(true);
  });
});

describe("lists", () => {
  it("splits into waiting and completed, hiding drafts, voided and not-yet-my-turn", () => {
    const { waiting, signed, completed } = splitEnvelopes([
      envelope("open"),
      envelope("viewed", { status: "partially_signed", recipientStatus: "viewed" }),
      envelope("not-my-turn", { recipientStatus: "pending" }),
      envelope("i-signed", { status: "partially_signed", recipientStatus: "signed" }),
      envelope("voided", { status: "voided" }),
      done("done"),
    ]);
    expect(waiting.map((e) => e.id)).toEqual(["open", "viewed"]);
    expect(signed.map((e) => e.id)).toEqual(["i-signed"]);
    expect(completed.map((e) => e.id)).toEqual(["done"]);
  });

  it("user A's list never contains user B's envelopes", async () => {
    const { api } = createMockGraySign(data());
    const ids = (await api.listEnvelopes(USER_A)).map((e) => e.id);
    expect(ids).toEqual(["a-open", "a-done"]);
  });

  it("the right profile id with a different email gets nothing", async () => {
    const { api } = createMockGraySign(data());
    const wrongEmail = { id: USER_A.id, email: USER_B.email };
    expect(await api.listEnvelopes(wrongEmail)).toEqual([]);
    expect((await signRedirect(api, wrongEmail, "a-open")).status).toBe(404);
    expect((await downloadForUser(api, wrongEmail, "a-done", "pdf")).status).toBe(404);
    expect((await downloadForUser(api, wrongEmail, "a-done", "certificate")).status).toBe(404);
    expect((await api.listEnvelopes({ id: USER_A.id, email: USER_A.email.toUpperCase() })).length).toBe(2);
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

  it("accepts plain http only for a GraySign on this machine", async () => {
    const { api } = createMockGraySign(data());
    api.createSigningLink = async () => `http://127.0.0.1:4517/s#${MOCK_SIGN_TOKEN}`;
    expect((await signRedirect(api, USER_A, "a-open")).status).toBe(303);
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
    const view = await downloadForUser(api, USER_A, "a-done", "pdf", "doc-a-done", true);
    expect(view.headers.get("Content-Disposition")).toBe('inline; filename="agreement - signed.pdf"');
    expect((await downloadForUser(api, USER_A, "b-done", "pdf", null, true)).status).toBe(404);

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
    expect(calls.every((c) => c.method === "listEnvelopes" && c.profileId === USER_A.id)).toBe(true);
  });
});

describe("routes take the user from the session, not the request", () => {
  let calls: { url: URL; body: unknown; email: string | null; actingId: string | null }[];

  beforeEach(() => {
    vi.stubEnv("GRAYSIGN_API_URL", "https://api.example.test");
    vi.stubEnv("GRAYSIGN_API_TOKEN", API_TOKEN);
    calls = [];
    const { api } = createMockGraySign(data());
    // A fake GraySign server over fetch, backed by the mock.
    vi.stubGlobal("fetch", async (input: URL | string, init: RequestInit = {}) => {
      const url = new URL(String(input));
      const body = init.body ? JSON.parse(String(init.body)) : undefined;
      const headers = new Headers(init.headers);
      const email = headers.get("X-GraySign-Acting-User-Email");
      calls.push({ url, body, email, actingId: headers.get("X-GraySign-Acting-User-Id") });
      const profileId = { id: url.searchParams.get("profileId") ?? body?.profileId, email: email ?? "" };
      const [, envelopeId, , documentId] = url.pathname.replace("/api/v1/portal/envelopes", "").split("/");
      try {
        if (!envelopeId) return Response.json({ envelopes: await api.listEnvelopes(profileId) });
        if (url.pathname.endsWith("/signing-link")) return Response.json({ url: await api.createSigningLink(profileId, envelopeId) });
        const file = url.pathname.endsWith("/certificate")
          ? await api.downloadCertificate(profileId, envelopeId)
          : await api.downloadSignedPdf(profileId, envelopeId, documentId);
        return new Response(file.bytes as Uint8Array<ArrayBuffer>, { headers: { "Content-Type": "application/pdf" } });
      } catch {
        return new Response("{}", { status: 404 });
      }
    });
  });

  const profileIdsSent = () => calls.map((c) => c.url.searchParams.get("profileId") ?? (c.body as { profileId?: string })?.profileId);

  it("ignores a profileId, userId or email supplied in the URL or body", async () => {
    currentUser = signedIn(USER_A);
    const res = await pdfRoute(
      new Request(`https://portal.example.test/portal/contracts/b-done/signed-pdf?profileId=${USER_B.id}&userId=${USER_B.id}&email=${USER_B.email}`, {
        headers: { "X-GraySign-Acting-User-Email": USER_B.email, "X-GraySign-Acting-User-Id": USER_B.id },
      }),
      ctx("b-done")
    );
    expect(res.status).toBe(404);

    const sign = await signRoute(
      new Request("https://portal.example.test/portal/contracts/b-open/sign", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ profileId: USER_B.id, email: USER_B.email }),
      }),
      ctx("b-open")
    );
    expect(sign.status).toBe(404);

    expect(profileIdsSent().length).toBeGreaterThan(0);
    expect(profileIdsSent().every((id) => id === USER_A.id)).toBe(true);
    expect(calls.every((c) => c.email === USER_A.email && c.actingId === USER_A.id)).toBe(true);
  });

  it("uses the auth email, so a signed-in id whose auth email is not the recipient's gets 404 everywhere", async () => {
    currentUser = signedIn({ id: USER_A.id, email: "someone.else@example.test" });
    expect((await pdfRoute(new Request("https://portal.example.test/x"), ctx("a-done"))).status).toBe(404);
    expect((await certificateRoute(new Request("https://portal.example.test/x"), ctx("a-done"))).status).toBe(404);
    expect((await signRoute(new Request("https://portal.example.test/x", { method: "POST" }), ctx("a-open"))).status).toBe(404);
    expect(await countWaitingForSignature()).toBe(0);
    expect(calls.length).toBeGreaterThan(0);
    expect(calls.every((c) => c.email === "someone.else@example.test")).toBe(true);
  });

  it("makes no GraySign call for an account with no confirmed email", async () => {
    currentUser = { id: USER_A.id, email: USER_A.email };
    expect((await pdfRoute(new Request("https://portal.example.test/x"), ctx("a-done"))).status).toBe(404);
    currentUser = { id: USER_A.id, email_confirmed_at: "2026-11-01T00:00:00Z" };
    expect(await countWaitingForSignature()).toBe(0);
    expect(calls).toHaveLength(0);
  });

  it("serves user A their own files and signing link end to end", async () => {
    currentUser = signedIn(USER_A);
    const pdf = await pdfRoute(new Request("https://portal.example.test/x?doc=doc-a-done"), ctx("a-done"));
    expect(await pdf.text()).toBe("signed:a-done:doc-a-done");
    expect((await certificateRoute(new Request("https://portal.example.test/x"), ctx("a-done"))).status).toBe(200);

    const sign = await signRoute(new Request("https://portal.example.test/x", { method: "POST" }), ctx("a-open"));
    expect(sign.status).toBe(303);
    expect(new URL(sign.headers.get("Location")!).search).toBe("");
    expect(await countWaitingForSignature()).toBe(1);
  });

  it("user B gets 404 for every one of user A's envelopes", async () => {
    currentUser = signedIn(USER_B);
    expect((await pdfRoute(new Request("https://portal.example.test/x"), ctx("a-done"))).status).toBe(404);
    expect((await certificateRoute(new Request("https://portal.example.test/x"), ctx("a-done"))).status).toBe(404);
    expect((await signRoute(new Request("https://portal.example.test/x", { method: "POST" }), ctx("a-open"))).status).toBe(404);
    expect(profileIdsSent().every((id) => id === USER_B.id)).toBe(true);
  });

  it("404s when nobody is signed in, without calling GraySign", async () => {
    currentUser = null;
    expect((await pdfRoute(new Request("https://portal.example.test/x"), ctx("a-done"))).status).toBe(404);
    expect(calls).toHaveLength(0);
    expect(await countWaitingForSignature()).toBe(0);
  });
});
