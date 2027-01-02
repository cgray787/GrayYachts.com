/**
 * Tells the auto-reply worker (GY-010) that a /sell lead is waiting, so it does
 * not have to keep checking the database. A wake-up only: no lead details are
 * sent. Off until VALUATION_SIGNAL_URL and VALUATION_SIGNAL_TOKEN are set, and
 * never throws. If it does not get through, the worker's hourly check finds
 * the lead.
 */
export async function signalNewLead(): Promise<boolean> {
  const url = process.env.VALUATION_SIGNAL_URL;
  const token = process.env.VALUATION_SIGNAL_TOKEN;
  if (!url || !token) return false;
  for (let attempt = 0; attempt < 2; attempt++) {
    try {
      const res = await fetch(url, {
        method: "POST",
        signal: AbortSignal.timeout(4000),
        headers: { Authorization: `Bearer ${token}`, "Content-Type": "application/json" },
        body: "{}",
      });
      if (res.ok) return true;
      console.error("[valuation] new lead signal refused", res.status);
      if (res.status < 500) return false;
    } catch (err) {
      console.error("[valuation] new lead signal unavailable", err instanceof Error ? err.name : "unknown error");
    }
  }
  return false;
}
