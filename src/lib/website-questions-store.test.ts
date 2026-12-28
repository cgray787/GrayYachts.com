import { afterEach, describe, expect, it, vi } from "vitest";

const cf = vi.hoisted(() => ({ env: {} as Record<string, unknown> }));
vi.mock("@opennextjs/cloudflare", () => ({ getCloudflareContext: async () => ({ env: cf.env }) }));

afterEach(() => {
  cf.env = {};
  vi.unstubAllGlobals();
  vi.unstubAllEnvs();
  vi.resetModules();
  vi.restoreAllMocks();
});

const consent = {
  faq_consent: true,
  faq_consent_version: "faq-question-2026-12-09",
  faq_consent_at: "2026-12-09T00:00:00.000Z",
  faq_consent_source: "grayyachts.com/sell" as const,
};

describe("insertWebsiteQuestion", () => {
  it("skips the request entirely for an empty or whitespace-only question", async () => {
    vi.stubEnv("NEXT_PUBLIC_SUPABASE_URL", "https://example.supabase.co");
    vi.stubEnv("SUPABASE_SERVICE_ROLE_KEY", "test-only");
    const fetchSpy = vi.fn();
    vi.stubGlobal("fetch", fetchSpy);
    const { insertWebsiteQuestion } = await import("./website-questions-store");

    expect(await insertWebsiteQuestion({ source: "sell_quiz", valuationLeadId: null, question: "   ", consent })).toBe(false);
    expect(fetchSpy).not.toHaveBeenCalled();
  });

  it("returns false without a request when Supabase env vars are missing", async () => {
    const fetchSpy = vi.fn();
    vi.stubGlobal("fetch", fetchSpy);
    const errorSpy = vi.spyOn(console, "error").mockImplementation(() => {});
    const { insertWebsiteQuestion } = await import("./website-questions-store");

    const result = await insertWebsiteQuestion({ source: "sell_quiz", valuationLeadId: null, question: "How long does it take?", consent });

    expect(result).toBe(false);
    expect(fetchSpy).not.toHaveBeenCalled();
    for (const call of errorSpy.mock.calls) expect(call.join(" ")).not.toContain("How long does it take?");
  });

  it("sends only the allowed columns — no name, email or phone", async () => {
    vi.stubEnv("NEXT_PUBLIC_SUPABASE_URL", "https://example.supabase.co");
    vi.stubEnv("SUPABASE_SERVICE_ROLE_KEY", "test-only");
    let sentBody: Record<string, unknown> = {};
    vi.stubGlobal(
      "fetch",
      vi.fn(async (_url: string, opts: RequestInit) => {
        sentBody = JSON.parse(opts.body as string);
        return new Response(null, { status: 201 });
      }),
    );
    const { insertWebsiteQuestion } = await import("./website-questions-store");

    const ok = await insertWebsiteQuestion({
      source: "contact_form",
      valuationLeadId: "lead-1",
      question: "Do you list on YachtWorld?",
      consent,
    });

    expect(ok).toBe(true);
    expect(Object.keys(sentBody).sort()).toEqual(
      ["faq_consent", "faq_consent_at", "faq_consent_source", "faq_consent_version", "question", "source", "valuation_lead_id"].sort(),
    );
    expect(sentBody).toEqual({
      source: "contact_form",
      valuation_lead_id: "lead-1",
      question: "Do you list on YachtWorld?",
      faq_consent: true,
      faq_consent_version: consent.faq_consent_version,
      faq_consent_at: consent.faq_consent_at,
      faq_consent_source: consent.faq_consent_source,
    });
  });

  it("truncates a question longer than 1000 characters", async () => {
    vi.stubEnv("NEXT_PUBLIC_SUPABASE_URL", "https://example.supabase.co");
    vi.stubEnv("SUPABASE_SERVICE_ROLE_KEY", "test-only");
    let sentBody: Record<string, unknown> = {};
    vi.stubGlobal(
      "fetch",
      vi.fn(async (_url: string, opts: RequestInit) => {
        sentBody = JSON.parse(opts.body as string);
        return new Response(null, { status: 201 });
      }),
    );
    const { insertWebsiteQuestion } = await import("./website-questions-store");

    await insertWebsiteQuestion({ source: "sell_quiz", valuationLeadId: null, question: "x".repeat(1500), consent });

    expect(sentBody.question).toHaveLength(1000);
  });

  it("returns false without throwing when the table does not exist yet (404)", async () => {
    vi.stubEnv("NEXT_PUBLIC_SUPABASE_URL", "https://example.supabase.co");
    vi.stubEnv("SUPABASE_SERVICE_ROLE_KEY", "test-only");
    vi.stubGlobal(
      "fetch",
      vi.fn(async () =>
        new Response(
          JSON.stringify({ code: "PGRST205", message: "Could not find the table 'public.website_questions'" }),
          { status: 404 },
        ),
      ),
    );
    const errorSpy = vi.spyOn(console, "error").mockImplementation(() => {});
    const { insertWebsiteQuestion } = await import("./website-questions-store");

    const result = await insertWebsiteQuestion({ source: "sell_quiz", valuationLeadId: null, question: "a secret question", consent });

    expect(result).toBe(false);
    for (const call of errorSpy.mock.calls) expect(call.join(" ")).not.toContain("a secret question");
  });

  it("returns false without throwing on a 5xx", async () => {
    vi.stubEnv("NEXT_PUBLIC_SUPABASE_URL", "https://example.supabase.co");
    vi.stubEnv("SUPABASE_SERVICE_ROLE_KEY", "test-only");
    vi.stubGlobal("fetch", vi.fn(async () => new Response("server error", { status: 500 })));
    vi.spyOn(console, "error").mockImplementation(() => {});
    const { insertWebsiteQuestion } = await import("./website-questions-store");

    expect(await insertWebsiteQuestion({ source: "sell_quiz", valuationLeadId: null, question: "q", consent })).toBe(false);
  });

  it("returns false without throwing on a timeout or network error", async () => {
    vi.stubEnv("NEXT_PUBLIC_SUPABASE_URL", "https://example.supabase.co");
    vi.stubEnv("SUPABASE_SERVICE_ROLE_KEY", "test-only");
    vi.stubGlobal("fetch", vi.fn(async () => { throw new DOMException("The operation timed out.", "TimeoutError"); }));
    vi.spyOn(console, "error").mockImplementation(() => {});
    const { insertWebsiteQuestion } = await import("./website-questions-store");

    await expect(
      insertWebsiteQuestion({ source: "sell_quiz", valuationLeadId: null, question: "q", consent }),
    ).resolves.toBe(false);
  });

  it("uses Supabase with the service key when the Website DB is not configured", async () => {
    vi.stubEnv("NEXT_PUBLIC_SUPABASE_URL", "https://example.supabase.co");
    vi.stubEnv("SUPABASE_SERVICE_ROLE_KEY", "test-only");
    const fetchSpy = vi.fn(async (_url: string, _init: RequestInit) => new Response(null, { status: 201 }));
    vi.stubGlobal("fetch", fetchSpy);
    const { insertWebsiteQuestion } = await import("./website-questions-store");

    expect(await insertWebsiteQuestion({ source: "sell_quiz", valuationLeadId: null, question: "q", consent })).toBe(true);
    const [url, init] = fetchSpy.mock.calls[0];
    expect(url).toBe("https://example.supabase.co/rest/v1/website_questions");
    expect(init.headers).toMatchObject({ apikey: "test-only", Authorization: "Bearer test-only", Prefer: "return=minimal" });
  });
});

