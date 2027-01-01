import {describe, expect, it, vi} from 'vitest';
import {readFileSync} from 'node:fs';
import {runInNewContext} from 'node:vm';

const html = readFileSync('public/sell.html', 'utf8');
// The boat text and hours helpers sit inside the submit slice.
const submitScript = html.slice(html.indexOf('/* ---------- submit ---------- */'), html.indexOf('function done(name)'));

function formHarness(ok = true, tag: unknown = vi.fn(), answers: Record<string, string> = {}) {
  let submit: (event: {preventDefault(): void}) => Promise<void>;
  type Field = {
    value: string; classList: {toggle: ReturnType<typeof vi.fn>; remove: ReturnType<typeof vi.fn>; add: ReturnType<typeof vi.fn>};
    setAttribute: ReturnType<typeof vi.fn>; focus: ReturnType<typeof vi.fn>; scrollIntoView: ReturnType<typeof vi.fn>;
    addEventListener: (name: string, handler: typeof submit) => void; disabled?: boolean;
  };
  const fields = new Map<string, Field>();
  const values: Record<string, string> = {fname: 'Test User', email: 'test@example.invalid', phone: '2065550134', hp: ''};
  const get = (id: string): Field => {
    if (!fields.has(id)) fields.set(id, {
      value: values[id] ?? '', classList: {toggle: vi.fn(), remove: vi.fn(), add: vi.fn()},
      setAttribute: vi.fn(), focus: vi.fn(), scrollIntoView: vi.fn(),
      addEventListener: (_name: string, handler: typeof submit) => {submit = handler;},
    });
    return fields.get(id)!;
  };
  const done = vi.fn();
  const stat = vi.fn();
  const fetch = vi.fn().mockResolvedValue({ok, status: ok ? 200 : 500});
  runInNewContext(submitScript, {
    $: get, gtag: tag, done, stat, fetch, CONFIG: {LEAD_ENDPOINT: '/api/valuation'},
    readAsks: vi.fn(), answers, attribution: {}, shots: [], photosPending: false, photosReady: Promise.resolve(), console: {error: vi.fn()}, reduceMotion: () => true,
    matchMedia: () => ({matches: true}), sessionStorage: {getItem: () => null, setItem: vi.fn(), removeItem: vi.fn()},
    document: {body: {classList: {add: vi.fn(), remove: vi.fn()}}}, window: {scrollTo: vi.fn()},
  });
  return {get, done, stat, fetch, tag: tag as ReturnType<typeof vi.fn>, submit: () => submit({preventDefault() {}})};
}

describe('accepted valuation conversion', () => {
  it('reports only after the API accepts a valid form, once per page', async () => {
    const form = formHarness();
    expect(form.tag).not.toHaveBeenCalled();
    await form.submit();
    await form.submit();
    expect(form.tag).toHaveBeenCalledExactlyOnceWith('event', 'conversion', {send_to: 'AW-18507545875/g7QOCIjdrZ4dEJP6ivlE'});
    expect(form.done).toHaveBeenCalled();
  });
  it('keeps a boat under $100,000 as a lead but does not teach the ads to find more', async () => {
    const low = formHarness(true, vi.fn(), {price_goal: '$50,000 to $100,000'});
    await low.submit();
    expect(low.fetch).toHaveBeenCalledOnce();
    expect(low.done).toHaveBeenCalled();
    expect(low.tag).not.toHaveBeenCalled();
    for (const price_goal of ['$100,000 to $250,000', 'Not sure yet']) {
      const form = formHarness(true, vi.fn(), {price_goal});
      await form.submit();
      expect(form.tag).toHaveBeenCalledOnce();
    }
  });
  it('does not count rejected requests as leads', async () => {
    const form = formHarness(false);
    await form.submit();
    expect(form.stat).toHaveBeenCalledExactlyOnceWith('valuation_failed');
    expect(form.tag).not.toHaveBeenCalled();
    expect(form.done).not.toHaveBeenCalled();
    expect(form.get('submit').disabled).toBe(false);
  });
  it('does not count invalid forms or send them to the API', async () => {
    const form = formHarness();
    form.get('email').value = 'invalid';
    await form.submit();
    expect(form.fetch).not.toHaveBeenCalled();
    expect(form.tag).not.toHaveBeenCalled();
  });
  it.each([undefined, () => {throw new Error('analytics blocked');}])('keeps successful forms working if tracking is unavailable', async (tag) => {
    const form = formHarness(true, tag === undefined ? null : tag);
    await form.submit();
    expect(form.done).toHaveBeenCalledWith('Test User');
  });
});
