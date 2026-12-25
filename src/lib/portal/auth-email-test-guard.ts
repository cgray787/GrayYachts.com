// In-memory stand-in for the Durable Object guard, for tests only.
import type { CapResult, ClaimState, EmailGuard, EmailKind } from "./auth-email-guard-client";

type Stamp = { kind: EmailKind; recipient: string; id: string };

export function memoryGuard(opts: { unavailable?: boolean; capsUnavailable?: boolean } = {}) {
  const claims = new Map<string, "pending" | "sent" | "failed">();
  let stamps: Stamp[] = [];
  let n = 0;
  const g = {
    calls: [] as string[],
    timeouts: [] as (number | undefined)[],
    claims,
    get stamps() {
      return stamps;
    },
    async claim(key: string, t?: number) {
      g.calls.push("claim");
      g.timeouts.push(t);
      if (opts.unavailable) return "unavailable" as const;
      const cur = claims.get(key);
      if (cur && cur !== "failed") return cur as ClaimState;
      claims.set(key, "pending");
      return "claimed" as const;
    },
    async status(key: string, t?: number) {
      g.calls.push("status");
      g.timeouts.push(t);
      if (opts.unavailable) return "unavailable" as const;
      return (claims.get(key) ?? "none") as ClaimState;
    },
    async finish(key: string, t?: number) {
      g.calls.push("finish");
      g.timeouts.push(t);
      claims.set(key, "sent");
    },
    async release(key: string, t?: number) {
      g.calls.push("release");
      g.timeouts.push(t);
      if (claims.get(key) === "pending") claims.set(key, "failed");
    },
    async countCaps(r: string, kind: EmailKind, t?: number): Promise<CapResult> {
      g.calls.push("caps");
      g.timeouts.push(t);
      if (opts.capsUnavailable) return "unavailable";
      const hour = stamps;
      const rc = stamps.filter((s) => s.recipient === r).length;
      const clsOf = (k: EmailKind) => (k === "welcome" || k === "invite" ? "welcome" : "reset");
      const same = stamps.filter((s) => clsOf(s.kind) === clsOf(kind)).length;
      if (hour.length >= 30 || rc >= 5) return { allowed: false, id: null };
      if (same >= 20) return { allowed: false, id: null };
      const id = `slot-${++n}`;
      stamps.push({ kind, recipient: r, id });
      return { allowed: true, id };
    },
    async refund(r: string, id: string) {
      g.calls.push("refund");
      stamps = stamps.filter((s) => !(s.id === id && s.recipient === r));
    },
  } satisfies EmailGuard & Record<string, unknown>;
  return g;
}
