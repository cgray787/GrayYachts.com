import { NextRequest, NextResponse } from 'next/server';
import { assertPublicHttpUrl } from '@/lib/scrape-shared';
import { photoBucket, photoKey, savedPhotoUrl, photoContentType, isPlaceholderPhoto } from '@/lib/yacht-photo-store';
import {
  resolveYachtPhoto, savedListingPhoto, trustedPhotoSource,
  photoMissingRecently, rememberPhotoMissing,
} from '@/lib/resolve-yacht-photo';
import { clientIp, rateLimited, rateLimitResponse, PHOTO_UPLOAD_LIMIT, PHOTO_RESOLVE_LIMIT } from '@/lib/rate-limit';

/**
 * `cacheControl` lets a known-missing photo be cached briefly so an `<img>`
 * stops re-requesting it; the JSON body is always uncached because the client
 * shows its text to the visitor and retries on demand.
 */
function unavailable(request: NextRequest, cacheControl = 'no-store') {
  const fallback = 'photo unavailable';
  return request.nextUrl.searchParams.get('format') === 'json'
    ? NextResponse.json({ error: 'Photo could not be imported. Retry or upload a photo.', imageUrl: null },
        { status: 502, headers: { 'Cache-Control': 'no-store', 'X-Image-Fallback': fallback } })
    : new NextResponse(null, { status: 404, headers: { 'Cache-Control': cacheControl, 'X-Image-Fallback': fallback } });
}

function forbidden(request: NextRequest) {
  const headers = { 'Cache-Control': 'no-store' };
  return request.nextUrl.searchParams.get('format') === 'json'
    ? NextResponse.json({ error: 'Please load photos from this website.', imageUrl: null }, { status: 403, headers })
    : new NextResponse(null, { status: 403, headers });
}

/**
 * Resolving a photo costs upstream lookups and writes storage, so only our own
 * pages may ask for it. `<img src="/api/yacht-image?url=…">` and same-origin
 * `fetch()` both arrive with `Sec-Fetch-Site: same-origin` and no `Origin`,
 * so they pass; a hot-link from another site arrives `cross-site` and does not.
 *
 * A missing Sec-Fetch-Site (non-browser client, old browser) is allowed —
 * the header cannot be forged by a page, so its absence is not evidence of
 * abuse — but any Origin or Referer that IS present has to be ours.
 */
export function sameOriginRequest(request: NextRequest): boolean {
  const site = request.headers.get('sec-fetch-site');
  if (site && site !== 'same-origin' && site !== 'none') return false;
  const origin = request.nextUrl.origin;
  for (const header of ['origin', 'referer']) {
    const value = request.headers.get(header);
    if (!value || value === 'null') continue;
    try { if (new URL(value).origin !== origin) return false; }
    catch { return false; }
  }
  return true;
}

export async function GET(request: NextRequest) {
  try {
    const id = request.nextUrl.searchParams.get('id');
    const listing = request.nextUrl.searchParams.get('url');
    if (id && !/^[a-f0-9]{64}$/.test(id)) return new NextResponse(null, { status: 400 });
    if (!id && !listing) return new NextResponse(null, { status: 400 });
    const bucket = await photoBucket();
    let imageUrl: string | null;
    if (id) {
      // Already-saved bytes under a content id: public and cacheable.
      imageUrl = savedPhotoUrl(id);
    } else {
      assertPublicHttpUrl(listing!);
      if (!sameOriginRequest(request)) return forbidden(request);
      // A photo this listing already has is a single storage read, so serving
      // it must not consume the resolve quota or hit the negative cache.
      imageUrl = await savedListingPhoto(bucket, listing!);
      if (!imageUrl) {
        const resolved = await resolveListingPhoto(request, bucket, listing!);
        if ('response' in resolved) return resolved.response;
        imageUrl = resolved.imageUrl;
      }
      if (!imageUrl) return unavailable(request);
    }
    const key = new URL(imageUrl, request.url).searchParams.get('id')!;
    const saved = await bucket.get(key);
    const contentType = saved?.httpMetadata?.contentType ?? 'image/jpeg';
    // Internal bookkeeping objects (e.g. the negative-cache marker) live in the
    // same bucket under their own hashed keys and are never photos. A stored
    // spacer (tiny GIF/PNG) is not a photo either: the card then shows
    // "No photo yet" instead of a blank image that loaded successfully.
    if (!saved || !contentType.startsWith('image/')) return unavailable(request);
    const bytes = await saved.arrayBuffer();
    if (isPlaceholderPhoto(new Uint8Array(bytes))) return unavailable(request);
    if (request.nextUrl.searchParams.get('format') === 'json') {
      return NextResponse.json({ imageUrl }, { headers: { 'Cache-Control': 'no-store' } });
    }
    return new NextResponse(bytes, { headers: {
      'Content-Type': contentType,
      'Cache-Control': 'public, max-age=604800, immutable',
      'X-Content-Type-Options': 'nosniff',
      'X-Image-Provider': 'r2-saved-photo',
    }});
  } catch {
    return unavailable(request);
  }
}

