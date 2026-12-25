import { describe, it, expect } from 'vitest';
import { readFileSync, existsSync } from 'node:fs';
import vm from 'node:vm';

// SE-199: boat text and engine hours helpers from the 4 step /sell form,
// run as the page defines them, checked against the real comps parsers
// when the Command Center sources are on this machine.

const html = readFileSync('public/sell.html', 'utf8');
const helpers = html.slice(
  html.indexOf('/* ---------- boat text ----------'),
  html.indexOf('let googleLeadReported'),
);

type Boat = { brand: string; model: string; year: string; yearMakeModel: string };
const ctx: { buildBoat: (b: string, m: string, y: string) => Boat; normalizeHours: (s: string) => string | null } =
  vm.runInNewContext(`${helpers}\n({ buildBoat, normalizeHours })`) as never;

const boat = (b: string, m: string, y: string) => ctx.buildBoat(b, m, y).yearMakeModel;

describe('year_make_model stays one combined string', () => {
  it.each([
    ['Sea Ray', 'Sundancer 350', '2021', '2021 Sea Ray Sundancer 350'],
    ['sea ray', 'sundancer 350', '2021', '2021 sea ray sundancer 350'],
    ['  Sea   Ray ', '  Sundancer   350 ', ' 2021 ', '2021 Sea Ray Sundancer 350'],
    ['Sea Ray', 'Sea Ray Sundancer 350', '2021', '2021 Sea Ray Sundancer 350'],
    ['sea ray', 'SEA RAY Sundancer 350', '2021', '2021 sea ray Sundancer 350'],
    ['Ocean Alexander', '45 Divergence', '2019', '2019 Ocean Alexander 45 Divergence'],
    ['Boston Whaler', 'Boston Whaler 280 Outrage', '2016', '2016 Boston Whaler 280 Outrage'],
    ['Sea Ray', 'Sundancer 350', '', 'Sea Ray Sundancer 350'],
    ['Sea Ray', 'Sundancer 350', '21', '2021 Sea Ray Sundancer 350'],
    ['Grand Banks', '42 Classic', '98', '1998 Grand Banks 42 Classic'],
    ['Sea Ray', '2021 Sundancer 350', '', '2021 Sea Ray Sundancer 350'],
    ['Sea Ray Sundancer 350', '', '2021', '2021 Sea Ray Sundancer 350'],
    ['', 'Sundancer 350', '2021', '2021 Sundancer 350'],
  ])('%j + %j + %j -> %j', (b, m, y, want) => {
    expect(boat(b, m, y)).toBe(want);
  });

  it('never repeats the brand', () => {
    for (const [b, m] of [['Sea Ray', 'Sea Ray Sundancer 350'], ['Grand Banks', 'grand banks 42'], ['Nordhavn', 'Nordhavn 60']] as const) {
      const out = boat(b, m, '2010').toLowerCase();
      const first = out.indexOf(b.toLowerCase());
      expect(out.indexOf(b.toLowerCase(), first + 1)).toBe(-1);
    }
  });

  it('sends the typed brand separately', () => {
    expect(ctx.buildBoat(' Sea  Ray ', 'Sundancer 350', '2021').brand).toBe('Sea Ray');
  });
});

describe('engine hours', () => {
  it('never rewrites a typed number unless it is an unambiguous whole number', () => {
    for (const typed of ['1200.5', '1.250', '650.5', '650/700', 'about 900']) {
      expect(ctx.normalizeHours(typed), typed).toBe(typed);
    }
  });

  it.each([
    ['', null],
    ['   ', null],
    ['650', '650'],
    ['1,250', '1250'],
    ['650 hrs', '650'],
    ['650 hours', '650'],
    ['1,250 hrs', '1250'],
    ['  650  ', '650'],
    ['12,500 hours', '12500'],
    ['0', '0'],
    ['1200.5', '1200.5'],
    ['1.250', '1.250'],
    ['650.5', '650.5'],
    ['650/700', '650/700'],
    ['about 900', 'about 900'],
    ['about 650', 'about 650'],
    ['650-700', '650-700'],
    ['1,25', '1,25'],
    ['1 250', '1 250'],
  ])('%j -> %j', (input, want) => {
    expect(ctx.normalizeHours(input)).toBe(want);
  });

  it('keeps unreadable text as typed instead of blocking, and never invents "Not sure"', () => {
    expect(ctx.normalizeHours('  lots  ')).toBe('lots');
    expect(html).not.toContain("answers.engine_hours='Not sure'");
  });

  it('blank hours are sent as null, not an empty string', () => {
    expect(html).toContain("answers.engine_hours=normalizeHours($('hoursInput').value);");
    expect(ctx.normalizeHours('')).toBeNull();
  });
});

// Real parsers from the Command Center repo, if a checkout is on this box.
const CC = '/workspace/se192-portal-remove-access/repo';
const hasCC = existsSync(`${CC}/src/lib/leads/boat-text.ts`);

describe.skipIf(!hasCC)('real comps parsers read the combined boat text', () => {
  it('splitYearMakeModel finds the year at the front and the brand words after it', async () => {
    const { execSync } = await import('node:child_process');
    const src = execSync(`git -C ${CC} show 39b08459:src/lib/leads/boat-text.ts`).toString();
    const ts = await import('typescript');
    const js = ts.transpileModule(src, { compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2020 } }).outputText;
    const mod: { exports: Record<string, (t: string) => { year: number | null; make: string | null; model: string }> } = { exports: {} };
    vm.runInNewContext(js, { module: mod, exports: mod.exports, require: () => ({}) });

    const split = mod.exports.splitYearMakeModel;
    expect(split(boat('Sea Ray', 'Sundancer 350', '2021'))).toMatchObject({ year: 2021, make: 'Sea' });
    expect(split(boat('Sea Ray', 'Sea Ray Sundancer 350', '2021')).year).toBe(2021);
    expect(split(boat('Sea Ray', 'Sundancer 350', '21')).year).toBe(2021);
    expect(split(boat('sea ray', 'sundancer 350', '2021')).year).toBe(2021);
    expect(split(boat('Sea Ray', 'Sundancer 350', '')).year).toBeNull();
    const doubled = split(boat('Ocean Alexander', 'Ocean Alexander 45 Divergence', '2019'));
    expect(`${doubled.make} ${doubled.model}`.toLowerCase().split('ocean alexander').length - 1).toBe(1);
  });
});

describe('contact step view event', () => {
  it('fires pixel ViewContent valuation_gate once when step 4 opens, as the base page did', () => {
    expect(html).toContain("pixel('ViewContent',{content_name:'valuation_gate'})");
    const flow = html.slice(html.indexOf('/* ---------- step flow ---------- */'), html.indexOf('/* ---------- photos ----------'));
    expect(flow).toMatch(/id==='s-gate'[\s\S]*valuation_gate/);
    expect(flow).toContain('gateViewReported');
    expect(html).toContain('let gateViewReported = false;');
  });
});
