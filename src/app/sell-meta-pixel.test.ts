import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';

const html = readFileSync('public/sell.html', 'utf8');

/** Runs the page's own pixel block against a fake window and returns the fbq calls. */
function runPixelBlock() {
  const id = html.match(/META_PIXEL_ID: '(\d*)'/)?.[1] ?? '';
  const start = html.indexOf('function pixel(ev,p)');
  const block = html.slice(start, html.indexOf('/* ---------- attribution', start));
  const win: { fbq?: { queue: IArguments[] } } = {};
  const scripts: { src?: string }[] = [];
  const doc = {
    createElement: () => { const s = {}; scripts.push(s); return s; },
    getElementsByTagName: () => [{ parentNode: { insertBefore: () => {} } }],
  };
  new Function('window', 'document', 'CONFIG', `with(window){${block}}`)(
    new Proxy(win, { has: (_t, k) => k === 'fbq' || k === '_fbq' }), doc, { META_PIXEL_ID: id });
  return { calls: (win.fbq?.queue ?? []).map((a) => Array.from(a)), scripts };
}

describe('/sell Meta pixel (retargeting audience source)', () => {
  it('loads the Gray Yachts pixel and records a PageView', () => {
    const { calls, scripts } = runPixelBlock();
    expect(scripts[0]?.src).toBe('https://connect.facebook.net/en_US/fbevents.js');
    expect(calls).toContainEqual(['init', '1404564231849098']);
    expect(calls).toContainEqual(['track', 'PageView']);
  });

  it('turns off automatic page and button scraping before init', () => {
    const { calls } = runPixelBlock();
    const off = calls.findIndex((c) => c[0] === 'set' && c[1] === 'autoConfig' && c[2] === false);
    expect(off).toBeGreaterThanOrEqual(0);
    expect(off).toBeLessThan(calls.findIndex((c) => c[0] === 'init'));
  });

  it('never passes contact details to the pixel', () => {
    const uses = html.match(/pixel\('[^;]*;/g) ?? [];
    expect(uses.length).toBe(3);
    for (const u of uses) expect(u).not.toMatch(/email|phone|name:answers|answers\.(first|last|name)/i);
  });
});
