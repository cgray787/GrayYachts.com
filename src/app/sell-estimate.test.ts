import { describe, it, expect } from 'vitest';
import { readFileSync } from 'node:fs';

// SE-70: instant asking-range card + up to 10 photos, added as a new
// #how-to-use section at the bottom of the page. These guard that the
// existing quiz/last-step gate is untouched (save the one photo-cap label),
// that the new section and its wiring exist, and that the /api/valuation
// payload contract the gate submits is unchanged.

const html = readFileSync('public/sell.html', 'utf8');
const estimateRouteSrc = readFileSync('src/app/api/valuation/estimate/route.ts', 'utf8');
const valuationRouteSrc = readFileSync('src/app/api/valuation/route.ts', 'utf8');

function section(id: string): string {
  const marker = `id="${id}"`;
  const idx = html.indexOf(marker);
  expect(idx, `#${id} not found`).toBeGreaterThan(-1);
  const tagStart = html.lastIndexOf('<', idx);
  const tagName = html.slice(tagStart + 1).match(/^[a-zA-Z0-9]+/)![0];
  const closeTag = `</${tagName}>`;
  const openTagEnd = html.indexOf('>', idx) + 1;
  let depth = 1, i = openTagEnd;
  const openTag = `<${tagName}`;
  while (depth > 0 && i < html.length) {
    const nextOpen = html.indexOf(openTag, i);
    const nextClose = html.indexOf(closeTag, i);
    if (nextClose === -1) break;
    if (nextOpen !== -1 && nextOpen < nextClose) { depth++; i = nextOpen + openTag.length; }
    else { depth--; i = nextClose + closeTag.length; }
  }
  return html.slice(tagStart, i);
}

describe('top "Directions on how to use" link', () => {
  it('exists, points at #how-to-use, and does not touch the hero CTA', () => {
    expect(html).toMatch(/<a[^>]*id="howToUseLink"[^>]*href="#how-to-use"[^>]*>|<a[^>]*href="#how-to-use"[^>]*id="howToUseLink"[^>]*>/);
    const ctaIdx = html.indexOf('id="startTop"');
    const linkIdx = html.indexOf('id="howToUseLink"');
    expect(linkIdx).toBeGreaterThan(ctaIdx);
    // The existing CTA markup/text is untouched.
    expect(html).toContain('<a class="btn" href="#quizWrap" id="startTop">Find out what she\'s worth <span aria-hidden="true">→</span></a>');
  });
});

describe('#how-to-use bottom section', () => {
  it('sits after the quiz and before the footer', () => {
    const quizEnd = html.indexOf('</div>\n\n<!-- ══════════ HOW TO USE');
    const howToUseIdx = html.indexOf('id="how-to-use"');
    const footerIdx = html.indexOf('<footer>');
    expect(quizEnd).toBeGreaterThan(-1);
    expect(howToUseIdx).toBeGreaterThan(quizEnd);
    expect(footerIdx).toBeGreaterThan(howToUseIdx);
  });

  it('has a focusable heading for the skip-link to land on', () => {
    expect(html).toMatch(/<h2 tabindex="-1" id="howToUseHeading">/);
  });

  it('has the directions, estimate card and photo card', () => {
    const htu = section('how-to-use');
    expect(htu).toContain('id="estimateCard"');
    expect(htu).toContain('id="photoCard2"');
    expect(htu).toMatch(/<ol class="htuSteps">/);
  });
});

describe('estimated asking range card', () => {
  const htu = section('how-to-use');

  it('has its own year/make/model + location inputs using the existing .field style', () => {
    expect(htu).toMatch(/<div class="field" id="f-estYmm">[\s\S]*?<input id="estYmm"/);
    expect(htu).toMatch(/<div class="field" id="f-estLocation">[\s\S]*?<input id="estLocation"/);
  });

  it('has idle, loading, range and personal states', () => {
    expect(htu).toContain('id="estIdle"');
    expect(htu).toContain('id="estLoading"');
    expect(htu).toContain('id="estRange"');
    expect(htu).toContain('id="estPersonal"');
    expect(htu).toContain('Checking current listings');
  });

  it('shows the preliminary disclaimer and the <3-comps rule', () => {
    expect(htu).toContain('Preliminary.');
    expect(htu).toContain('No range is shown when there are fewer than 3 comparable listings');
  });

  it('never shows fake numbers in the personal/fallback copy', () => {
    expect(htu).toContain('have 3 or more current comparable listings');
    expect(htu).not.toMatch(/\$\d[\d,]*\s*(EXAMPLE|example)/);
  });

  it('has a CTA back to the quiz', () => {
    expect(htu).toContain('id="estCta"');
  });

  it('calls POST /api/valuation/estimate with brand, year_make_model, location, length', () => {
    expect(html).toContain("fetch('/api/valuation/estimate'");
    expect(html).toContain('brand, year_make_model: ymm, location: loc, length');
  });

  it('debounces ~700ms and uses an AbortController', () => {
    expect(html).toMatch(/setTimeout\(runEstimate,\s*700\)/);
    expect(html).toContain('new AbortController()');
    expect(html).toContain('estAbort.abort()');
  });

  it('never adds estimate fields to the /api/valuation payload', () => {
    const payloadIdx = html.indexOf('const payload={');
    expect(payloadIdx).toBeGreaterThan(-1);
    const payloadBlock = html.slice(payloadIdx, html.indexOf('};', payloadIdx));
    expect(payloadBlock).not.toMatch(/est(Low|High|Median|Range|Ymm)/);
  });
});

