import { getCloudflareContext } from '@opennextjs/cloudflare';
import { assertPublicHttpUrl } from './scrape-shared';

export interface R2ListResult {
  objects: { key: string; size?: number; uploaded?: Date }[];
  truncated: boolean;
  cursor?: string;
}
export interface PhotoBucket {
  get(key: string): Promise<{ arrayBuffer(): Promise<ArrayBuffer>; text?: () => Promise<string>; httpMetadata?: { contentType?: string } } | null>;
  put(key: string, value: ArrayBuffer, options: { httpMetadata: { contentType: string } }): Promise<unknown>;
  list?(options?: { prefix?: string; cursor?: string; limit?: number }): Promise<R2ListResult>;
}
export async function photoBucket(): Promise<PhotoBucket> {
  const { env } = await getCloudflareContext({ async: true });
  const bucket = (env as unknown as { YACHT_PHOTOS?: PhotoBucket }).YACHT_PHOTOS;
  if (!bucket) throw new Error('Yacht photo storage is not configured');
  return bucket;
}
export async function photoKey(identity: string): Promise<string> {
  const bytes = await crypto.subtle.digest('SHA-256', new TextEncoder().encode(identity));
  return Array.from(new Uint8Array(bytes), b => b.toString(16).padStart(2, '0')).join('');
}
export function savedPhotoUrl(key: string) { return `/api/yacht-image?id=${key}`; }

/** Below this, the file is a spacer or tracking pixel, not a listing photo. */
export const MIN_LISTING_PHOTO_BYTES = 2048;
/** A listing photo is at least this many pixels on both sides when we can tell. */
export const MIN_LISTING_PHOTO_EDGE = 200;

function u16(data: Uint8Array, offset: number, littleEndian = false): number {
  return new DataView(data.buffer, data.byteOffset, data.byteLength).getUint16(offset, littleEndian);
}
function u32(data: Uint8Array, offset: number, littleEndian = false): number {
  return new DataView(data.buffer, data.byteOffset, data.byteLength).getUint32(offset, littleEndian);
}

/**
 * Pixel size from the file header (JPEG SOF, PNG IHDR, GIF logical screen,
 * WebP VP8/VP8L/VP8X). Null when the format does not say.
 */
export function photoPixelSize(data: Uint8Array): { width: number; height: number } | null {
  if (data.length >= 24 && data[0] === 0x89 && data[1] === 0x50 && data[2] === 0x4e && data[3] === 0x47) {
    return { width: u32(data, 16), height: u32(data, 20) };
  }
  if (data.length >= 10 && data[0] === 0x47 && data[1] === 0x49 && data[2] === 0x46 && data[3] === 0x38) {
    return { width: u16(data, 6, true), height: u16(data, 8, true) };
  }
  if (data[0] === 0xff && data[1] === 0xd8) {
    for (let i = 2; i + 9 < data.length;) {
      if (data[i] !== 0xff) return null;
      const marker = data[i + 1];
      if (marker === 0xd8 || marker === 0xd9) { i += 2; continue; }
      const len = u16(data, i + 2);
      if (len < 2) return null;
      if (marker >= 0xc0 && marker <= 0xcf && marker !== 0xc4 && marker !== 0xc8 && marker !== 0xcc) {
        return { width: u16(data, i + 7), height: u16(data, i + 5) };
      }
      i += 2 + len;
    }
    return null;
  }
  if (data.length > 30 && String.fromCharCode(...data.slice(8, 12)) === "WEBP") {
    const kind = String.fromCharCode(...data.slice(12, 16));
    if (kind === "VP8 ") return { width: u16(data, 26, true) & 0x3fff, height: u16(data, 28, true) & 0x3fff };
    if (kind === "VP8L") {
      const n = u32(data, 21, true);
      return { width: (n & 0x3fff) + 1, height: ((n >> 14) & 0x3fff) + 1 };
    }
    if (kind === "VP8X") {
      return {
        width: 1 + (data[24] | (data[25] << 8) | (data[26] << 16)),
        height: 1 + (data[27] | (data[28] << 8) | (data[29] << 16)),
      };
    }
  }
  return null;
}

/**
 * A 2×2 GIF, a sub-2KB file, or any image under 200px on a side is not a
 * photo of the boat. Callers must not store it, and a copy already stored
 * must be treated as missing.
 */
