import { describe, it, expect } from 'vitest';
import { readFileSync, readdirSync, statSync } from 'node:fs';
import { join } from 'node:path';

// SE-28: Connor no longer wants Jeff Brown Yachts anywhere on the site (2026-12-02, t271u).
// These guard against the co-branding leaking back into public marketing pages (including
// the Marine Tech product pages under (marketing)/marine-tech), SEO landing-page copy, the
// inquiry route, llms.txt, and the discovery-inventory/yacht-film/campaign yacht components.
// They also cover display fields that render into public HTML from SEO JSON.

const BANNED: [RegExp, string][] = [
  [/Jeff Brown/, 'Jeff Brown'],
  [/jeffbrownyachts/i, 'jeffbrownyachts'],
  [/logo-jby/, 'logo-jby'],
  [/\bJBY\b/, 'JBY'],
];

const JBY_URL = /jeffbrownyachts|jeff-brown-yachts/i;

function collectFiles(dir: string, files: string[] = []) {
  for (const entry of readdirSync(dir)) {
    const full = join(dir, entry);
    const stat = statSync(full);
    if (stat.isDirectory()) collectFiles(full, files);
    else if (/\.tsx?$/.test(entry)) files.push(full);
  }
  return files;
}

function assertClean(path: string) {
  const content = readFileSync(path, 'utf8');
  for (const [pattern, label] of BANNED) {
    expect(content, `${path} contains banned string "${label}"`).not.toMatch(pattern);
  }
}

describe('public marketing pages have no Jeff Brown Yachts co-branding', () => {
  const files = collectFiles('src/app/(marketing)');
  it.each(files)('%s is clean', (file) => {
    assertClean(file);
  });
});

describe('other customer-facing surfaces have no Jeff Brown Yachts co-branding', () => {
  const files = [
    'src/lib/landing-pages.ts',
    'src/app/api/inquiry/route.ts',
    'src/app/llms.txt/route.ts',
    'src/components/marketing/discovery-inventory.tsx',
    'src/components/marketing/yacht-film.tsx',
    'src/components/marketing/campaign-yacht-page.tsx',
  ];
  it.each(files)('%s is clean', (file) => {
    assertClean(file);
  });
});

describe('inquiry route sends to Gray Yachts, not Jeff Brown Yachts', () => {
  const route = readFileSync('src/app/api/inquiry/route.ts', 'utf8');
  const mailer = readFileSync('src/lib/gmail-send.ts', 'utf8');

  // The recipient moved out of this route when internal alerts went to Gmail:
  // the mailer pins it for every caller, so the guard now checks it there.
  it('sends through the shared owner mailer rather than naming its own recipient', () => {
    expect(route).toMatch(/sendOwnerMail\(/);
    expect(route).not.toMatch(/to:\s*\[/);
  });

  it('hardcodes the Gray Yachts recipient address in the mailer', () => {
    expect(mailer).toMatch(/export const OWNER_ADDRESS = "connor@grayyachts\.com";/);
  });
});

describe('public pages do not emit Jeff Brown Yachts hrefs or listing URLs', () => {
  it('brands page links to manufacturer sourceUrl, not jbySource', () => {
    const page = readFileSync('src/app/(marketing)/brands/page.tsx', 'utf8');
    expect(page).not.toMatch(/jbySource/);
    expect(page).toMatch(/href=\{b\.sourceUrl\}/);
    expect(page).not.toMatch(/jeff-brown-yachts-wrightsville/);
  });

  it('discovery inventory does not render the JBY inventory snapshot', () => {
    const src = readFileSync('src/components/marketing/discovery-inventory.tsx', 'utf8');
    expect(src).not.toMatch(/jby-inventory/);
    expect(src).not.toMatch(/inventory\.source/);
    expect(src).not.toMatch(/y\.url/);
    expect(src).not.toMatch(/y\.image/);
    expect(src).toMatch(/href="\/fleet"/);
  });

  it('campaign yacht pages ask Connor instead of linking a third-party listing URL', () => {
    const src = readFileSync('src/components/marketing/campaign-yacht-page.tsx', 'utf8');
    expect(src).not.toMatch(/href=\{yacht\.source\}/);
    expect(src).toMatch(/href="#contact-connor"/);
  });
});

describe('rendered SEO display fields have no Jeff Brown Yachts co-branding', () => {
  it('brand sourceUrl values used on /brands are official manufacturer URLs', () => {
    const brands = JSON.parse(readFileSync('content/seo/brands.json', 'utf8')) as Array<{
      id: string;
      sourceUrl?: string;
    }>;
    for (const brand of brands) {
      expect(brand.sourceUrl, `${brand.id} sourceUrl`).toBeTruthy();
      expect(brand.sourceUrl, `${brand.id} sourceUrl`).not.toMatch(JBY_URL);
    }
  });

  it('brand-image credits and sources rendered on /brands are clean', () => {
    const images = JSON.parse(readFileSync('content/seo/brand-images.json', 'utf8')) as Record<
      string,
      { credit?: string; source?: string }
    >;
    for (const [id, photo] of Object.entries(images)) {
      const blob = `${photo.credit ?? ''} ${photo.source ?? ''}`;
      for (const [pattern, label] of BANNED) {
        expect(blob, `${id} ${label}`).not.toMatch(pattern);
      }
    }
  });

  it('article anchors, disclosures, and hero credits that render publicly are clean', () => {
    const articles = JSON.parse(readFileSync('content/seo/articles.json', 'utf8')) as Array<{
      slug?: string;
      disclosures?: string[];
      internalLinks?: Array<{ anchor?: string }>;
    }>;
    for (const article of articles) {
      const parts = [
        ...(article.disclosures ?? []),
        ...(article.internalLinks ?? []).map((link) => link.anchor ?? ''),
      ];
      for (const part of parts) {
        for (const [pattern, label] of BANNED) {
          expect(part, `${article.slug ?? 'article'} ${label}`).not.toMatch(pattern);
        }
      }
    }

    const articleImages = JSON.parse(readFileSync('content/seo/article-images.json', 'utf8')) as Record<
      string,
      { credit?: string; source?: string }
    >;
    for (const [id, photo] of Object.entries(articleImages)) {
      const blob = `${photo.credit ?? ''} ${photo.source ?? ''}`;
      for (const [pattern, label] of BANNED) {
        expect(blob, `${id} ${label}`).not.toMatch(pattern);
      }
    }
  });
});

describe('wrangler.jsonc newsletter review recipient has no Jeff Brown Yachts co-branding', () => {
  const wranglerConfig = readFileSync('wrangler.jsonc', 'utf8');

  it('sends newsletter review emails to connor@grayyachts.com', () => {
    expect(wranglerConfig).toMatch(/"NEWSLETTER_REVIEW_TO":\s*"connor@grayyachts\.com"/);
  });

  it('contains no jeffbrownyachts.com references', () => {
    expect(wranglerConfig).not.toMatch(JBY_URL);
  });
});

describe('campaign yacht data that serializes into public /yachts/[slug] HTML is clean', () => {
  it('exported campaign yacht objects contain no Jeff Brown Yachts URLs or copy', async () => {
    const { campaignYachts } = await import('@/lib/campaign-yachts');
    const blob = JSON.stringify(campaignYachts);
    for (const [pattern, label] of BANNED) {
      expect(blob, `campaignYachts ${label}`).not.toMatch(pattern);
    }
  });
});
