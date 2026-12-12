import { getCloudflareContext } from '@opennextjs/cloudflare';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { NextRequest } from 'next/server';
import { photoKey, type PhotoBucket } from '@/lib/yacht-photo-store';
import { canonicalListingUrl } from '@/lib/yacht-photo-candidates';
import { PHOTO_RESOLVE_LIMIT } from '@/lib/rate-limit';
import { PHOTO_MISSING_TTL_MS, trustedPhotoSource } from '@/lib/resolve-yacht-photo';
import { fakeLimiterNamespace } from '@/test/limiter-namespace';
import { GET, sameOriginRequest } from './route';
import { GIF_2X2, listingJpeg } from '@/test/listing-photo';

vi.mock('@opennextjs/cloudflare', () => ({ getCloudflareContext: vi.fn() }));

const jpeg = listingJpeg();
const listing = 'https://broker.example/yacht/123';
const attacker = 'https://evil.example/troll.jpg';
const base = 'https://grayyachts.com/api/yacht-image';

let ns: ReturnType<typeof fakeLimiterNamespace>;
let disk: Map<string, { bytes: ArrayBuffer; contentType: string }>;
let bucket: PhotoBucket;

function storage() {
  disk = new Map();
  bucket = {
    get: async key => { const saved = disk.get(key); return saved ? { arrayBuffer: async () => saved.bytes, httpMetadata: { contentType: saved.contentType } } : null; },
    put: async (key, bytes, options) => { disk.set(key, { bytes, contentType: options.httpMetadata.contentType }); },
  };
  ns = fakeLimiterNamespace();
  vi.mocked(getCloudflareContext).mockResolvedValue({ env: { YACHT_PHOTOS: bucket, RATE_LIMITER: ns } } as never);
}

/** `<img src>` and same-origin fetch() both look like this. */
const SAME_ORIGIN = { 'sec-fetch-site': 'same-origin', referer: 'https://grayyachts.com/compare' };

function resolveRequest(headers: Record<string, string> = SAME_ORIGIN, query = '') {
  return new NextRequest(`${base}?url=${encodeURIComponent(listing)}${query}`, { headers });
}

beforeEach(storage);
afterEach(() => { vi.unstubAllGlobals(); vi.unstubAllEnvs(); vi.resetAllMocks(); });

describe('resolve path requires our own pages (audit bug 4: no origin check)', () => {
  it('accepts the headers a browser sends for <img src> and fetch() from our pages', () => {
    const ok = (headers: Record<string, string>) => sameOriginRequest(resolveRequest(headers));
    // Same-origin <img src> / fetch: Sec-Fetch-Site same-origin, our Referer, no Origin.
    expect(ok(SAME_ORIGIN)).toBe(true);
    // Same-origin fetch() with credentials also sends our Origin.
    expect(ok({ ...SAME_ORIGIN, origin: 'https://grayyachts.com' })).toBe(true);
    // Typed into the address bar / opened directly: "none", no Origin or Referer.
    expect(ok({ 'sec-fetch-site': 'none' })).toBe(true);
    // Non-browser client with no Sec-Fetch-Site at all stays allowed.
    expect(ok({})).toBe(true);
    // A privacy-stripped Origin must not be read as a foreign one.
    expect(ok({ 'sec-fetch-site': 'same-origin', origin: 'null' })).toBe(true);
  });

  it('rejects hot-links and other sites embedding the resolve endpoint', () => {
    const blocked = (headers: Record<string, string>) => sameOriginRequest(resolveRequest(headers));
    expect(blocked({ 'sec-fetch-site': 'cross-site', referer: 'https://evil.example/' })).toBe(false);
    expect(blocked({ 'sec-fetch-site': 'same-site', referer: 'https://other.grayyachts.com/' })).toBe(false);
    // Sec-Fetch-Site stripped but the origin/referer gives it away.
    expect(blocked({ origin: 'https://evil.example' })).toBe(false);
    expect(blocked({ referer: 'https://evil.example/page' })).toBe(false);
    expect(blocked({ referer: 'not a url' })).toBe(false);
  });

  it('answers a cross-site resolve with 403 and never calls a provider', async () => {
    const fetcher = vi.fn();
    vi.stubGlobal('fetch', fetcher);
    const res = await GET(resolveRequest({ 'sec-fetch-site': 'cross-site' }));
    expect(res.status).toBe(403);
    expect(res.headers.get('cache-control')).toBe('no-store');
    expect(fetcher).not.toHaveBeenCalled();
    expect(ns.fetches).toBe(0);
    expect(disk.size).toBe(0);
  });

  it('reports the 403 in the JSON shape the compare cards read', async () => {
    vi.stubGlobal('fetch', vi.fn());
    const res = await GET(resolveRequest({ 'sec-fetch-site': 'cross-site' }, '&format=json'));
    expect(res.status).toBe(403);
    expect(await res.json()).toMatchObject({ imageUrl: null, error: expect.stringContaining('this website') });
  });
});

