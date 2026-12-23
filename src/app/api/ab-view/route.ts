import { NextResponse } from "next/server";
import { clientIp, rateLimited, type RateLimitPolicy } from "@/lib/rate-limit";

export const dynamic = "force-dynamic";

/**
 * Counts one /sell headline-test view (the A/B denominator).
 *
 * The page calls this at most once per visitor per day (localStorage guard),
 * and it stores only the test name, the variant and whether the visit came
 * from a paid click. Failures are swallowed: counting must never affect the
 * page. Leads carry the same variant in attribution.ab_sell_hero.
 */

const AB_VIEW_LIMIT: RateLimitPolicy = { prefix: "abview", limit: 20, windowS: 3600, onError: "open" };
const TESTS = new Set(["sell_hero_1"]);
const VARIANTS = new Set(["a", "b"]);

export function parseView(body: unknown): { test: string; variant: string; paid: boolean } | null {
  if (!body || typeof body !== "object") return null;
  const b = body as Record<string, unknown>;
  const test = String(b.test ?? "");
  const variant = String(b.variant ?? "");
  if (!TESTS.has(test) || !VARIANTS.has(variant)) return null;
  return { test, variant, paid: b.paid === true };
}

export async function POST(req: Request) {
  const view = parseView(await req.json().catch(() => null));
  if (!view) return NextResponse.json({ ok: false }, { status: 400 });
  const rl = await rateLimited(clientIp(req), AB_VIEW_LIMIT);
  if (rl.limited) return new NextResponse(null, { status: 204 });

  const url = process.env.NEXT_PUBLIC_SUPABASE_URL;
  const key = process.env.SUPABASE_SERVICE_ROLE_KEY;
  if (url && key) {
    try {
      const res = await fetch(`${url}/rest/v1/sell_ab_views`, {
        method: "POST",
        signal: AbortSignal.timeout(8000),
        headers: { apikey: key, Authorization: `Bearer ${key}`, "Content-Type": "application/json", Prefer: "return=minimal" },
        body: JSON.stringify(view),
      });
      if (!res.ok) console.error("[ab-view] insert failed", res.status, await res.text());
    } catch (e) {
      console.error("[ab-view] insert error", e);
    }
  }
  return new NextResponse(null, { status: 204 });
}
