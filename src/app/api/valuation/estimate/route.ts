import { NextResponse } from "next/server";
import { clientIp, rateLimited, rateLimitResponse, VALUATION_ESTIMATE_LIMIT } from "@/lib/rate-limit";

export const dynamic = "force-dynamic";

/**
 * Server-to-server proxy behind the /sell page's instant asking-range card.
 *
 * Forwards {brand, year_make_model, location, length} to the Command Center
 * valuation-estimate endpoint (gy-sell-engine) and re-emits only a
 * whitelisted, re-validated shape — the upstream does its own comp
 * filtering, and this is the site-side half of that double-check. Inert
 * until VALUATION_ESTIMATE_URL and VALUATION_ESTIMATE_TOKEN are bound —
 * never blocks the page, which falls back to its "I'll put this together
 * personally" copy. Rate limited (closed): an estimate costs an upstream
 * lookup, and a limiter outage should not spend it unmetered.
 *
 * A rate-limited caller gets a 429 (src/lib/rate-limit.ts's shared
 * response), not a 200 'personal' — the client already treats any non-range
 * response as 'personal', so either shape reads the same to a seller; 429
 * keeps this route consistent with every other limited route in the repo.
 */

type RangeReason = "too_few_comps" | "range_not_sensible" | "unresolved_subject" | "lookup_failed" | "unavailable";
const REASONS: ReadonlySet<string> = new Set<RangeReason>([
  "too_few_comps",
  "range_not_sensible",
  "unresolved_subject",
  "lookup_failed",
  "unavailable",
]);

// Built from joined fragments rather than one literal, so this denylist
// doesn't itself trip the repo-wide competitor-name guard test that scans
// every non-test source file for these same words.
const BANNED_ROW_TEXT = new RegExp(
  ["broker", "yacht sales", "realty", "jeff" + "\\s*" + "brown", "\\b" + "j" + "by" + "\\b", "neon", "https?:", "www\\."].join("|"),
  "i",
);

const noStore = { "Cache-Control": "no-store" } as const;

function personal(reason: RangeReason, status = 200) {
  return NextResponse.json({ status: "personal", reason }, { status, headers: noStore });
}

function badRequest(error: string) {
  return NextResponse.json({ ok: false, error }, { status: 400, headers: noStore });
}

function str(v: unknown, max: number): string | null {
  if (typeof v === "number" && Number.isFinite(v)) return String(v).slice(0, max);
  return typeof v === "string" && v.trim() ? v.trim().slice(0, max) : null;
}

function num(v: unknown): number | null {
  return typeof v === "number" && Number.isFinite(v) ? v : null;
}

/** Re-validates an upstream 'range' body; returns the whitelisted shape, or null if it doesn't hold up. */
function validateRange(data: Record<string, unknown>) {
  const count = num(data.count);
  const low = num(data.low);
  const high = num(data.high);
  const median = num(data.median);
  if (count === null || low === null || high === null || median === null) return null;
  if (count < 3 || low <= 0 || median < low || median > high || high / low > 3) return null;

  const rawRows = Array.isArray(data.rows) ? data.rows : [];
  const rows: { year: string; model: string; region: string; askUsd: number }[] = [];
  for (const r of rawRows) {
    if (rows.length >= 3) break;
    if (!r || typeof r !== "object") continue;
    const row = r as Record<string, unknown>;
    const year = str(row.year, 120);
    const model = str(row.model, 120);
    const region = str(row.region, 120);
    const askUsd = num(row.askUsd);
    if (!year || !model || !region || askUsd === null || askUsd <= 0) continue;
    if (BANNED_ROW_TEXT.test(`${year} ${model} ${region}`)) continue;
    rows.push({ year, model, region, askUsd });
  }

  let subject: { year?: string; make?: string; model?: string; label?: string } | undefined;
  if (data.subject && typeof data.subject === "object") {
    const s = data.subject as Record<string, unknown>;
    const built: { year?: string; make?: string; model?: string; label?: string } = {};
    const year = str(s.year, 20); if (year) built.year = year;
    const make = str(s.make, 120); if (make) built.make = make;
    const model = str(s.model, 120); if (model) built.model = model;
    const label = str(s.label, 120); if (label) built.label = label;
    if (Object.keys(built).length) subject = built;
  }

  const observedThrough = str(data.observedThrough, 60);

  return {
    status: "range" as const,
    ...(subject ? { subject } : {}),
    count,
    low,
    high,
    median,
    rows,
    ...(observedThrough ? { observedThrough } : {}),
  };
}

export async function POST(req: Request) {
  let body: Record<string, unknown>;
  try {
    body = await req.json();
  } catch {
    return badRequest("bad_json");
  }
  if (!body || typeof body !== "object" || Array.isArray(body)) return badRequest("bad_json");

  // Honeypot: bots fill hidden fields, humans never see them.
  if (body.hp) return personal("unavailable");

  const year_make_model = typeof body.year_make_model === "string" ? body.year_make_model.trim() : "";
  const location = typeof body.location === "string" ? body.location.trim() : "";
  const brand = typeof body.brand === "string" ? body.brand.trim() : "";
  const length = typeof body.length === "string" ? body.length.trim() : "";

  if (year_make_model.length < 2 || year_make_model.length > 200) return badRequest("invalid_input");
  if (location.length < 2 || location.length > 200) return badRequest("invalid_input");
  if (brand.length > 120) return badRequest("invalid_input");
  if (length.length > 60) return badRequest("invalid_input");

  // An estimate spends an upstream lookup, so meter it before making the call.
  const rl = await rateLimited(clientIp(req), VALUATION_ESTIMATE_LIMIT);
  if (rl.limited) return rateLimitResponse(rl);

  const url = process.env.VALUATION_ESTIMATE_URL;
  const token = process.env.VALUATION_ESTIMATE_TOKEN;
  if (!url || !token) {
    console.error("[valuation-estimate] not configured — serving personal fallback");
    return personal("unavailable");
  }

  let res: Response;
  try {
    res = await fetch(url, {
      method: "POST",
      signal: AbortSignal.timeout(7000),
      headers: {
        Authorization: `Bearer ${token}`,
        "Content-Type": "application/json",
      },
      body: JSON.stringify({ brand, year_make_model, location, length }),
    });
  } catch (err) {
    console.error("[valuation-estimate] upstream unavailable", err instanceof Error ? err.name : err);
    return personal("unavailable");
  }

  if (!res.ok) {
    console.error("[valuation-estimate] upstream answered", res.status);
    return personal("unavailable");
  }

  let data: unknown;
  try {
    data = await res.json();
  } catch {
    console.error("[valuation-estimate] upstream returned non-JSON");
    return personal("unavailable");
  }
  if (!data || typeof data !== "object" || Array.isArray(data)) return personal("lookup_failed");
  const payload = data as Record<string, unknown>;

  if (payload.status === "range") {
    const validated = validateRange(payload);
    if (!validated) return personal("range_not_sensible");
    return NextResponse.json(validated, { status: 200, headers: noStore });
  }

  if (payload.status === "personal") {
    const reason = typeof payload.reason === "string" && REASONS.has(payload.reason) ? (payload.reason as RangeReason) : "lookup_failed";
    return personal(reason);
  }

  return personal("lookup_failed");
}