/**
 * The paid half of the proxy: provider lookups and R2 writes for a listing
 * whose photo we do not have yet. Returns a NextResponse to send as-is when
 * the request may not do that work.
 */
async function resolveListingPhoto(
  request: NextRequest, bucket: Awaited<ReturnType<typeof photoBucket>>, listing: string,
): Promise<{ imageUrl: string | null } | { response: NextResponse }> {
  // Cards without a photo re-request on every page view; without this a known
  // dead listing would re-run Jina/Firecrawl each time.
  if (await photoMissingRecently(bucket, listing)) {
    return { response: unavailable(request, 'public, max-age=900') };
  }
  const rl = await rateLimited(clientIp(request), PHOTO_RESOLVE_LIMIT);
  if (rl.limited) return { response: rateLimitResponse(rl) };

  // A caller-chosen source is only usable when the listing site could have
  // served it, and even then it stays off the listing's canonical key so one
  // visitor's input cannot become every visitor's photo (index: false).
  const source = request.nextUrl.searchParams.get('source');
  const trusted = trustedPhotoSource(source, listing);
  if (trusted) {
    const fromSource = await resolveYachtPhoto(bucket, listing, [trusted], { discover: false, index: false });
    if (fromSource) return { imageUrl: fromSource };
  }
  // An untrusted source is still worth one free storage read: a card saved
  // before the canonical key existed has its bytes under the old
  // listing+source key. Nothing is fetched and nothing is indexed from it.
  const resolved = await resolveYachtPhoto(bucket, listing, [], {
    discover: true, index: true, legacySources: trusted ? [] : [source],
  });
  if (!resolved) await rememberPhotoMissing(bucket, listing);
  return { imageUrl: resolved };
}

/** Content-addressed uploads cannot replace another customer's saved photo. */
export async function POST(request: NextRequest) {
  const headers = { 'Cache-Control': 'no-store' };
  if (request.headers.get('origin') !== request.nextUrl.origin)
    return NextResponse.json({ error: 'Please upload from this website.' }, { status: 403, headers });
  const limit = 8 * 1024 * 1024;
  if (!request.body || Number(request.headers.get('content-length')) > limit)
    return NextResponse.json({ error: 'Choose a photo under 8 MB.' }, { status: 413, headers });
  // Each accepted upload is a new R2 object (content-addressed, so unique bytes
  // never dedupe): per-IP limit before the body is even read (src/lib/rate-limit.ts).
  const rl = await rateLimited(clientIp(request), PHOTO_UPLOAD_LIMIT);
  if (rl.limited) return rateLimitResponse(rl);
  const reader = request.body.getReader();
  const chunks: Uint8Array[] = [];
  let size = 0;
  try {
    while (true) {
      const { done, value } = await reader.read();
      if (done) break;
      size += value.length;
      if (size > limit) {
        await reader.cancel();
        return NextResponse.json({ error: 'Choose a photo under 8 MB.' }, { status: 413, headers });
      }
      chunks.push(value);
    }
    const bytes = new Uint8Array(size);
    let offset = 0;
    for (const chunk of chunks) { bytes.set(chunk, offset); offset += chunk.length; }
    const contentType = photoContentType(bytes);
    if (!contentType) return NextResponse.json({ error: 'Choose a JPEG, PNG, WebP, GIF or AVIF photo.' }, { status: 415, headers });
    const digest = await crypto.subtle.digest('SHA-256', bytes);
    const hash = Array.from(new Uint8Array(digest), b => b.toString(16).padStart(2, '0')).join('');
    const key = await photoKey('uploaded-photo:' + hash);
    const bucket = await photoBucket();
    if (!await bucket.get(key)) await bucket.put(key, bytes.buffer, { httpMetadata: { contentType } });
    return NextResponse.json({ imageUrl: savedPhotoUrl(key) }, { headers });
  } catch {
    return NextResponse.json({ error: 'Photo could not be saved. Please retry.' }, { status: 503, headers });
  }
}
