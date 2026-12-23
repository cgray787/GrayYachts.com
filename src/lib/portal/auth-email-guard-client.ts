/**
 * Client for the portal auth email guard stored in the RATE_LIMITER Durable Object.
 * Every call is bounded by the handler deadline. Any failure is reported as
 * "unavailable"; the hook then refuses to send.
 */

export type ClaimState = "claimed" | "pending" | "sent" | "failed" | "none";

/**
 * What the email is: welcome (a Supabase invite, or a recovery with the welcome
 * wording) or reset. The old names invite and recovery are still accepted and
 * count as welcome and reset.
 */
export type EmailKind = "welcome" | "reset" | "invite" | "recovery";
/** Slot id to give back later, or null when the guard gave none. */
export type CapResult = { allowed: boolean; id: string | null } | "unavailable";

export type EmailGuard = {
  claim(key: string, timeoutMs?: number): Promise<ClaimState | "unavailable">;
  status(key: string, timeoutMs?: number): Promise<ClaimState | "unavailable">;
  finish(key: string, timeoutMs?: number): Promise<void>;
  release(key: string, timeoutMs?: number): Promise<void>;
  /** Count one send. Returns false when a cap is reached, "unavailable" when it cannot be read. */
  countCaps(recipientHash: string, kind: EmailKind, timeoutMs?: number): Promise<CapResult>;
  refund(recipientHash: string, id: string, timeoutMs?: number): Promise<void>;
};

type Namespace = {
  idFromName(name: string): unknown;
  get(id: unknown): { fetch(input: string, init?: RequestInit): Promise<Response> };
};

export function guardNamespace(env: Record<string, unknown> | null | undefined): Namespace | null {
  const ns = env?.RATE_LIMITER as Namespace | undefined;
  return ns && typeof ns.idFromName === "function" && typeof ns.get === "function" ? ns : null;
}

async function sha256Hex(text: string): Promise<string> {
  const digest = await crypto.subtle.digest("SHA-256", new TextEncoder().encode(text));
  return [...new Uint8Array(digest)].map((b) => b.toString(16).padStart(2, "0")).join("");
}

export async function duplicateKey(tokenHash: string, linkType: string): Promise<string> {
  return (await sha256Hex(`${linkType}:${tokenHash}`)).slice(0, 40);
}

export async function recipientHash(email: string): Promise<string> {
  return (await sha256Hex(email.trim().toLowerCase())).slice(0, 32);
}

export function makeEmailGuard(ns: Namespace, defaultTimeoutMs: () => number): EmailGuard {
  async function call(objectName: string, path: string, body: unknown, timeoutMs?: number): Promise<Record<string, unknown> | null> {
    try {
      const stub = ns.get(ns.idFromName(objectName));
      const ms = Math.max(1, Math.floor(timeoutMs ?? defaultTimeoutMs()));
      const res = await stub.fetch(`https://rate-limiter/portal-email/${path}`, {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify(body),
        signal: AbortSignal.timeout(ms),
      });
      if (!res.ok) return null;
      return (await res.json()) as Record<string, unknown>;
    } catch {
      return null;
    }
  }
  // Every claim status the Durable Object can return: claim gives claimed,
  // pending or sent; status gives pending, sent, failed or none.
  const states = new Set(["claimed", "pending", "sent", "failed", "none"]);
  async function stateCall(key: string, path: string, t?: number): Promise<ClaimState | "unavailable"> {
    const r = await call(`portal-email:claim:${key}`, path, {}, t);
    const v = r?.result;
    return typeof v === "string" && states.has(v) ? (v as ClaimState) : "unavailable";
  }
  return {
    claim: (key, t) => stateCall(key, "claim", t),
    status: (key, t) => stateCall(key, "status", t),
    finish: async (key, t) => {
      await call(`portal-email:claim:${key}`, "finish", {}, t);
    },
    release: async (key, t) => {
      await call(`portal-email:claim:${key}`, "release", {}, t);
    },
    countCaps: async (recipient, kind, t) => {
      const r = await call("portal-email:caps", "caps", { recipient, kind }, t);
      if (typeof r?.allowed !== "boolean") return "unavailable";
      return { allowed: r.allowed, id: typeof r.id === "string" ? r.id : null };
    },
    refund: async (recipient, id, t) => {
      await call("portal-email:caps", "refund", { recipient, id }, t);
    },
  };
}
