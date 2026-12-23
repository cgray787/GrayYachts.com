import { describe, it, expect } from 'vitest';
import { readFileSync } from 'node:fs';

// SE-70: the bottom #how-to-use section is directions only — the second
// "estimated asking range" form and the second photo box are gone. These
// guard that the section is now just three steps pointing back at the form,
// that the removed markup/ids/wiring are actually gone (no null-derefs left
// behind), that the last-step quiz (incl. its own photo upload) is untouched,
// and that the /api/valuation payload contract the gate submits is unchanged.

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

  it('has exactly three steps, directing to the quiz instead of a second form', () => {
    const htu = section('how-to-use');
    const steps = [...htu.matchAll(/<li>([\s\S]*?)<\/li>/g)].map(m => m[1]);
    expect(steps).toHaveLength(3);
    expect(steps[0]).toBe('Fill in the <a href="#quizWrap">4 short steps</a> above: your boat, engine hours, photos and your contact details.');
    expect(steps[1]).toBe(
      'On the photos step you can add pictures of your boat, or skip it. Photos are optional.',
    );
    expect(steps[2]).toBe(
      'I&#8217;ll check current comparable listings and email you your valuation, with a preliminary asking-price range when there are enough of them.',
    );
  });

  it('no longer has the second estimate form or second photo box', () => {
    const htu = section('how-to-use');
    for (const id of ['estimateCard', 'photoCard2', 'drop2', 'photos2', 'shots2', 'estYmm', 'estLocation']) {
      expect(htu, `#${id} should be gone`).not.toContain(`id="${id}"`);
      expect(html, `#${id} should be gone from the whole page`).not.toContain(`id="${id}"`);
    }
  });

  it('no longer references the /api/valuation/estimate proxy', () => {
    expect(html).not.toContain('/api/valuation/estimate');
    expect(html).not.toContain('runEstimate');
    expect(html).not.toContain('syncEstimateFromAnswers');
  });
});

describe('photo cap raised from 3 to 10', () => {
  it('client MAX_SHOTS is 10', () => {
    expect(html).toMatch(/const MAX_SHOTS = 10, MAX_EDGE = 1600, JPEG_Q = 0\.82;/);
  });

  it('the photos step says up to 10 photos, and the route still caps at 10', () => {
    expect(html).toContain('Up to 10 photos. Exterior, helm and salon help the most.');
    expect(valuationRouteSrc).toMatch(/const MAX_PHOTOS = 10;/);
  });
});

describe('the photos step is the only photo upload, and keeps the upload path', () => {
  const photos = section('s-photos');

  it('holds the drop zone, file input, thumbnails, busy and error elements', () => {
    for (const id of ['drop', 'photos', 'shots', 'shotBusy', 'e-photos']) {
      expect(photos, `${id} missing from #s-photos`).toContain(`id="${id}"`);
    }
    const acceptAttrs = [...html.matchAll(/id="photos"[^>]*accept="([^"]+)"/g)].map(m => m[1]);
    expect(acceptAttrs).toHaveLength(1);
    expect(acceptAttrs[0]).toContain('image/heic');
    expect(acceptAttrs[0]).toContain('.heic');
  });

  it('still shrinks to 1600px JPEG at quality 0.82', () => {
    expect(html).toContain("c.toDataURL('image/jpeg', JPEG_Q)");
    expect(html).toContain('const scale = Math.min(1, MAX_EDGE / Math.max(img.width, img.height));');
  });
});

describe('/api/valuation payload is unchanged', () => {
  it('still builds the payload from name, answers, attribution and photos, unchanged by the dropped estimate card', () => {
    const payloadIdx = html.indexOf('const payload={');
    expect(payloadIdx).toBeGreaterThan(-1);
    const payloadBlock = html.slice(payloadIdx, html.indexOf('};', payloadIdx) + 2);
    for (const key of [
      '_subject:', 'name, email, phone, ...answers, ...attribution', 'submitted_at:',
      'sms_opt_in:', 'sms_consent_version:',
      'photos: shots.map(sh => ({ filename: sh.filename, content: sh.b64 }))',
    ]) {
      expect(payloadBlock, `payload missing ${key}`).toContain(key);
    }
    expect(payloadBlock).not.toMatch(/est(Low|High|Median|Range|Ymm|Location)/);
  });

  it('reports the accepted valuation conversion with the same send_to id', () => {
    expect(html).toContain("gtag('event', 'conversion', {send_to:'AW-18507545875/g7QOCIjdrZ4dEJP6ivlE'});");
    expect(html).toContain('function reportAcceptedValuation()');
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
