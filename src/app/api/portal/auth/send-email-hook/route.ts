import { getCloudflareContext } from "@opennextjs/cloudflare";
import { handleSendEmailHook } from "@/lib/portal/auth-email-hook";
import { guardNamespace, makeEmailGuard } from "@/lib/portal/auth-email-guard-client";

export const dynamic = "force-dynamic";

// POST /api/portal/auth/send-email-hook
// Supabase Auth "Send Email" hook. Off unless PORTAL_AUTH_EMAIL_HOOK_ENABLED is
// "on" and the hook secret, the Gmail secrets and the RATE_LIMITER binding are
// present. Not connected to Supabase by this change.

async function workerEnv(): Promise<Record<string, unknown>> {
  try {
    return (await getCloudflareContext({ async: true })).env as unknown as Record<string, unknown>;
  } catch {
    return process.env as unknown as Record<string, unknown>;
  }
}

export async function POST(request: Request): Promise<Response> {
  const env = await workerEnv();
  const ns = guardNamespace(env);
  // Each guard call is capped at 800 ms by the client; the handler deadline bounds the rest.
  const guard = ns ? makeEmailGuard(ns, () => 800) : undefined;
  return handleSendEmailHook(request, { env, guard });
}
