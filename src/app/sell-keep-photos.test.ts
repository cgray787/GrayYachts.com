import { describe, it, expect } from 'vitest';
import { readFileSync } from 'node:fs';

// Photos on /sell are kept for this tab in the visitor's own browser. The
// behavior is tested in a real browser by tests/sell-keep-photos.spec.ts;
// these guard the privacy and safety rules on every test run.

const html = readFileSync('public/sell.html', 'utf8');
const start = html.indexOf('/* ---------- photos kept for this tab ----------');
const kept = html.slice(start, html.indexOf('/* ---------- submit ---------- */'));

describe('/sell keeps photos in this browser only', () => {
  it('never uploads, reports or logs from the storage code', () => {
    expect(start).toBeGreaterThan(-1);
    expect(kept).not.toMatch(/fetch\(|XMLHttpRequest|sendBeacon|console\.|stat\(|pixel\(|gtag|posthog|localStorage/);
    expect(html.match(/fetch\(/g)).toHaveLength(1); // the submit
  });

  it('puts only the draft id and photo order in sessionStorage', () => {
    expect(kept).toContain('JSON.stringify({id:keptId, photos:shots.map(sh=>[sh.at,sh.key])})');
  });

  it('deletes photos on removal, after sending, and when the draft is gone', () => {
    expect(html).toContain('shots.splice(i,1); savePhotos();');
    expect(html).toMatch(/function clearDraft\(\)\{[^\n]*forgetPhotos\(\); \}/);
    expect(html).toContain('if(!d){ forgetPhotos();');
    expect(kept).toContain('KEPT_MS = 24*60*60*1000');
    expect(html).toMatch(/\npurgeKept\(\);\n/);
  });

  it('waits for photos being put back before the payload is built', () => {
    const submit = html.slice(html.indexOf("$('form').addEventListener('submit'"));
    expect(submit.indexOf('await photosReady;')).toBeGreaterThan(submit.indexOf('btn.disabled=true;'));
    expect(submit.indexOf('await photosReady;')).toBeLessThan(submit.indexOf('const payload={'));
  });
});
