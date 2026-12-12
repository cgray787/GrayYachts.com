import { assertPublicHttpUrl, GENERIC_IMAGE_RE } from './scrape-shared';
import { blockedPage, expiredListingPage, loginWallPage } from './scrape-classify';
import {
  isGenericShareImage, repeatedOnNonListingPages, type SitePage,
} from './listing-share-image';

/** The page's title, or its opening text when there is no title tag. */
export function listingPageTitle(html: string): string {
  return /<title[^>]*>([\s\S]*?)<\/title>/i.exec(html)?.[1]
    ?? /^Title:\s*(.*)$/im.exec(html)?.[1] ?? html.slice(0, 180);
}

/**
 * No usable listing on this page — a bot check, a removed post, or a login
 * wall. All three mean "take no photo from here", which is all this module
 * needs; WHY the page was unusable is a different question, answered by
 * `classifyPageProblem` in scrape-classify, because a visitor told "the site
 * blocked us" about their own deleted Craigslist post has been told the wrong
 * thing. The name is kept — every caller means "is this page unusable".
 */
export function blockedListingPage(html: string): boolean {
  const title = listingPageTitle(html);
  return blockedPage(title) || expiredListingPage(title) || loginWallPage(title)
    || /cf-challenge|Target URL returned error/i.test(html);
}

export function normalizePhotoUrl(raw: string | null | undefined, listing: string): string | null {
  if (!raw) return null;
  try {
    const decoded = raw.replace(/&amp;|&#0*38;|&#x0*26;/gi, '&').trim();
    const url = new URL(decoded, listing);
    // Repair only our own known historical metadata error. Never fetch localhost.
    if (url.hostname === 'localhost' && ['grayyachts.com', 'www.grayyachts.com'].includes(new URL(listing).hostname)
      && url.pathname.startsWith('/listings/')) {
      url.hostname = 'grayyachts.com'; url.port = ''; url.protocol = 'https:';
    }
    assertPublicHttpUrl(url.href);
    if (GENERIC_IMAGE_RE.test(url.href) || isGenericShareImage(url.href)
      || /screenshot|firecrawl|unsplash/i.test(url.href)) return null;
    return url.href;
  } catch { return null; }
}

/**
 * Ordered candidates from the listing itself; never model-search or stock photos.
 *
 * `sitePages` are other pages of the same site (home, search, about). An
 * og:image or twitter:image that those pages also use is the site's share
 * card, so it is skipped and the next real listing photo is kept.
 */
export function photosFromHtml(html: string, listing: string, sitePages: readonly SitePage[] = []): string[] {
  if (blockedListingPage(html)) return [];
  const found: string[] = [];
  const add = (raw: unknown) => {
    if (typeof raw !== 'string') return;
    const url = normalizePhotoUrl(raw, listing);
    if (url && !found.includes(url)) found.push(url);
  };
  /** og:image / twitter:image only. A site-wide card must not hide the gallery photo behind it. */
  const addShare = (raw: string | undefined) => {
    if (!raw || isGenericShareImage(raw) || repeatedOnNonListingPages(raw, listing, sitePages)) return;
    add(raw);
  };
  for (const tag of html.match(/<meta\b[^>]*>/gi) ?? []) {
    if (/(?:property|name)=["'](?:og:image(?::secure_url)?|twitter:image(?::src)?)["']/i.test(tag))
      addShare(/content=["']([^"']+)["']/i.exec(tag)?.[1]);
  }
  const walk = (node: unknown, image = false) => {
    if (typeof node === 'string') { if (image) add(node); return; }
    if (Array.isArray(node)) { node.forEach(value => walk(value, image)); return; }
    if (!node || typeof node !== 'object') return;
    const obj = node as Record<string, unknown>;
    for (const [key, value] of Object.entries(obj)) {
      if (key === 'image' || key === 'photo' || key === 'contentUrl'
        || (key === 'url' && (image || obj['@type'] === 'ImageObject'))) walk(value, true);
      else if (typeof value === 'object') walk(value);
    }
  };
  for (const script of html.matchAll(/<script[^>]+application\/ld\+json[^>]*>([\s\S]*?)<\/script>/gi)) {
    try { walk(JSON.parse(script[1])); } catch { /* malformed metadata */ }
  }
  // Gallery images only; avoid unrelated navigation and recommendation thumbnails.
  for (const tag of html.match(/<img\b[^>]*>/gi) ?? []) {
    if (!/hero|gallery|listing|vessel|yacht|boat|carousel/i.test(tag)) continue;
    const source = /(?:data-src|data-original)=["']([^"']+)["']/i.exec(tag)?.[1]
      ?? /\bsrc=["']([^"']+)["']/i.exec(tag)?.[1];
    add(source);
  }
  return found.slice(0, 12);
}

const TRACKING_PARAM =
  /^(?:utm_.+|fbclid|gclid|gbraid|wbraid|msclkid|mc_cid|mc_eid|_ga|_gl|igshid|yclid|ttclid|twclid|li_fat_id|gad_source|gad_campaignid|srsltid|fb_action_ids|fb_action_types|fb_source|ref_src)$/i;

/**
 * One identity for a listing link: no www, no hash, no trailing slash, no
 * tracking params. www.grayyachts.com and grayyachts.com are the same boat,
 * and so are the two hosts of any other listing. Photo keys, the saved-capture
 * archive, compare dedupe, and the scrape cache all use this.
 */
export function canonicalListingUrl(raw: string): string {
  const url = new URL(raw);
  url.hash = '';
  if (url.hostname.toLowerCase().startsWith('www.')) {
    url.hostname = url.hostname.slice(4);
  }
  for (const key of [...url.searchParams.keys()]) {
    if (TRACKING_PARAM.test(key)) url.searchParams.delete(key);
  }
  url.pathname = url.pathname.replace(/\/$/, '') || '/';
  url.searchParams.sort();
  return url.href;
}
