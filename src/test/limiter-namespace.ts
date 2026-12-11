import { RateLimiterDO, type RateLimiterState } from "@/lib/rate-limiter-do";
import type { LimiterNamespace } from "@/lib/rate-limit";

/** Yields to the event loop so concurrent callers really interleave at every storage await. */
const tick = () => new Promise<void>(resolve => queueMicrotask(resolve));

/**
 * In-memory state with async storage. `serialize: true` mirrors the Durable
 * Object guarantee that `blockConcurrencyWhile` runs callbacks one at a time;
 * `serialize: false` lets them interleave, which is what a non-atomic counter
 * (like the old KV one) looks like, so tests can prove they detect overshoot.
 */
export function fakeState({ serialize = true } = {}): RateLimiterState & { data: Map<string, unknown>; alarmAt: number | null } {
  const data = new Map<string, unknown>();
  let chain: Promise<unknown> = Promise.resolve();
  const state = {
    data,
    alarmAt: null as number | null,
    blockConcurrencyWhile<T>(fn: () => Promise<T>): Promise<T> {
      if (!serialize) return fn();
      const run = chain.then(fn, fn);
      chain = run.catch(() => undefined);
      return run;
    },
    storage: {
      async get<T>(key: string) { await tick(); await tick(); return data.get(key) as T | undefined; },
      async put<T>(key: string, value: T) { await tick(); data.set(key, structuredClone(value)); },
      async delete(key: string) { await tick(); return data.delete(key); },
      // Two ticks, like get: reading a whole prefix to check for an overlapping
      // claim is exactly where a non-atomic implementation would interleave.
      async list<T>(options?: { prefix?: string }) {
        await tick();
        await tick();
        const out = new Map<string, T>();
        for (const [key, value] of data) {
          if (!options?.prefix || key.startsWith(options.prefix)) out.set(key, structuredClone(value) as T);
        }
        return out;
      },
      async deleteAll() { await tick(); data.clear(); },
      async setAlarm(t: number) { await tick(); state.alarmAt = t; },
    },
  };
  return state;
}

/** A DurableObjectNamespace stand-in that runs the real RateLimiterDO, one instance per name. */
export function fakeLimiterNamespace() {
  const objects = new Map<string, RateLimiterDO>();
  const object = (name: string) => {
    let o = objects.get(name);
    if (!o) { o = new RateLimiterDO(fakeState()); objects.set(name, o); }
    return o;
  };
  const ns: LimiterNamespace & { objects: Map<string, RateLimiterDO>; fetches: number; seed(name: string, count: number, limit: number, windowS: number): Promise<void> } = {
    objects,
    fetches: 0,
    idFromName: (name: string) => ({ name }),
    get: (id: unknown) => ({
      fetch: async (input: string, init?: RequestInit) => {
        ns.fetches++;
        return object((id as { name: string }).name).fetch(new Request(input, init));
      },
    }),
    /** Use up `count` slots for `name` in the current window. */
    async seed(name, count, limit, windowS) {
      for (let i = 0; i < count; i++) await object(name).reserve(limit, windowS);
    },
  };
  return ns;
}

/**
 * A namespace whose every call fails, for the fail-closed paths.
 *
 * `mode: "throw"` is a binding that blows up (a Worker-level error);
 * `mode: "error"` is one that answers with an HTTP error, which the helpers
 * have to notice rather than read as a decision.
 */
export function brokenLimiterNamespace({ mode = "throw" as "throw" | "error" } = {}) {
  let calls = 0;
  return {
    get calls() { return calls; },
    idFromName: (name: string) => ({ name }),
    get: () => ({
      fetch: async () => {
        calls++;
        if (mode === "throw") throw new Error("durable object unreachable");
        return new Response("upstream exploded", { status: 500 });
      },
    }),
  };
}

/**
 * A namespace where rate-limit reservations work but slot claims fail.
 *
 * Both features share the RATE_LIMITER binding, and the rate limiter runs
 * first, so a wholly broken namespace produces a 429 and never reaches the
 * claim. This isolates a claim-store outage.
 */
export function claimOnlyBrokenNamespace({ mode = "throw" as "throw" | "error" } = {}) {
  const working = fakeLimiterNamespace();
  return {
    idFromName: (name: string) => working.idFromName(name),
    get: (id: unknown) => ({
      fetch: async (input: string, init?: RequestInit) => {
        if (new URL(input).pathname === "/claim") {
          if (mode === "throw") throw new Error("durable object unreachable");
          return new Response("upstream exploded", { status: 500 });
        }
        return working.get(id).fetch(input, init);
      },
    }),
  };
}