describe('GET by content id stays public and cacheable', () => {
  it('serves saved bytes with no origin check and no rate-limit quota', async () => {
    const id = await photoKey('uploaded-photo:x');
    disk.set(id, { bytes: jpeg, contentType: 'image/jpeg' });
    const res = await GET(new NextRequest(`${base}?id=${id}`, { headers: { 'sec-fetch-site': 'cross-site', origin: 'https://evil.example' } }));
    expect(res.status).toBe(200);
    expect(await res.arrayBuffer()).toEqual(jpeg);
    expect(res.headers.get('cache-control')).toBe('public, max-age=604800, immutable');
    expect(ns.fetches).toBe(0);
  });

  it('treats a stored placeholder as missing so the card can show its empty state', async () => {
    const id = await photoKey('uploaded-photo:spacer');
    disk.set(id, { bytes: GIF_2X2.buffer, contentType: 'image/gif' });
    const res = await GET(new NextRequest(`${base}?id=${id}`));
    expect(res.status).toBe(404);
    expect(res.headers.get('x-image-fallback')).toBe('photo unavailable');
    const json = await GET(new NextRequest(`${base}?id=${id}&format=json`));
    expect(json.status).toBe(502);
    expect(await json.json()).toMatchObject({ imageUrl: null });
  });

  it('still rejects a malformed id and refuses to serve non-image bookkeeping objects', async () => {
    expect((await GET(new NextRequest(`${base}?id=nothex`))).status).toBe(400);
    const marker = await photoKey('no-photo:' + canonicalListingUrl(listing));
    disk.set(marker, { bytes: new TextEncoder().encode('123').buffer as ArrayBuffer, contentType: 'application/x-gy-no-photo' });
    expect((await GET(new NextRequest(`${base}?id=${marker}`))).status).toBe(404);
  });
});

