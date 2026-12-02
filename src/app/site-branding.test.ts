import { describe, it, expect } from 'vitest';
import { readFileSync, readdirSync, statSync } from 'node:fs';
import { join } from 'node:path';

// SE-28: Connor no longer wants Jeff Brown Yachts anywhere on the site (2026-12-02, t271u).
// These guard against the co-branding leaking back into public marketing pages (including
// the Marine Tech product pages under (marketing)/marine-tech), SEO landing-page copy, the
// inquiry route, llms.txt, and the discovery-inventory/yacht-film components.

const BANNED: [RegExp, string][] = [
  [/Jeff Brown/, 'Jeff Brown'],
  [/jeffbrownyachts/i, 'jeffbrownyachts'],
  [/logo-jby/, 'logo-jby'],
  [/\bJBY\b/, 'JBY'],
];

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
  ];
  it.each(files)('%s is clean', (file) => {
    assertClean(file);
  });
});

describe('inquiry route sends to Gray Yachts, not Jeff Brown Yachts', () => {
  const route = readFileSync('src/app/api/inquiry/route.ts', 'utf8');

  it('hardcodes the Gray Yachts recipient address', () => {
    expect(route).toMatch(/const TO = "connor@grayyachts\.com";/);
  });
});
