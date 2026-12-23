/**
 * Client for the portal auth email guard stored in the RATE_LIMITER Durable Object.
 * Every call is bounded by the handler deadline. Any failure is reported as
 * "unavailable"; the hook then refuses to send.
 */

export type ClaimState = "claimed" | "pending" | "sent" | "none";

export type EmailGuard = {
  claim(key: string): Promise<ClaimState | "unavailable">;
  status(key: string): Promise<ClaimState | "unavailable">;
  finish(key: string): Promise<void>;
  release(key: string): Promise<void>;
  /** Count one send. Returns false when a cap is reached, "unavailable" when it cannot be read. */
  countCaps(recipientHash: string): Promise<boolean | "unavailable">;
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

export function makeEmailGuard(ns: Namespace, timeoutMs: () => number): EmailGuard {
  async function call(objectName: string, path: string, body: unknown): Promise<Record<string, unknown> | null> {
    try {
      const stub = ns.get(ns.idFromName(objectName));
      const ms = Math.max(1, Math.floor(timeoutMs()));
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
  const states = new Set(["claimed", "pending", "sent", "none"]);
  async function stateCall(key: string, path: string): Promise<ClaimState | "unavailable"> {
    const r = await call(`portal-email:claim:${key}`, path, {});
    const v = r?.result;
    return typeof v === "string" && states.has(v) ? (v as ClaimState) : "unavailable";
  }
  return {
    claim: (key) => stateCall(key, "claim"),
    status: (key) => stateCall(key, "status"),
    finish: async (key) => {
      await call(`portal-email:claim:${key}`, "finish", {});
    },
    release: async (key) => {
      await call(`portal-email:claim:${key}`, "release", {});
    },
    countCaps: async (recipient) => {
      const r = await call("portal-email:caps", "caps", { recipient });
      return typeof r?.allowed === "boolean" ? r.allowed : "unavailable";
    },
  };
}