describe('resolve path is per-IP rate limited', () => {
  it(`allows ${PHOTO_RESOLVE_LIMIT.limit} new-listing resolves per window then answers 429`, async () => {
    // Every listing is new and unfindable, so each call is a real lookup.
    vi.stubGlobal('fetch', vi.fn(async () => new Response('no photos here')));
    const call = (n: number) => GET(new NextRequest(
      `${base}?url=${encodeURIComponent(`https://broker.example/yacht/${n}`)}&format=json`,
      { headers: { ...SAME_ORIGIN, 'cf-connecting-ip': '203.0.113.7' } },
    ));
    for (let i = 1; i <= PHOTO_RESOLVE_LIMIT.limit; i++) {
      expect((await call(i)).status, `resolve ${i}`).toBe(502);
    }
    const res = await call(PHOTO_RESOLVE_LIMIT.limit + 1);
    expect(res.status).toBe(429);
    expect(res.headers.get('Retry-After')).toMatch(/^\d+$/);
    expect(await res.json()).toMatchObject({ ok: false, code: 'rate_limited' });
  });

  it('counts visitors separately and does not charge quota for an already-saved photo', async () => {
    const fetcher = vi.fn(async () => new Response('no photos here'));
    vi.stubGlobal('fetch', fetcher);
    await ns.seed(`${PHOTO_RESOLVE_LIMIT.prefix}:203.0.113.8`, PHOTO_RESOLVE_LIMIT.limit, PHOTO_RESOLVE_LIMIT.limit, PHOTO_RESOLVE_LIMIT.windowS);
    const ip = (address: string) => resolveRequest({ ...SAME_ORIGIN, 'cf-connecting-ip': address });
    // Out of quota: refused before any provider is called.
    expect((await GET(ip('203.0.113.8'))).status).toBe(429);
    expect(fetcher).not.toHaveBeenCalled();

    // A different visitor still has quota, so the lookup runs for them.
    expect((await GET(ip('203.0.113.9'))).status).toBe(404);
    expect(fetcher).toHaveBeenCalled();

    // Once the listing has a photo, the exhausted visitor is served from R2.
    disk.set(await photoKey(canonicalListingUrl(listing)), { bytes: jpeg, contentType: 'image/jpeg' });
    const served = await GET(ip('203.0.113.8'));
    expect(served.status).toBe(200);
    expect(await served.arrayBuffer()).toEqual(jpeg);
  });
});

describe('a caller-chosen source cannot pick a listing photo (photo hijack)', () => {
  it('only trusts sources the listing site could have served', () => {
    expect(trustedPhotoSource('https://broker.example/img/boat.jpg', listing)).toBe('https://broker.example/img/boat.jpg');
    expect(trustedPhotoSource('https://cdn.broker.example/img/boat.jpg', listing)).toBe('https://cdn.broker.example/img/boat.jpg');
    // Known listing CDNs for the boats-group sites.
    const yw = 'https://www.yachtworld.com/yacht/2018-lagoon-50-1234/';
    expect(trustedPhotoSource('https://images.boats.com/boat.jpg', yw)).toBe('https://images.boats.com/boat.jpg');
    expect(trustedPhotoSource('https://b.boatsgroup.com/boat.jpg', yw)).toBe('https://b.boatsgroup.com/boat.jpg');
    expect(trustedPhotoSource('https://scontent.fbcdn.net/v/boat.jpg', 'https://www.facebook.com/marketplace/item/1/')).toBeTruthy();
    // Unrelated hosts, cross-site CDNs and lookalike domains are not.
    expect(trustedPhotoSource(attacker, listing)).toBeNull();
    expect(trustedPhotoSource('https://images.boats.com/boat.jpg', listing)).toBeNull();
    expect(trustedPhotoSource('https://broker.example.evil.test/boat.jpg', listing)).toBeNull();
    // Existing normalization still applies on top of the host check.
    expect(trustedPhotoSource('https://broker.example/logo.png', listing)).toBeNull();
    expect(trustedPhotoSource('http://169.254.169.254/boat.jpg', listing)).toBeNull();
    expect(trustedPhotoSource(null, listing)).toBeNull();
  });

  it('ignores an untrusted source, resolves from the listing instead, and never fetches the supplied URL', async () => {
    const fetcher = vi.fn(async (url: string) => url === listing
      ? new Response('<meta property="og:image" content="https://broker.example/real.jpg">')
      : new Response(jpeg));
    vi.stubGlobal('fetch', fetcher);
    const res = await GET(resolveRequest(SAME_ORIGIN, `&source=${encodeURIComponent(attacker)}&format=json`));
    expect(res.status).toBe(200);
    const requested = fetcher.mock.calls.map(c => String(c[0]));
    expect(requested).not.toContain(attacker);
    expect(requested).toContain('https://broker.example/real.jpg');
    // The listing's canonical photo is the server-derived one.
    const { imageUrl } = await res.json();
    expect(imageUrl).toBe('/api/yacht-image?id=' + await photoKey(canonicalListingUrl(listing)));
  });

  it('does not let an attacker-supplied photo become the listing photo for later visitors (B3)', async () => {
    // The trusted-host path is the strongest a caller gets, and even that is
    // content-addressed under its own key rather than indexed to the listing.
    const trusted = 'https://cdn.broker.example/hijack.jpg';
    vi.stubGlobal('fetch', vi.fn(async () => new Response(jpeg)));
    const canonical = await photoKey(canonicalListingUrl(listing));
    const first = await GET(resolveRequest(SAME_ORIGIN, `&source=${encodeURIComponent(trusted)}&format=json`));
    expect((await first.json()).imageUrl).not.toBe('/api/yacht-image?id=' + canonical);
    expect(disk.has(canonical)).toBe(false);

    // A later visitor with no source gets the server-derived photo, not the
    // caller's, and the two live under different ids.
    vi.stubGlobal('fetch', vi.fn(async (url: string) => url === listing
      ? new Response('<meta property="og:image" content="https://broker.example/real.jpg">')
      : new Response(listingJpeg(9))));
    const second = await GET(resolveRequest(SAME_ORIGIN, '&format=json'));
    expect((await second.json()).imageUrl).toBe('/api/yacht-image?id=' + canonical);
  });

  it('keeps serving a legacy photo saved under an old listing+source key without re-indexing it', async () => {
    const legacy = await photoKey(listing + '\n' + attacker);
    disk.set(legacy, { bytes: jpeg, contentType: 'image/jpeg' });
    vi.stubGlobal('fetch', vi.fn(async () => { throw new Error('must not fetch'); }));
    const res = await GET(resolveRequest(SAME_ORIGIN, `&source=${encodeURIComponent(attacker)}&format=json`));
    expect((await res.json()).imageUrl).toBe('/api/yacht-image?id=' + legacy);
    expect(disk.has(await photoKey(canonicalListingUrl(listing)))).toBe(false);
  });
});