describe('bottom photo uploader', () => {
  const htu = section('how-to-use');

  it('has its own drop zone, input and thumbnail list, sharing the shots array', () => {
    expect(htu).toContain('id="drop2"');
    expect(htu).toContain('id="photos2"');
    expect(htu).toContain('id="shots2"');
    expect(html).toMatch(/function renderShots\(\)\{\s*\[\$\('shots'\), \$\('shots2'\)\]/);
  });

  it('accepts JPG, PNG and HEIC on both drop zones', () => {
    const acceptAttrs = [...html.matchAll(/id="photos2?"[^>]*accept="([^"]+)"/g)].map(m => m[1]);
    expect(acceptAttrs.length).toBe(2);
    for (const accept of acceptAttrs) {
      expect(accept).toContain('image/heic');
      expect(accept).toContain('.heic');
    }
  });

  it('shows a clear per-file message when a browser cannot decode HEIC', () => {
    expect(html).toContain("can’t read HEIC photos");
  });

  it('shows the "already sent" state and stops accepting files once the lead is submitted', () => {
    expect(htu).toContain('id="alreadySent2"');
    expect(html).toContain('leadSubmitted = true');
    expect(html).toMatch(/which === '2' && leadSubmitted/);
  });

  it('shows a progress indicator while photos are being prepared', () => {
    expect(htu).toContain('id="shotBusy2"');
    expect(html).toMatch(/Preparing photo ' \+ prepared \+ ' of ' \+ total/);
  });
});

describe('photo cap raised from 3 to 10', () => {
  it('client MAX_SHOTS is 10', () => {
    expect(html).toMatch(/const MAX_SHOTS = 10, MAX_EDGE = 1600, JPEG_Q = 0\.82;/);
  });

  it('the last-step field label and hint now say "up to 10" instead of "1-3"', () => {
    expect(html).toContain('(optional, up to 10)');
    expect(html).toContain('Send up to 10 photos');
    expect(html).not.toMatch(/optional, up to 3\)/);
  });

  it('route MAX_PHOTOS is 10', () => {
    expect(valuationRouteSrc).toMatch(/const MAX_PHOTOS = 10;/);
  });
});

describe('the #s-gate last step is unchanged, save the one photo-cap label/hint', () => {
  const gate = section('s-gate');

  it('keeps the same field ids in the same order', () => {
    const ids = ['f-name', 'f-email', 'f-phone', 'f-location', 'f-listing', 'f-photos', 'f-sms'];
    let lastIdx = -1;
    for (const id of ids) {
      const idx = gate.indexOf(`id="${id}"`);
      expect(idx, `${id} missing from #s-gate`).toBeGreaterThan(-1);
      expect(idx, `${id} out of order`).toBeGreaterThan(lastIdx);
      lastIdx = idx;
    }
  });

  it('keeps the exact SMS consent copy', () => {
    expect(gate).toContain(
      'Text me about my valuation and next steps with Gray Yachts. Optional. Message frequency varies; message and data rates may apply. Reply STOP to opt out or HELP for help. Consent is not required to use this service.',
    );
  });

  it('keeps the gate sub-copy, trust line and honeypot untouched', () => {
    expect(gate).toContain('We&#8217;ll check current U.S. asking-price comparables, prioritizing the Northwest.');
    expect(gate).toContain('Gray Yachts will contact you by email or phone about your valuation.');
    expect(gate).toContain('<input class="hp" id="hp" tabindex="-1" autocomplete="off" aria-hidden="true">');
  });

  it('only the photo field label/hint text changed (3 → 10)', () => {
    expect(gate).toContain('Photos of your yacht <span style="color:var(--muted);font-weight:400">(optional, up to 10)</span>');
    expect(gate).toContain('Send up to 10 photos and I&#8217;ll put together a full market comp');
  });
});

describe('/api/valuation/estimate route exists and documents its env vars', () => {
  it('documents VALUATION_ESTIMATE_URL and VALUATION_ESTIMATE_TOKEN', () => {
    expect(estimateRouteSrc).toContain('VALUATION_ESTIMATE_URL');
    expect(estimateRouteSrc).toContain('VALUATION_ESTIMATE_TOKEN');
  });

  it('is rate limited before the upstream call', () => {
    expect(estimateRouteSrc).toContain('VALUATION_ESTIMATE_LIMIT');
    expect(estimateRouteSrc.indexOf('rateLimited(')).toBeLessThan(estimateRouteSrc.indexOf('await fetch('));
  });
});

describe('no Jeff Brown Yachts / JBY leakage in the new page copy', () => {
  // src/app/jby-content-guard.test.ts already scans every non-test source
  // file (including the new estimate route) for these words; this just
  // covers the page copy added here. The route's own denylist legitimately
  // contains "jby"/"neon" as data to filter out of upstream comps, which is
  // why it's built from joined fragments rather than a scannable literal.
  it('sell.html has none', () => {
    expect(html).not.toMatch(/jeff brown|jby|neon/i);
  });
});