describe("insertWebsiteQuestion through the Website DB", () => {
  function bind(answer: () => Promise<Response>) {
    const db = vi.fn((_url: string, _init: RequestInit) => answer());
    cf.env = { WEBSITE_DB_VPC: { fetch: db }, WEBSITE_DB_JWT: "website-jwt" };
    vi.stubEnv("NEXT_PUBLIC_SUPABASE_URL", "https://example.supabase.co");
    vi.stubEnv("SUPABASE_SERVICE_ROLE_KEY", "test-only");
    const supabase = vi.fn();
    vi.stubGlobal("fetch", supabase);
    return { db, supabase };
  }

  it("posts the allowed columns and asks for nothing back", async () => {
    const { db, supabase } = bind(async () => new Response(null, { status: 201 }));
    const timeout = vi.spyOn(AbortSignal, "timeout");
    const { insertWebsiteQuestion } = await import("./website-questions-store");

    expect(await insertWebsiteQuestion({ source: "sell_quiz", valuationLeadId: "lead-1", question: "q", consent })).toBe(true);

    const [url, init] = db.mock.calls[0];
    expect(url).toBe("http://grayyachts-web-pgrst/website_questions");
    expect(init.method).toBe("POST");
    expect(timeout).toHaveBeenCalledWith(10000);
    const headers = new Headers(init.headers);
    expect(headers.get("Prefer")).toBe("return=minimal");
    expect(headers.get("Authorization")).toBe("Bearer website-jwt");
    expect(JSON.parse(String(init.body))).toEqual({
      source: "sell_quiz",
      valuation_lead_id: "lead-1",
      question: "q",
      ...consent,
    });
    expect(supabase).not.toHaveBeenCalled();
  });

  it.each([
    ["an error status", async () => new Response("a secret question", { status: 403 })],
    ["a network failure", async () => { throw new Error("connection refused"); }],
  ])("returns false on %s without logging the question or trying Supabase", async (_name, answer: () => Promise<Response>) => {
    const { supabase } = bind(answer);
    const errorSpy = vi.spyOn(console, "error").mockImplementation(() => {});
    const { insertWebsiteQuestion } = await import("./website-questions-store");

    expect(await insertWebsiteQuestion({ source: "sell_quiz", valuationLeadId: null, question: "a secret question", consent })).toBe(false);

    expect(errorSpy).toHaveBeenCalledTimes(1);
    expect(errorSpy.mock.calls.flat().join(" ")).not.toContain("a secret question");
    expect(supabase).not.toHaveBeenCalled();
  });
});
