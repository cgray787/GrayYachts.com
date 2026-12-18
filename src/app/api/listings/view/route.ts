import { NextResponse } from "next/server";
import { photoBucket } from "@/lib/yacht-photo-store";
import { getLiveFleet } from "@/lib/fleet-live";

export const dynamic = "force-dynamic";

const VIEW_SLUG_RE = /^[a-z0-9-]+$/;

const BOT_UA_RE =
  /bot|crawl|spider|slurp|bingpreview|facebookexternalhit|headless|lighthouse|pagespeed|prerender|curl|wget|python-requests|axios|node-fetch|go-http-client|scrapy|httpclient|phantomjs|monitoring|uptime/i;

export function isValidViewSlug(slug: unknown): slug is string {
  return typeof slug === "string" && slug.length >= 1 && slug.length <= 80 && VIEW_SLUG_RE.test(slug);
}

/** A missing/empty User-Agent is treated as a bot, same as a matching one. */
export function isBotUserAgent(ua: string | null | undefined): boolean {
  if (!ua || !ua.trim()) return true;
  return BOT_UA_RE.test(ua);
}

interface ViewCounter {
  slug: string;
  views: number;
  last_view_at: string;
}

function parseViewCounter(raw: string): number {
  try {
    const parsed = JSON.parse(raw) as Record<string, unknown>;
    if (typeof parsed.views === "number" && Number.isFinite(parsed.views) && parsed.views >= 0) {
      return Math.floor(parsed.views);
    }
  } catch {
    // Corrupt counter — treat as zero.
  }
  return 0;
}

/** Same-origin only: an Origin header present but naming another host is rejected. */
function isCrossOrigin(request: Request, requestUrl: URL): boolean {
  const origin = request.headers.get("origin");
  if (!origin) return false;
  let originHost: string | null = null;
  try {
    originHost = new URL(origin).host;
  } catch {
    return true;
  }
  const hostHeader = request.headers.get("host");
  return originHost !== requestUrl.host && originHost !== hostHeader;
}

export async function POST(request: Request) {
  if (isBotUserAgent(request.headers.get("user-agent"))) {
    return new NextResponse(null, { status: 204 });
  }

  const requestUrl = new URL(request.url);
  if (isCrossOrigin(request, requestUrl)) {
    return NextResponse.json({ ok: false, error: "Cross-origin request rejected." }, { status: 403 });
  }

  let body: unknown;
  try {
    const text = await request.text();
    body = text.trim() ? JSON.parse(text) : null;
  } catch {
    return NextResponse.json({ ok: false, error: "Invalid JSON body." }, { status: 400 });
  }

  const slug = (body as { slug?: unknown } | null)?.slug;
  if (!isValidViewSlug(slug)) {
    return NextResponse.json({ ok: false, error: "Invalid slug." }, { status: 400 });
  }

  let fleet;
  try {
    fleet = await getLiveFleet();
  } catch {
    return NextResponse.json({ ok: false }, { status: 202 });
  }

  if (!fleet.some((v) => v.slug === slug)) {
    return NextResponse.json({ ok: false, error: "Unknown listing." }, { status: 404 });
  }

  try {
    const bucket = await photoBucket();
    const key = `metrics/views/${slug}.json`;
    const existing = await bucket.get(key);
    const priorViews = existing
      ? parseViewCounter(
          typeof existing.text === "function"
            ? await existing.text()
            : new TextDecoder().decode(await existing.arrayBuffer())
        )
      : 0;

    const record: ViewCounter = {
      slug,
      views: priorViews + 1,
      last_view_at: new Date().toISOString(),
    };
    await bucket.put(key, new TextEncoder().encode(JSON.stringify(record)).buffer, {
      httpMetadata: { contentType: "application/json" },
    });
  } catch (err) {
    console.error("[listings/view] failed to record view:", err instanceof Error ? err.message : "unknown error");
    return NextResponse.json({ ok: false }, { status: 202 });
  }

  return new NextResponse(null, { status: 204 });
}