export function isPlaceholderPhoto(data: Uint8Array): boolean {
  if (data.byteLength < MIN_LISTING_PHOTO_BYTES) return true;
  const size = photoPixelSize(data);
  return size !== null && (size.width < MIN_LISTING_PHOTO_EDGE || size.height < MIN_LISTING_PHOTO_EDGE);
}
export function isListingPhoto(url: string): boolean {
  return /^https?:\/\//i.test(url) && !/screenshot|firecrawl|unsplash|logo|favicon|placeholder|sprite|\/icon[/.]/i.test(url);
}
const LIMIT = 12 * 1024 * 1024;
export async function fetchPhoto(url: string, listing: string): Promise<{ bytes: ArrayBuffer; contentType: string }> {
  let current = url;
  for (let hop = 0; hop <= 4; hop++) {
    assertPublicHttpUrl(current);
    const parsed = new URL(current);
    const localAsset = ['grayyachts.com', 'www.grayyachts.com'].includes(parsed.hostname)
      && parsed.pathname.startsWith('/listings/');
    // Same-zone Worker fetches cannot reliably re-enter our asset route.
    const response = localAsset
      ? await (await getCloudflareContext({ async: true })).env.ASSETS.fetch(new Request(current))
      : await fetch(current, {
          redirect: 'manual', signal: AbortSignal.timeout(15_000),
          headers: { Referer: listing, 'User-Agent': 'Mozilla/5.0' },
        });
    if (response.status >= 300 && response.status < 400) {
      const location = response.headers.get('location');
      if (!location) throw new Error('Invalid photo redirect');
      current = new URL(location, current).href;
      continue;
    }
    if (!response.ok || !response.body) throw new Error(`Photo HTTP ${response.status}`);
    const declared = Number(response.headers.get('content-length'));
    if (declared > LIMIT) throw new Error('Photo too large');
    if (declared > 0 && declared < MIN_LISTING_PHOTO_BYTES) {
      await response.body.cancel();
      throw new Error('Photo is a placeholder');
    }
    const reader = response.body.getReader();
    const chunks: Uint8Array[] = [];
    let total = 0;
    while (true) {
      const { done, value } = await reader.read();
      if (done) break;
      total += value.length;
      if (total > LIMIT) { await reader.cancel(); throw new Error('Photo too large'); }
      chunks.push(value);
    }
    const data = new Uint8Array(total);
    let offset = 0;
    for (const chunk of chunks) { data.set(chunk, offset); offset += chunk.length; }
    const contentType = photoContentType(data);
    if (!contentType) throw new Error('Response is not a supported photo');
    if (isPlaceholderPhoto(data)) throw new Error('Photo is a placeholder');
    return { bytes: data.buffer, contentType };
  }
  throw new Error('Too many photo redirects');
}
/** Store once; later reads do not depend on the listing or its expiring CDN URL. */
export async function archivePhoto(bucket: PhotoBucket, key: string, source: string, listing: string) {
  const existing = await bucket.get(key);
  if (existing) {
    const prev = new Uint8Array(await existing.arrayBuffer());
    const type = existing.httpMetadata?.contentType ?? '';
    // A stored spacer must not block a later real photo of the same listing.
    if (type.startsWith('image/') && !isPlaceholderPhoto(prev)) return savedPhotoUrl(key);
  }
  if (!isListingPhoto(source)) throw new Error('Not a listing photo');
  const { bytes, contentType } = await fetchPhoto(source, listing);
  await bucket.put(key, bytes, { httpMetadata: { contentType } });
  return savedPhotoUrl(key);
}

export function photoContentType(data: Uint8Array): string | null {
  const prefix = new TextDecoder().decode(data.slice(0, 12));
  return data[0] === 0xff && data[1] === 0xd8 && data[2] === 0xff ? 'image/jpeg'
      : data[0] === 137 && prefix.slice(1, 4) === 'PNG' ? 'image/png'
      : prefix.startsWith('RIFF') && prefix.slice(8) === 'WEBP' ? 'image/webp'
      : prefix.startsWith('GIF8') ? 'image/gif' : prefix.slice(4, 8) === 'ftyp' && /avif|avis/.test(new TextDecoder().decode(data.slice(8, 32))) ? 'image/avif' : null;

}
