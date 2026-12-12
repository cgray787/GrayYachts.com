import { archivePhoto, isPlaceholderPhoto, photoKey, savedPhotoUrl, type PhotoBucket } from './yacht-photo-store';
import { canonicalListingUrl, normalizePhotoUrl } from './yacht-photo-candidates';
import { heroImageFor } from './scrape-providers';

export type ResolveOptions = {
  /** Run the provider chain (direct fetch, Jina, Firecrawl) when no candidate works. */
  discover?: boolean;
  /**
   * Store the photo under the listing's canonical key, which is what every
   * later visitor reads. Only photos the server derived itself may be indexed:
   * a caller-supplied `source` must never claim a listing for everyone, so
   * `/api/yacht-image` resolves those with `index: false` and the bytes land in
   * a separate namespace that is never promoted to canonical.
   */
  index?: boolean;
  /**
   * Extra sources used ONLY to look up photo bytes this server archived
   * earlier under the historical `listing + "\n" + source` key. They are
   * never fetched, so an untrusted `source` can still find a card's existing
   * photo without being able to introduce a new one.
   */
  legacySources?: (string | null | undefined)[];
};

/** Keys for caller-supplied sources. Never read back as the listing's photo. */
const UNINDEXED_PREFIX = 'caller-source:';
/** Keys remembering that a listing has no findable photo. */
const MISSING_PREFIX = 'no-photo:';
/** How long a "no photo found" answer suppresses another provider lookup. */
export const PHOTO_MISSING_TTL_MS = 15 * 60_000;

type StoredObject = NonNullable<Awaited<ReturnType<PhotoBucket['get']>>>;

/** Bytes of a stored listing photo, or null when the object is missing or a placeholder. */
async function realPhotoBytes(saved: StoredObject | null): Promise<{ bytes: ArrayBuffer; contentType: string } | null> {
  if (!saved) return null;
  const contentType = saved.httpMetadata?.contentType ?? '';
  if (!contentType.startsWith('image/')) return null;
  const bytes = await saved.arrayBuffer();
  if (isPlaceholderPhoto(new Uint8Array(bytes))) return null;
  return { bytes, contentType };
}

/** One identity for imports, legacy cards and repairs. Old object IDs remain readable. */
export async function resolveYachtPhoto(bucket: PhotoBucket, listing: string, sources: (string | null | undefined)[] = [], options: boolean | ResolveOptions = true): Promise<string | null> {
  const { discover = true, index = true, legacySources = [] } = typeof options === 'boolean' ? { discover: options } : options;
  const key = await photoKey(canonicalListingUrl(listing));
  if (await realPhotoBytes(await bucket.get(key))) return savedPhotoUrl(key);
  const candidates = [...new Set(sources.map(s => normalizePhotoUrl(s, listing)).filter((s): s is string => !!s))];
  const legacyKeys = new Map<string, boolean>([[await photoKey(listing), true]]);
  const addLegacy = async (source: string | null | undefined, trusted: boolean) => {
    if (!source) return;
    const legacyKey = await photoKey(listing + '\n' + source);
    if (!legacyKeys.get(legacyKey)) legacyKeys.set(legacyKey, trusted);
  };
  for (const source of [...sources, ...candidates]) await addLegacy(source, true);
  for (const source of legacySources) {
    await addLegacy(source, false);
    await addLegacy(normalizePhotoUrl(source, listing), false);
  }
  for (const [legacyKey, trusted] of legacyKeys) {
    if (legacyKey === key) continue;
    const saved = await realPhotoBytes(await bucket.get(legacyKey));
    if (saved) {
      // Serve in place rather than promoting to the canonical key: copying
      // bytes found via caller input would make it the listing's photo for
      // every visitor. A stored spacer is not a photo, so keep looking.
      if (!index || !trusted) return savedPhotoUrl(legacyKey);
      await bucket.put(key, saved.bytes, { httpMetadata: { contentType: saved.contentType } });
      return savedPhotoUrl(key);
    }
  }
  const tried = new Set<string>();
  let stored: string | null = null;
  const accept = async (raw: string) => {
    const candidate = normalizePhotoUrl(raw, listing);
    if (!candidate || tried.has(candidate) || tried.size >= 12) return false;
    tried.add(candidate);
    const target = index ? key : await photoKey(UNINDEXED_PREFIX + canonicalListingUrl(listing) + '\n' + candidate);
    const legacy = await realPhotoBytes(await bucket.get(await photoKey(listing + '\n' + candidate)));
    if (legacy) {
      await bucket.put(target, legacy.bytes, { httpMetadata: { contentType: legacy.contentType } });
      stored = target;
      return true;
    }
    try { await archivePhoto(bucket, target, candidate, listing); stored = target; return true; }
    catch { return false; }
  };
  for (const candidate of candidates) if (await accept(candidate)) return savedPhotoUrl(stored!);
  if (discover && await heroImageFor(listing, { accept })) return savedPhotoUrl(stored!);
  return null;
}

