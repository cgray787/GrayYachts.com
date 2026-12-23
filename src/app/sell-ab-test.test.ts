import { describe, it, expect } from 'vitest';
import { readFileSync } from 'node:fs';
import { parseView } from './api/ab-view/route';

const html = readFileSync('public/sell.html', 'utf8');

describe('/sell headline A/B test (sell_hero_1)', () => {
  it('keeps the control headline in the static markup', () => {
    expect(html).toContain('<h1 class="lead" id="heroLead"><b>Sell Your Yacht</b>');
  });
  it('defines variant b and a preview override', () => {
    expect(html).toContain('What\\u2019s Your Yacht Worth?');
    expect(html).toContain('A real valuation from Connor\\u00a0Gray');
    expect(html).toContain("get('ab')");
  });
  it('tags leads with the variant and counts views', () => {
    expect(html).toContain('attribution.ab_sell_hero = window.GY_AB_SELL_HERO');
    expect(html).toContain("fetch('/api/ab-view'");
  });
  it('never says free', () => {
    const hero = html.slice(html.indexOf('id="heroLead"'), html.indexOf('</script>', html.indexOf('id="heroLead"')));
    expect(hero.toLowerCase()).not.toContain('free');
  });
});

describe('ab-view payload validation', () => {
  it('accepts a known test and variant', () => {
    expect(parseView({ test: 'sell_hero_1', variant: 'b', paid: true })).toEqual({ test: 'sell_hero_1', variant: 'b', paid: true });
  });
  it('rejects unknown tests, variants and junk', () => {
    expect(parseView({ test: 'x', variant: 'a' })).toBeNull();
    expect(parseView({ test: 'sell_hero_1', variant: 'c' })).toBeNull();
    expect(parseView(null)).toBeNull();
    expect(parseView({ test: 'sell_hero_1', variant: 'a', paid: 'yes' })).toEqual({ test: 'sell_hero_1', variant: 'a', paid: false });
  });
});
