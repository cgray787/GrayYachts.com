import { describe, it, expect } from 'vitest';
import { readFileSync } from 'node:fs';
import vm from 'node:vm';
import sitemap from './sitemap';
import { buildPriceGoal, PRICE_BANDS } from '@/lib/price-goal';

const html = readFileSync('public/sell-preview.html', 'utf8');
const head = html.slice(0, html.indexOf('</head>'));
const sell = readFileSync('public/sell.html', 'utf8');
const nav = readFileSync('src/components/marketing/navbar.tsx', 'utf8');

function arrayAfter(marker: string): string[] {
  const at = html.indexOf(marker);
  expect(at).toBeGreaterThan(-1);
  const start = html.indexOf('[', at);
  let depth = 0;
  let i = start;
  for (; i < html.length; i++) {
    if (html[i] === '[') depth++;
    else if (html[i] === ']') {
      depth--;
      if (depth === 0) { i++; break; }
    }
  }
  return vm.runInNewContext(`(${html.slice(start, i)})`);
}

describe('/sell-preview', () => {
  it('is noindex and is not a Next.js page that would inherit the Ads tag', () => {
    expect(head).toContain('<meta name="robots" content="noindex, nofollow">');
    expect(html).toContain('[hidden]{display:none !important}');
    expect(head).not.toContain('<script async src="/gymeasure/"></script>');
    expect(head).not.toContain("gtag('config'");
    expect(head).not.toContain('fbq(');
    expect(head).not.toContain('Design mock');
  });

  it('does not fire Google Ads or Meta unless the file is served at /sell', () => {
    expect(html).toContain("return path === '/sell'");
    const report = html.slice(html.indexOf('function reportAcceptedValuation'));
    expect(report.startsWith('function reportAcceptedValuation(){\n  if(!adsEnabled()')).toBe(true);
    const pixel = html.slice(html.indexOf('function pixel'));
    expect(pixel.startsWith('function pixel(ev, p){\n  if(!adsEnabled()')).toBe(true);
    expect(html).not.toContain('TRACK_ADS=true');
    expect(html).not.toMatch(/[?&]ads=/);
  });

  it('posts the live valuation payload and builds year_make_model from brand, model and year', () => {
    expect(html).toContain("LEAD_ENDPOINT: '/api/valuation'");
    expect(html).toContain("method:'POST'");
    expect(html).toContain('function ymm(){ return [A.year, A.brand, A.model].filter(Boolean).join(\' \'); }');
    for (const key of [
      'intent', 'timeframe', 'length', 'brand', 'year_make_model', 'engine_hours',
      'condition', 'price_goal', 'price_goal_kind', 'price_goal_amount',
      'location', 'existing_listing_url', 'sms_opt_in', 'sms_consent_version',
      'faq_question', 'faq_consent', 'faq_consent_version', 'photos',
    ]) {
      expect(html).toContain(key);
    }
    expect(html).toContain("sms_consent_version:'valuation-inquiry-sms-2026-10-18'");
    expect(html).toContain("faq_consent_version:'faq-question-2026-12-09'");
  });

  it('asks one question per screen, with free-text brand and the approved bands', () => {
    expect(html).toContain('Get my valuation');
    expect(html).toContain("type:'brand'");
    expect(html).not.toContain('Grand Banks');
    expect(html).toContain('btn.disabled = !inp.value.trim()');

    const prices = arrayAfter("key:'price_goal'");
    expect(prices).toEqual([
      'Under $25,000',
      '$25,000 – $50,000',
      '$50,000 – $100,000',
      '$100,000 – $200,000',
      '$200,000 and up',
    ]);
    for (const band of prices) {
      expect(PRICE_BANDS).toContain(band);
      expect(buildPriceGoal({
        price_goal: band,
        price_goal_kind: 'band',
        submitted_at: '2026-12-15T00:00:00.000Z',
      })?.price_goal).toMatchObject({ answer: band, kind: 'band', amount: null });
    }

    expect(arrayAfter("key:'length'")).toEqual([
      "Under 20'", "20 – 25'", "26 – 30'", "31 – 35'", "36 – 40'", "Over 40'",
    ]);
    expect(arrayAfter("key:'engine_hours'")).toEqual([
      'Under 500', '500 – 1,000', '1,000 – 2,000', '2,000 – 3,500', 'Over 3,500', 'Not sure',
    ]);
  });

  it('stays out of the sitemap and the navigation, and does not replace /sell', () => {
    const urls = sitemap().map(s => s.url);
    expect(urls.some(u => u.includes('sell-preview'))).toBe(false);
    expect(urls).toContain('https://grayyachts.com/sell');
    expect(nav).not.toContain('sell-preview');
    expect(sell).toContain('<script async src="/gymeasure/"></script>');
    expect(sell).not.toContain('sell-preview');
    expect(sell).toContain("key:'price_goal'");
  });
});
