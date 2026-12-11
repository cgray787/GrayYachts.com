import { describe, it, expect } from 'vitest';
import { readFileSync } from 'node:fs';
import vm from 'node:vm';

// SE-46: the /sell quiz copy promises "6 quick questions / about 60 seconds"
// but the quiz itself asked 9. These guard the quiz staying truthfully 6
// steps, and that collapsing brand+year/make/model into one combined step
// (plus moving location/listing onto the contact card) never drops a
// payload field the /api/valuation route still expects.

const html = readFileSync('public/sell.html', 'utf8');
const routeSrc = readFileSync('src/app/api/valuation/route.ts', 'utf8');

/** Pull a bracketed array literal out of source by brace-matching, not regex,
 *  so nested arrays/objects inside it can't truncate the match early. */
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

type ComboQuestion = { key: string; q: string; combo: true; keys: [string, string]; chips: string[] };
type SimpleQuestion = { key: string; q: string; opts: string[] };
type Question = ComboQuestion | SimpleQuestion;

const QUESTIONS: Question[] = vm.runInNewContext(
  `(${extractArrayLiteral(html, 'const QUESTIONS = [')})`,
);

const ORDER: readonly [string, string][] = vm.runInNewContext(
  `(${extractArrayLiteral(routeSrc, 'const ORDER = [')})`,
);

describe('/sell quiz is really 7 steps', () => {
  it('QUESTIONS has exactly 7 entries', () => {
    expect(QUESTIONS.length).toBe(7);
  });

  it('every "N quick questions" claim in the page matches QUESTIONS.length', () => {
    const matches = [...html.matchAll(/(\d+)\s+quick questions/gi)].map((m) => Number(m[1]));
    expect(matches.length).toBeGreaterThanOrEqual(3);
    for (const n of matches) expect(n).toBe(QUESTIONS.length);
  });

  it('the last step is the price-goal question, with its exact 7 options', () => {
    const last = QUESTIONS[QUESTIONS.length - 1] as SimpleQuestion & { priceGoal?: true };
    expect(last.key).toBe('price_goal');
    expect(last.q).toBe('What price are you hoping to get?');
    expect(last.priceGoal).toBe(true);
    expect(last.opts).toEqual([
      'Under $100,000',
      '$100,000 – $250,000',
      '$250,000 – $500,000',
      '$500,000 – $1 million',
      '$1 million – $2.5 million',
      '$2.5 million and up',
      'Not sure yet',
    ]);
  });

  it('collects every /api/valuation payload field, expanding the combined step', () => {
    const collected = new Set<string>();
    for (const q of QUESTIONS) {
      if ('combo' in q && q.combo) q.keys.forEach((k) => collected.add(k));
      else collected.add(q.key);
    }
    collected.add('location');
    collected.add('existing_listing_url');

    const orderKeys = ORDER.map(([k]) => k);
    expect([...collected].sort()).toEqual([...orderKeys].sort());
  });

  it('keeps the Google Ads conversion id intact, inside reportAcceptedValuation, exactly once', () => {
    const tag = 'AW-18507545875/g7QOCIjdrZ4dEJP6ivlE';
    const occurrences = html.split(tag).length - 1;
    expect(occurrences).toBe(1);

    const idx = html.indexOf(tag);
    const before = html.slice(Math.max(0, idx - 400), idx);
    expect(before).toContain('function reportAcceptedValuation');
  });

  it('the gate screen still exposes the required element ids', () => {
    for (const id of ['fname', 'email', 'phone', 'submit', 'location', 'existing_listing_url']) {
      expect(html).toMatch(new RegExp(`id=["']${id}["']`));
    }
  });

  it('has mobile CSS that reorders the gate so the recap renders after the submit button', () => {
    const mediaIdx = html.indexOf('@media(max-width:640px){\n    #quizWrap{min-height:50vh');
    expect(mediaIdx).toBeGreaterThan(-1);
    const block = html.slice(mediaIdx, mediaIdx + 2000);

    const recapMatch = block.match(/#recap\{[^}]*order:\s*(\d+)/);
    const submitMatch = block.match(/#submit\{[^}]*order:\s*(\d+)/);
    expect(recapMatch).toBeTruthy();
    expect(submitMatch).toBeTruthy();
    expect(Number(recapMatch![1])).toBeGreaterThan(Number(submitMatch![1]));
  });

  it('has no Jeff Brown Yachts / JBY references', () => {
    expect(html).not.toMatch(/jeff brown|jby/i);
  });
});
