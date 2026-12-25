import { getCloudflareContext } from "@opennextjs/cloudflare";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { getWebsiteDbConfig, isWebsiteDbConfigured, websiteDbFetch } from "./website-db";

vi.mock("@opennextjs/cloudflare", () => ({ getCloudflareContext: vi.fn() }));

const JWT = "header.payload.signature";
const vpcFetch = vi.fn<(url: string, init?: RequestInit) => Promise<Response>>();
const globalFetch = vi.fn<typeof fetch>();

function bind(env: Record<string, unknown>) {
  vi.mocked(getCloudflareContext).mockResolvedValue({ env } as never);
}

beforeEach(() => {
  vpcFetch.mockReset().mockImplementation(async () => new Response("[]"));
  globalFetch.mockReset().mockImplementation(async () => new Response("[]"));
  vi.stubGlobal("fetch", globalFetch);
  vi.stubEnv("WEBSITE_DB_URL", "");
  vi.stubEnv("WEBSITE_DB_JWT", "");
  bind({});
});

afterEach(() => {
  vi.unstubAllGlobals();
  vi.unstubAllEnvs();
});

describe("getWebsiteDbConfig", () => {
  it("uses the VPC binding when it and the JWT are bound, even if a URL is set", async () => {
    vi.stubEnv("WEBSITE_DB_URL", "http://localhost:3000");
    vi.stubEnv("WEBSITE_DB_JWT", "local-jwt");
    bind({ WEBSITE_DB_VPC: { fetch: vpcFetch }, WEBSITE_DB_JWT: JWT });
    expect(await getWebsiteDbConfig()).toMatchObject({ kind: "vpc", baseUrl: "http://grayyachts-web-pgrst", jwt: JWT });
    expect(await isWebsiteDbConfigured()).toBe(true);
  });

  it.each([
    ["nothing is bound", {}],
    ["the JWT is missing", { WEBSITE_DB_VPC: { fetch: vpcFetch } }],
    ["the JWT is blank", { WEBSITE_DB_VPC: { fetch: vpcFetch }, WEBSITE_DB_JWT: "  " }],
    ["the binding is missing", { WEBSITE_DB_JWT: JWT }],
    ["the binding has no fetch", { WEBSITE_DB_VPC: {}, WEBSITE_DB_JWT: JWT }],
  ])("is not configured when %s", async (_name, env: Record<string, unknown>) => {
    bind(env);
    expect(await getWebsiteDbConfig()).toBeNull();
    expect(await isWebsiteDbConfigured()).toBe(false);
  });

  it("falls back to WEBSITE_DB_URL + WEBSITE_DB_JWT outside the Cloudflare context", async () => {
    vi.mocked(getCloudflareContext).mockRejectedValue(new Error("no context"));
    vi.stubEnv("WEBSITE_DB_URL", "http://localhost:3000/");
    vi.stubEnv("WEBSITE_DB_JWT", JWT);
    expect(await getWebsiteDbConfig()).toEqual({ kind: "url", baseUrl: "http://localhost:3000", jwt: JWT });
  });

  it("never starts wrangler's platform proxy to look for the binding", async () => {
    vi.mocked(getCloudflareContext).mockClear();
    await getWebsiteDbConfig();
    // `{ async: true }` is what starts it.
    expect(vi.mocked(getCloudflareContext).mock.calls).toEqual([[]]);
  });

  it("needs both process variables", async () => {
    vi.stubEnv("WEBSITE_DB_URL", "http://localhost:3000");
    expect(await isWebsiteDbConfigured()).toBe(false);
    vi.stubEnv("WEBSITE_DB_URL", "");
    vi.stubEnv("WEBSITE_DB_JWT", JWT);
    expect(await isWebsiteDbConfigured()).toBe(false);
  });
});

describe("websiteDbFetch", () => {
  it("calls the binding with the private host, the JWT and the caller's own options", async () => {
    // A real binding needs its own `this`, so check the method is not detached.
    const vpc = {
      seen: null as unknown,
      fetch(url: string, init?: RequestInit) {
        this.seen = this;
        return vpcFetch(url, init);
      },
    };
    bind({ WEBSITE_DB_VPC: vpc, WEBSITE_DB_JWT: JWT });
    const signal = new AbortController().signal;

    await websiteDbFetch("/booked_calls?select=id", {
      method: "POST",
      signal,
      body: "{}",
      headers: { Prefer: "return=representation" },
    });

    const [url, init] = vpcFetch.mock.calls[0];
    expect(url).toBe("http://grayyachts-web-pgrst/booked_calls?select=id");
    expect(init).toMatchObject({ method: "POST", body: "{}" });
    expect(init?.signal).toBe(signal);
    const headers = new Headers(init?.headers);
    expect(headers.get("Authorization")).toBe(`Bearer ${JWT}`);
    expect(headers.get("Prefer")).toBe("return=representation");
    expect(vpc.seen).toBe(vpc);
    expect(globalFetch).not.toHaveBeenCalled();
  });

  it("uses global fetch with the URL override", async () => {
    vi.stubEnv("WEBSITE_DB_URL", "http://localhost:3000");
    vi.stubEnv("WEBSITE_DB_JWT", JWT);
    await websiteDbFetch("/gy_inventory?select=id");
    const [url, init] = globalFetch.mock.calls[0];
    expect(url).toBe("http://localhost:3000/gy_inventory?select=id");
    expect(new Headers(init?.headers).get("Authorization")).toBe(`Bearer ${JWT}`);
  });

  it("rejects without a request when nothing is configured", async () => {
    await expect(websiteDbFetch("/gy_inventory")).rejects.toThrow("not configured");
    expect(globalFetch).not.toHaveBeenCalled();
  });

  it("hides an underlying error that quotes the JWT, and passes others through", async () => {
    bind({ WEBSITE_DB_VPC: { fetch: vpcFetch }, WEBSITE_DB_JWT: JWT });
    vpcFetch.mockRejectedValueOnce(new Error(`bad header Bearer ${JWT}`));
    const err = await websiteDbFetch("/gy_inventory").catch((e: unknown) => e);
    expect(err).toBeInstanceOf(Error);
    expect(String(err)).not.toContain(JWT);

    const timeout = new DOMException("timed out", "TimeoutError");
    vpcFetch.mockRejectedValueOnce(timeout);
    await expect(websiteDbFetch("/gy_inventory")).rejects.toBe(timeout);
  });

  it("does not put a malformed JWT in the error it throws", async () => {
    bind({ WEBSITE_DB_VPC: { fetch: vpcFetch }, WEBSITE_DB_JWT: "secret-part\nsecond-line" });
    const err = await websiteDbFetch("/gy_inventory").catch((e: unknown) => e);
    expect(err).toBeInstanceOf(Error);
    expect(String(err)).not.toContain("secret-part");
    expect(vpcFetch).not.toHaveBeenCalled();
  });
});
