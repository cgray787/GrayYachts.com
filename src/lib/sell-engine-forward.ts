/**
 * Best-effort forward of a saved /sell valuation lead to gy-sell-engine, so
 * Command Center can show a first-touch draft. Inert until SELL_ENGINE_URL
 * and SELL_ENGINE_ADMIN_TOKEN are bound — never blocks or fails the seller
 * response, which has already succeeded by the time this runs.
 */

export type SellEngineForwardInput = {
  lead_id: string;
  email: string;
  phone: string;
  name?: string;
  vessel?: string;
};

export async function forwardToSellEngine(input: SellEngineForwardInput): Promise<void> {
  const url = process.env.SELL_ENGINE_URL;
  const token = process.env.SELL_ENGINE_ADMIN_TOKEN;
  if (!url || !token) {
    console.error("[valuation] sell-engine forward skipped — not configured");
    return;
  }

  try {
    const res = await fetch(`${url.replace(/\/+$/, "")}/v1/leads/website-valuation`, {
      method: "POST",
      signal: AbortSignal.timeout(3000),
      headers: {
        Authorization: `Bearer ${token}`,
        "Content-Type": "application/json",
      },
      body: JSON.stringify({ ...input, source: "grayyachts_sell" }),
    });
    if (!res.ok) {
      console.error("[valuation] sell-engine forward failed", res.status);
    }
  } catch (err) {
    console.error("[valuation] sell-engine forward unavailable", err instanceof Error ? err.name : err);
  }
}
