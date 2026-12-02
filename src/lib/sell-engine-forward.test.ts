import { afterEach, expect, it, vi } from "vitest";

afterEach(() => {
  vi.unstubAllGlobals();
  vi.unstubAllEnvs();
  vi.resetModules();
});

it("skips the forward without calling fetch when unconfigured", async () => {
  vi.stubEnv("SELL_ENGINE_URL", "");
  vi.stubEnv("SELL_ENGINE_ADMIN_TOKEN", "");
  const fetchSpy = vi.fn();
  vi.stubGlobal("fetch", fetchSpy);
  const { forwardToSellEngine } = await import("./sell-engine-forward");

  await forwardToSellEngine({ lead_id: "lead-1", email: "owner@example.com", phone: "2065550100" });

  expect(fetchSpy).not.toHaveBeenCalled();
});

it("skips the forward when only the token is missing", async () => {
  vi.stubEnv("SELL_ENGINE_URL", "https://sell-engine.example.com");
  vi.stubEnv("SELL_ENGINE_ADMIN_TOKEN", "");
  const fetchSpy = vi.fn();
  vi.stubGlobal("fetch", fetchSpy);
  const { forwardToSellEngine } = await import("./sell-engine-forward");

  await forwardToSellEngine({ lead_id: "lead-1", email: "owner@example.com", phone: "2065550100" });

  expect(fetchSpy).not.toHaveBeenCalled();
});

it("posts the lead to the sell-engine endpoint with a bearer token and a 3s timeout", async () => {
  vi.stubEnv("SELL_ENGINE_URL", "https://sell-engine.example.com");
  vi.stubEnv("SELL_ENGINE_ADMIN_TOKEN", "test-token");
  const fetchSpy = vi.fn().mockResolvedValue(new Response(JSON.stringify({ ok: true }), { status: 200 }));
  vi.stubGlobal("fetch", fetchSpy);
  const timeoutSpy = vi.spyOn(AbortSignal, "timeout");
  const { forwardToSellEngine } = await import("./sell-engine-forward");

  await forwardToSellEngine({
    lead_id: "lead-1",
    email: "owner@example.com",
    phone: "2065550100",
    name: "Owner",
    vessel: "2020 Axopar 37",
  });

  expect(fetchSpy).toHaveBeenCalledTimes(1);
  const [calledUrl, init] = fetchSpy.mock.calls[0] as [string, RequestInit];
  expect(calledUrl).toBe("https://sell-engine.example.com/v1/leads/website-valuation");
  expect(init.method).toBe("POST");
  expect((init.headers as Record<string, string>).Authorization).toBe("Bearer test-token");
  expect(timeoutSpy).toHaveBeenCalledWith(3000);
  expect(init.signal).toBeInstanceOf(AbortSignal);
  const sentBody = JSON.parse(init.body as string);
  expect(sentBody).toMatchObject({
    lead_id: "lead-1",
    email: "owner@example.com",
    phone: "2065550100",
    name: "Owner",
    vessel: "2020 Axopar 37",
    source: "grayyachts_sell",
  });
  timeoutSpy.mockRestore();
});

it("swallows a non-OK response", async () => {
  vi.stubEnv("SELL_ENGINE_URL", "https://sell-engine.example.com");
  vi.stubEnv("SELL_ENGINE_ADMIN_TOKEN", "test-token");
  vi.stubGlobal("fetch", vi.fn().mockResolvedValue(new Response("boom", { status: 500 })));
  const { forwardToSellEngine } = await import("./sell-engine-forward");

  await expect(
    forwardToSellEngine({ lead_id: "lead-1", email: "owner@example.com", phone: "2065550100" }),
  ).resolves.toBeUndefined();
});

it("swallows a network failure", async () => {
  vi.stubEnv("SELL_ENGINE_URL", "https://sell-engine.example.com");
  vi.stubEnv("SELL_ENGINE_ADMIN_TOKEN", "test-token");
  vi.stubGlobal("fetch", vi.fn().mockRejectedValue(new Error("network down")));
  const { forwardToSellEngine } = await import("./sell-engine-forward");

  await expect(
    forwardToSellEngine({ lead_id: "lead-1", email: "owner@example.com", phone: "2065550100" }),
  ).resolves.toBeUndefined();
});

it("swallows an abort/timeout error", async () => {
  vi.stubEnv("SELL_ENGINE_URL", "https://sell-engine.example.com");
  vi.stubEnv("SELL_ENGINE_ADMIN_TOKEN", "test-token");
  const abortError = new DOMException("The operation was aborted", "AbortError");
  vi.stubGlobal("fetch", vi.fn().mockRejectedValue(abortError));
  const { forwardToSellEngine } = await import("./sell-engine-forward");

  await expect(
    forwardToSellEngine({ lead_id: "lead-1", email: "owner@example.com", phone: "2065550100" }),
  ).resolves.toBeUndefined();
});
