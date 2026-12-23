import { getCloudflareContext } from "@opennextjs/cloudflare";
import { handleSendEmailHook } from "@/lib/portal/auth-email-hook";

export const dynamic = "force-dynamic";

// POST /api/portal/auth/send-email-hook
// Supabase Auth "Send Email" hook. Off unless PORTAL_AUTH_EMAIL_HOOK_ENABLED is
// "on" and the hook secret and Gmail secrets are bound. Not connected to
// Supabase by this change.

async function workerEnv(): Promise<Record<string, unknown>> {
  try {
    return (await getCloudflareContext({ async: true })).env as unknown as Record<string, unknown>;
  } catch {
    return process.env as unknown as Record<string, unknown>;
  }
}

/**
 * Duplicate guard: the existing RATE_LIMITER Durable Object, one object per
 * webhook id, allows the first reservation only (limit 1 per 10 minutes, twice
 * the signature tolerance). If the binding is missing, duplicates are not
 * detected and the email is still sent.
 */
async function seenBeforeFactory(env: Record<string, unknown>) {
  const ns = env.RATE_LIMITER as
    | { idFromName(n: string): unknown; get(id: unknown): { fetch(u: string, i?: RequestInit): Promise<Response> } }
    | undefined;
  if (!ns || typeof ns.idFromName !== "function") return undefined;
  return async (webhookId: string) => {
    const digest = await crypto.subtle.digest("SHA-256", new TextEncoder().encode(webhookId));
    const hex = [...new Uint8Array(digest)].map((b) => b.toString(16).padStart(2, "0")).join("").slice(0, 32);
    const stub = ns.get(ns.idFromName(`portal-auth-email:${hex}`));
    const res = await stub.fetch("https://rate-limiter/reserve", {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ limit: 1, windowS: 600 }),
    });
    if (!res.ok) return false;
    const r = (await res.json()) as { allowed?: boolean };
    return r.allowed === false;
  };
}

export async function POST(request: Request): Promise<Response> {
  const env = await workerEnv();
  const seenBefore = await seenBeforeFactory(env);
  return handleSendEmailHook(request, { env, seenBefore });
}
