import { buildPriceGoal } from '@/lib/price-goal';
import { SMS_CONSENT_VERSION } from '@/lib/lead-consent';
import { describe, it, expect } from 'vitest';
import { readFileSync } from 'node:fs';

// SE-199: the /sell quiz is now a 4 step form (Your boat, Engine hours,
// Photos, contact). These guard the page saying 4 steps, the dropped
// questions and fields staying gone, and the payload keys the
// /api/valuation route reads still being sent.

const html = readFileSync('public/sell.html', 'utf8');
const routeSrc = readFileSync('src/app/api/valuation/route.ts', 'utf8');
const home = readFileSync('src/app/(marketing)/home-page.tsx', 'utf8');
const landing = readFileSync('src/lib/landing-pages.ts', 'utf8');

function extractArrayLiteral(src: string, marker: string): string {
  const markerIdx = src.indexOf(marker);
  if (markerIdx === -1) throw new Error(`"${marker}" not found`);
  const start = src.indexOf('[', markerIdx);
  let depth = 0, i = start;
  for (; i < src.length; i++) {
    if (src[i] === '[') depth++;
    else if (src[i] === ']') { depth--; if (depth === 0) { i++; break; } }
  }
  return src.slice(start, i);
}

function sectionById(id: string): string {
  const idx = html.indexOf(`id="${id}"`);
  expect(idx, `#${id} not found`).toBeGreaterThan(-1);
  const tagStart = html.lastIndexOf('<section', idx);
  const end = html.indexOf('</section>', idx);
  return html.slice(tagStart, end);
}

const ORDER: readonly [string, string][] = new Function(
  `return (${extractArrayLiteral(routeSrc, 'const ORDER = [')})`,
)();

const STEP_IDS = ['s-boat', 's-price', 's-when', 's-hours', 's-photos', 's-gate'];
const choices = (id: string) => [...sectionById(id).matchAll(/data-v="([^"]+)"/g)].map(m => m[1]);

