import { describe, it, expect } from 'vitest';
import { readFileSync } from 'node:fs';

// SE-27: Connor dropped Jeff Brown Yachts co-branding (2026-11-23, t271u).
// These guard against the leak returning to the live /sell funnel or privacy page.

describe('/sell page is Gray Yachts only (no Jeff Brown Yachts co-branding)', () => {
  const html = readFileSync('public/sell.html', 'utf8');

  it('does not reference Jeff Brown Yachts in any form', () => {
    expect(html).not.toContain('Jeff Brown');
    expect(html.toLowerCase()).not.toContain('jeffbrownyachts');
    expect(html).not.toContain('logo-jby');
    expect(html).not.toContain('JBY-backed');
    expect(html).not.toMatch(/\bJBY\b/);
  });

  it('still carries the Gray Yachts mark', () => {
    expect(html).toContain('logo-gy.png');
    expect(html).toContain('Gray Yachts');
  });
});

describe('privacy page does not mention Jeff Brown Yachts', () => {
  const page = readFileSync('src/app/(marketing)/privacy/page.tsx', 'utf8');

  it('has no Jeff Brown Yachts affiliation language', () => {
    expect(page).not.toContain('Jeff Brown');
    expect(page.toLowerCase()).not.toContain('jeffbrownyachts');
  });

  it('keeps the rest of the service providers paragraph intact', () => {
    expect(page).toContain('Cloudflare hosts the website');
    expect(page).toContain('Supabase stores inquries');
  });
});
