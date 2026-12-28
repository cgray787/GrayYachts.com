import { afterEach, expect, it, vi } from "vitest";
import { signalNewLead } from "./valuation-signal";

afterEach(() => { vi.unstubAllGlobals(); vi.unstubAllEnvs(); vi.restoreAllMocks(); });

it("does nothing until it is set up", async () => {
  const fetch = vi.fn();
  vi.stubGlobal("fetch", fetch);
  expect(await signalNewLead()).toBe(false);
  expect(fetch).not.toHaveBeenCalled();
});

it("sends no lead details, tries twice, and never throws", async () => {
  vi.spyOn(console, "error").mockImplementation(() => {});
  vi.stubEnv("VALUATION_SIGNAL_URL", "https://signal.example.com/v1/leads/new");
  vi.stubEnv("VALUATION_SIGNAL_TOKEN", "secret");
  const fetch = vi.fn().mockRejectedValueOnce(new Error("down")).mockResolvedValueOnce(new Response("{}", { status: 202 }));
  vi.stubGlobal("fetch", fetch);
  expect(await signalNewLead()).toBe(true);
  expect(fetch.mock.calls[1][1].body).toBe("{}");
  fetch.mockReset().mockRejectedValue(new Error("down"));
  expect(await signalNewLead()).toBe(false);
  expect(fetch).toHaveBeenCalledTimes(2);
});
