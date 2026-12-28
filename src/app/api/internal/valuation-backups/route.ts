import { timingSafeEqual } from "node:crypto";
import { NextResponse } from "next/server";
import { restoreLeadBackups } from "@/lib/valuation-backup";

export const dynamic = "force-dynamic";

const noStore = { "Cache-Control": "no-store" };

function allowed(req: Request): boolean {
  const token = process.env.VALUATION_SIGNAL_TOKEN;
  if (!token || token.length < 32) return false;
  const given = Buffer.from(req.headers.get("authorization") ?? "");
  const want = Buffer.from(`Bearer ${token}`);
  return given.length === want.length && timingSafeEqual(given, want);
}

/** Puts leads saved during a database outage back in the queue. Returns counts only. */
export async function POST(req: Request) {
  if (!allowed(req)) return NextResponse.json({ error: "unauthorized" }, { status: 401, headers: noStore });
  try {
    return NextResponse.json(await restoreLeadBackups(), { headers: noStore });
  } catch (err) {
    console.error("[valuation] backup restore failed", err instanceof Error ? err.message : "unknown error");
    return NextResponse.json({ error: "unavailable" }, { status: 503, headers: noStore });
  }
}
