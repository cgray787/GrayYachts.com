import { readFileSync } from "node:fs";
import path from "node:path";
import { afterEach, describe, expect, it, vi } from "vitest";
import { getCloudflareContext } from "@opennextjs/cloudflare";
import { getGraySign } from "./server";
import type { PortalEnvelope } from "./server";

const USER_A = { id: "11111111-1111-4111-8111-111111111111", email: "client.a@example.test" };
const envelope = (id: string): PortalEnvelope => ({ id, title: "Synthetic agreement", status: "sent", recipientStatus: "invited", certificateAvailable: false, documents: [] });

vi.mock("@opennextjs/cloudflare", () => ({ getCloudflareContext: vi.fn() }));
vi.mock("@/lib/supabase/server", () => ({ createClient: vi.fn() }));

const ENV = { GRAYSIGN_API_URL: "https://sign.example.test", GRAYSIGN_API_TOKEN: "service-token-synthetic" };

afterEach(() => {
  vi.unstubAllGlobals();
  vi.mocked(getCloudflareContext).mockReset();
});

describe("GraySign transport: the GRAYSIGN_API service binding", () => {
  it("sends every portal call through the service binding when the Worker has one, never the global fetch", async () => {
    const viaBinding: string[] = [];
    const binding = {
      fetch: vi.fn(async (url: URL | string) => {
        viaBinding.push(String(url));
        return Response.json({ envelopes: [envelope("a-open")], url: "https://sign.example.test/s#tok" });
      }),
    };
    vi.mocked(getCloudflareContext).mockResolvedValue({ env: { GRAYSIGN_API: binding } } as never);
    const globalFetch = vi.fn(async () => new Response("should not be used", { status: 599 }));
    vi.stubGlobal("fetch", globalFetch);

    const api = getGraySign(ENV)!;
    await api.listEnvelopes(USER_A);
    await api.createSigningLink(USER_A, "a-open");
    await api.downloadSignedPdf(USER_A, "a-done", "doc-a-done").catch(() => undefined);
    await api.downloadCertificate(USER_A, "a-done").catch(() => undefined);

    expect(viaBinding).toEqual([
      "https://sign.example.test/api/v1/portal/envelopes?profileId=" + USER_A.id,
      "https://sign.example.test/api/v1/portal/envelopes/a-open/signing-link",
      "https://sign.example.test/api/v1/portal/envelopes/a-done/documents/doc-a-done/executed?profileId=" + USER_A.id,
      "https://sign.example.test/api/v1/portal/envelopes/a-done/certificate?profileId=" + USER_A.id,
    ]);
    expect(globalFetch).not.toHaveBeenCalled();
    const init = (binding.fetch.mock.calls[0] as unknown as [unknown, RequestInit])[1];
    expect((init.headers as Record<string, string>).Authorization).toBe("Bearer service-token-synthetic");
  });

  it("falls back to the global fetch when there is no binding, or outside the Workers runtime", async () => {
    const calls: string[] = [];
    vi.stubGlobal("fetch", vi.fn(async (url: URL | string) => {
      calls.push(String(url));
      return Response.json({ envelopes: [] });
    }));
    vi.mocked(getCloudflareContext).mockResolvedValue({ env: {} } as never);
    await getGraySign(ENV)!.listEnvelopes(USER_A);
    vi.mocked(getCloudflareContext).mockRejectedValue(new Error("no context"));
    await getGraySign(ENV)!.listEnvelopes(USER_A);
    expect(calls).toHaveLength(2);
  });

  it("declares the GRAYSIGN_API service binding to graysign-api in wrangler.jsonc", () => {
    const text = readFileSync(path.join(process.cwd(), "wrangler.jsonc"), "utf8");
    expect(text).toMatch(/"services"\s*:\s*\[\s*\{\s*"binding"\s*:\s*"GRAYSIGN_API"\s*,\s*"service"\s*:\s*"graysign-api"\s*\}\s*\]/);
  });
});
