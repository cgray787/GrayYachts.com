// In-memory stand-in for the Durable Object guard, for tests only.
import type { ClaimState, EmailGuard } from "./auth-email-guard-client";

export function memoryGuard(opts: { unavailable?: boolean; capsUnavailable?: boolean } = {}) {
  const claims = new Map<string, "pending" | "sent">();
  const rcpt = new Map<string, number>();
  const g = {
    hour: 0,
    day: 0,
    calls: [] as string[],
    claims,
    async claim(key: string) {
      g.calls.push("claim");
      if (opts.unavailable) return "unavailable" as const;
      const cur = claims.get(key);
      if (cur) return cur as ClaimState;
      claims.set(key, "pending");
      return "claimed" as const;
    },
    async status(key: string) {
      if (opts.unavailable) return "unavailable" as const;
      return (claims.get(key) ?? "none") as ClaimState;
    },
    async finish(key: string) {
      claims.set(key, "sent");
    },
    async release(key: string) {
      claims.delete(key);
    },
    async countCaps(r: string) {
      g.calls.push("caps");
      if (opts.capsUnavailable) return "unavailable" as const;
      const n = rcpt.get(r) ?? 0;
      if (g.hour >= 30 || g.day >= 100 || n >= 5) return false;
      g.hour++;
      g.day++;
      rcpt.set(r, n + 1);
      return true;
    },
  } satisfies EmailGuard & Record<string, unknown>;
  return g;
}