describe('/sell form is 4 steps', () => {
  it('has exactly the approved screens, in order, counted as four steps', () => {
    const ids = [...html.matchAll(/<section class="screen[^"]*" id="([^"]+)"/g)].map(m => m[1]);
    expect(ids).toEqual([...STEP_IDS, 's-done']);
    expect(html).toContain(`const STEPS = [${STEP_IDS.map(i => `'${i}'`).join(', ')}];`);
    expect(html).toContain('const STEP_NO = [1, 2, 2, 2, 3, 4];');
  });

  it('has a Back button on every screen', () => {
    for (const id of [...STEP_IDS, 's-done']) expect(sectionById(id), id).toMatch(/class="back on"/);
  });

  it('no longer has the intro screen, brand chips or the old question list', () => {
    for (const gone of ['id="s-intro"', 'id="s-quiz"', 'const QUESTIONS', 'class="chip', 'id="qChips"', 'listing_status']) {
      expect(html, `${gone} should be gone`).not.toContain(gone);
    }
  });

  it('the logo links to the home page on the first view and on every step', () => {
    for (const cls of ['home-link', 'logo']) {
      expect(html, cls).toMatch(new RegExp(`<a class="${cls}" href="/" aria-label="Gray Yachts home"[^>]*>\\s*<img [^>]*alt=""`));
      expect(html, cls).toMatch(new RegExp(`\\.${cls}:focus-visible\\{outline:2px solid`));
    }
  });

  it('step 1 has only make and model typed, and the year picked', () => {
    const s = sectionById('s-boat');
    expect(s).toContain('<label for="boatBrand">Make</label>');
    expect(s).toContain('<label for="boatModel">Model</label>');
    expect([...s.matchAll(/<input/g)]).toHaveLength(2);
    expect(s).toContain('<select id="boatYear">');
  });

  it('step 2 is one tap per question, with the ranges Connor chose', () => {
    expect(choices('s-price')).toEqual(['$50,000 to $100,000', '$100,000 to $250,000', '$250,000 to $500,000', '$500,000 to $1 million', 'Over $1 million', 'Not sure yet']);
    expect(choices('s-hours')).toEqual(['Under 500', '500 to 2,000', '2,000 to 5,000', '5,000 to 10,000', 'Not sure']);
    expect(choices('s-when')).toHaveLength(5);
  });

  it('every price choice is one the server stores', () => {
    for (const price_goal of choices('s-price')) expect(buildPriceGoal({ price_goal }), price_goal).not.toBeNull();
  });

  it('step 3 has the exact approved photo line and can be skipped', () => {
    const s = sectionById('s-photos');
    expect(s).toContain('Highly recommend for actual pricing');
    expect(s).toContain('id="photosSkip"');
    expect(s).toContain('Skip for now');
    expect(s).toContain('Up to 10 photos. Exterior, helm and salon help the most.');
  });

  it('step 4 keeps the contact fields, the promise, and states the consent under Send with no checkbox', () => {
    const s = sectionById('s-gate');
    const ids = ['gateTitle', 'promise', 'summary', 'f-name', 'f-email', 'f-phone', 'f-location', 'submit', 'consent'];
    let last = -1;
    for (const id of ids) {
      const i = s.indexOf(`id="${id}"`);
      expect(i, `${id} missing`).toBeGreaterThan(-1);
      expect(i, `${id} out of order`).toBeGreaterThan(last);
      last = i;
    }
    expect(s).not.toContain('type="checkbox"');
    expect(html.split('We promise not to spam you or add you to an endless newsletter.')).toHaveLength(2);
    expect(s).toContain('By tapping Send My Valuation, you give Gray Yachts consent to text, call and email you about your valuation and selling your boat. Message frequency varies. Message and data rates may apply. Reply STOP to opt out or HELP for help. Consent is not a condition of any purchase.');
    for (const gone of ['existing_listing_url', 'faq_question', 'faq-consent', 'f-photos', 'id="drop"']) {
      expect(s, `${gone} should be gone from contact`).not.toContain(gone);
    }
    expect(html).toContain(`sms_opt_in:true, sms_consent_version:'${SMS_CONSENT_VERSION}',`);
  });

  it('the thank you page asks for the reply and shows no price', () => {
    const s = sectionById('s-done');
    expect(s).toContain('Someone will be in contact shortly!');
    expect(html).toContain('<b>Reply "yes"</b> so I know it');
    expect(s).not.toMatch(/\$\d/);
  });

  it('sends every answer key the route lists that the new form still collects, plus the ad tags', () => {
    const orderKeys = ORDER.map(([k]) => k);
    for (const k of ['brand', 'year_make_model', 'location', 'engine_hours']) expect(orderKeys).toContain(k);
    expect(html).toContain('name, email, phone, ...answers, ...attribution, submitted_at');
    expect(html).toContain('photos: shots.map(sh => ({ filename: sh.filename, content: sh.b64 }))');
  });

  it('no longer claims 7 questions or 60 seconds anywhere sellers or search engines read', () => {
    for (const [name, src] of [['sell.html', html], ['home-page.tsx', home], ['landing-pages.ts', landing]] as const) {
      expect(src, name).not.toMatch(/\d+\s+quick questions|seven quick questions|60 seconds|about a minute/i);
    }
    expect(html).toContain('Tell me about your boat in 4 short steps');
    expect(html).toContain('<span><i>✓</i>4 short steps</span>');
  });

  it('promises no instant comps PDF and no market comp PDF', () => {
    const visible = html.replace(/<!--[\s\S]*?-->/g, '').replace(/\/\*[\s\S]*?\*\//g, '');
    expect(visible).not.toMatch(/instant|market comp PDF/i);
  });

  it('keeps the Google Ads conversion id intact, inside reportAcceptedValuation, exactly once', () => {
    const tag = 'AW-18507545875/g7QOCIjdrZ4dEJP6ivlE';
    const occurrences = html.split(tag).length - 1;
    expect(occurrences).toBe(1);

    const idx = html.indexOf(tag);
    const before = html.slice(Math.max(0, idx - 400), idx);
    expect(before).toContain('function reportAcceptedValuation');
  });

  it('the contact screen still exposes the required element ids', () => {
    for (const id of ['fname', 'email', 'phone', 'submit', 'location', 'hp']) {
      expect(html).toMatch(new RegExp(`id=["']${id}["']`));
    }
  });

  it('every step heading can take focus, and inputs are at least 16px so iPhone does not zoom', () => {
    for (const id of ['boatTitle', 'hoursTitle', 'photosTitle', 'gateTitle', 'doneTitle']) {
      expect(html).toMatch(new RegExp(`<h2 class="q(?: ph-no-capture)?" id="${id}" tabindex="-1"`));
    }
    expect(html).toMatch(/#quizWrap input\[type=text\][^}]*font-size:18px/);
  });

  it('has no Jeff Brown Yachts / JBY references', () => {
    expect(html).not.toMatch(/jeff brown|jby/i);
  });

  it('step screens sellers read have no dashes in their visible text', () => {
    const start = html.indexOf('<div id="quizWrap">');
    const end = html.indexOf('<!-- ══════════ HOW TO USE');
    const text = html.slice(start, end)
      .replace(/<!--[\s\S]*?-->/g, '')
      .replace(/<svg[\s\S]*?<\/svg>/g, '')
      .replace(/<[^>]+>/g, ' ');
    expect(text).not.toMatch(/[-\u2013\u2014]/);
  });
});