/**
 * The listing's already-saved photo, or null. A plain storage read, so the
 * image proxy can answer the common case without spending quota on it.
 */
export async function savedListingPhoto(bucket: PhotoBucket, listing: string): Promise<string | null> {
  const key = await photoKey(canonicalListingUrl(listing));
  return await realPhotoBytes(await bucket.get(key)) ? savedPhotoUrl(key) : null;
}

/**
 * Photo hosts a listing site is known to serve its own images from, keyed by
 * the listing's registrable domain. Sources on the listing's own domain are
 * accepted without an entry here; this is only for sites whose photos live
 * elsewhere. An entry starting with "." matches any host under that suffix.
 */
const BOATS_GROUP_PHOTOS = ['.boatsgroup.com', 'images.boats.com', 'images.boattrader.com', 'images.yachtworld.com', 'multimedia.yachtworld.com'];
const LISTING_PHOTO_HOSTS: Record<string, string[]> = {
  'boats.com': BOATS_GROUP_PHOTOS,
  'boattrader.com': BOATS_GROUP_PHOTOS,
  'yachtworld.com': BOATS_GROUP_PHOTOS,
  'facebook.com': ['.fbcdn.net'],
};

const MULTI_PART_TLD_RE = /\.(co|com|net|org|gov|ac|edu)\.[a-z]{2}$/;
function registrableDomain(hostname: string): string {
  const host = hostname.toLowerCase().replace(/\.$/, '');
  return host.split('.').slice(MULTI_PART_TLD_RE.test(host) ? -3 : -2).join('.');
}

/**
 * Normalize a caller-supplied `source` only if the listing site could
 * plausibly have served it, so a visitor cannot point a listing at an
 * arbitrary image. Returns null when the source must be ignored and the
 * photo resolved from the listing instead.
 */
export function trustedPhotoSource(source: string | null | undefined, listing: string): string | null {
  const candidate = normalizePhotoUrl(source, listing);
  if (!candidate) return null;
  try {
    const photoHost = new URL(candidate).hostname.toLowerCase();
    const listingDomain = registrableDomain(new URL(listing).hostname);
    if (registrableDomain(photoHost) === listingDomain) return candidate;
    const allowed = LISTING_PHOTO_HOSTS[listingDomain] ?? [];
    return allowed.some(host => host.startsWith('.') ? photoHost.endsWith(host) : photoHost === host) ? candidate : null;
  } catch { return null; }
}

/**
 * True when a recent lookup already failed for this listing. Cards without a
 * photo re-request on every page view, and each miss would otherwise re-run
 * the paid provider chain.
 */
export async function photoMissingRecently(bucket: PhotoBucket, listing: string, now = Date.now()): Promise<boolean> {
  const saved = await bucket.get(await photoKey(MISSING_PREFIX + canonicalListingUrl(listing)));
  if (!saved) return false;
  const at = Number(new TextDecoder().decode(new Uint8Array(await saved.arrayBuffer())));
  return Number.isFinite(at) && now - at < PHOTO_MISSING_TTL_MS;
}

export async function rememberPhotoMissing(bucket: PhotoBucket, listing: string, now = Date.now()): Promise<void> {
  const bytes = new Uint8Array(new TextEncoder().encode(String(now)));
  // Not an image: the id path refuses to serve it (src/app/api/yacht-image/route.ts).
  await bucket.put(await photoKey(MISSING_PREFIX + canonicalListingUrl(listing)), bytes.buffer, { httpMetadata: { contentType: 'application/x-gy-no-photo' } });
}
