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

const STEP_IDS = ['s-boat', 's-hours', 's-photos', 's-gate'];

describe('/sell form is 4 steps', () => {
  it('has exactly the four approved step screens, in order, plus the thank you screen', () => {
    const ids = [...html.matchAll(/<section class="screen[^"]*" id="([^"]+)"/g)].map(m => m[1]);
    expect(ids).toEqual([...STEP_IDS, 's-done']);
    expect(html).toContain("const STEPS = ['s-boat', 's-hours', 's-photos', 's-gate'];");
  });

  it('no longer has the intro screen, brand chips or the old question list', () => {
    for (const gone of ['id="s-intro"', 'id="s-quiz"', 'const QUESTIONS', 'class="chip', 'id="qChips"', 'Not sure']) {
      expect(html, `${gone} should be gone`).not.toContain(gone);
    }
  });

  it('step 1 asks for typed Brand, Model and Year, with Model labeled "Model"', () => {
    const s = sectionById('s-boat');
    expect(s).toContain('<label for="boatBrand">Brand</label>');
    expect(s).toContain('<label for="boatModel">Model</label>');
    expect(s).toMatch(/<label for="boatYear">Year <span class="optional">\(optional\)<\/span><\/label>/);
    expect(s).not.toContain('Make and model');
    // only the Continue submit button
    expect([...s.matchAll(/<button/g)]).toHaveLength(1);
  });

  it('step 2 is one typed engine hours box with a numeric keypad and no "Not sure"', () => {
    const s = sectionById('s-hours');
    expect([...s.matchAll(/<input/g)]).toHaveLength(1);
    expect(s).toContain('id="hoursInput" type="text" inputmode="numeric"');
    expect(s).toContain('<h2 class="q" id="hoursTitle" tabindex="-1">Engine hours</h2>');
    expect(s).toContain('About how many hours are on the engine?');
    expect(s).not.toMatch(/not sure/i);
    expect(s).not.toContain('orline');
  });

  it('step 3 has the exact approved photo line and can be skipped', () => {
    const s = sectionById('s-photos');
    expect(s).toContain('<span>Highly recommend uploading pictures to get accurate quotes and comps</span>');
    expect(s).toContain('id="photosSkip"');
    expect(s).toContain('Skip for now');
    expect(s).toContain('Up to 10 photos. Exterior, helm and salon help the most.');
  });

  it('step 4 keeps name, email, phone, optional location and the SMS consent, and drops listing link and FAQ box', () => {
    const s = sectionById('s-gate');
    const ids = ['f-name', 'f-email', 'f-phone', 'f-location', 'f-sms'];
    let last = -1;
    for (const id of ids) {
      const i = s.indexOf(`id="${id}"`);
      expect(i, `${id} missing`).toBeGreaterThan(-1);
      expect(i, `${id} out of order`).toBeGreaterThan(last);
      last = i;
    }
    expect(s).toContain('<input id="sms-opt-in" type="checkbox">');
    expect(s).toContain(
      'Text me about my valuation and next steps with Gray Yachts. Optional. Message frequency varies; message and data rates may apply. Reply STOP to opt out or HELP for help. Consent is not required to use this service.',
    );
    expect(s).toContain('Gray Yachts will contact you by email or phone about your valuation. Text messages are optional above. No obligation.');
    for (const gone of ['existing_listing_url', 'faq_question', 'faq-consent', 'f-photos', 'id="drop"']) {
      expect(s, `${gone} should be gone from contact`).not.toContain(gone);
    }
    expect(html).toContain("sms_opt_in:$('sms-opt-in').checked, sms_consent_version:'valuation-inquiry-sms-2026-10-18',");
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