describe('negative results are throttled (B4)', () => {
  it('does not re-run the provider chain on every view of a photo-less card', async () => {
    const fetcher = vi.fn(async () => new Response('nothing here'));
    vi.stubGlobal('fetch', fetcher);
    const first = await GET(resolveRequest());
    expect(first.status).toBe(404);
    const calls = fetcher.mock.calls.length;
    expect(calls).toBeGreaterThan(0);

    for (let i = 0; i < 5; i++) {
      const again = await GET(resolveRequest());
      expect(again.status).toBe(404);
      expect(again.headers.get('cache-control')).toBe('public, max-age=900');
    }
    expect(fetcher.mock.calls).toHaveLength(calls);
    // Repeat views also stop consuming rate-limit quota.
    expect(ns.fetches).toBe(1);
  });

  it('retries once the negative cache has expired, and never serves the marker as an image', async () => {
    vi.stubGlobal('fetch', vi.fn(async () => new Response('nothing here')));
    expect((await GET(resolveRequest())).status).toBe(404);
    const marker = await photoKey('no-photo:' + canonicalListingUrl(listing));
    expect(disk.get(marker)!.contentType).not.toMatch(/^image\//);

    disk.set(marker, { bytes: new TextEncoder().encode(String(Date.now() - PHOTO_MISSING_TTL_MS - 1)).buffer as ArrayBuffer, contentType: 'application/x-gy-no-photo' });
    const fetcher = vi.fn(async (url: string) => url === listing
      ? new Response('<meta property="og:image" content="https://broker.example/late.jpg">')
      : new Response(jpeg));
    vi.stubGlobal('fetch', fetcher);
    const res = await GET(resolveRequest(SAME_ORIGIN, '&format=json'));
    expect(res.status).toBe(200);
    expect((await res.json()).imageUrl).toBe('/api/yacht-image?id=' + await photoKey(canonicalListingUrl(listing)));
  });
});
