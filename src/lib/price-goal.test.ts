import { describe, it, expect } from 'vitest';
import { buildPriceGoal, PRICE_BANDS } from './price-goal';

describe('buildPriceGoal', () => {
  it('returns null when no price_goal answer was submitted', () => {
    expect(buildPriceGoal({})).toBeNull();
    expect(buildPriceGoal({ price_goal: '' })).toBeNull();
  });

  it('marks "Not sure yet" as kind not_sure with no amount', () => {
    const result = buildPriceGoal({ price_goal: 'Not sure yet', submitted_at: '2026-12-01T00:00:00.000Z' });
    expect(result).toEqual({
      price_goal: { answer: 'Not sure yet', kind: 'not_sure', amount: null, asked_at: '2026-12-01T00:00:00.000Z' },
    });
  });

  it('marks a known band string as kind band with no amount', () => {
    const result = buildPriceGoal({
      price_goal: '$250,000 – $500,000',
      price_goal_kind: 'band',
      submitted_at: '2026-12-01T00:00:00.000Z',
    });
    expect(result).toEqual({
      price_goal: {
        answer: '$250,000 – $500,000',
        kind: 'band',
        amount: null,
        asked_at: '2026-12-01T00:00:00.000Z',
      },
    });
  });

  it('trusts a typed amount only when price_goal_kind is "typed" and the amount is a valid integer in range', () => {
    const result = buildPriceGoal({
      price_goal: '$285,000',
      price_goal_kind: 'typed',
      price_goal_amount: 285000,
      submitted_at: '2026-12-01T00:00:00.000Z',
    });
    expect(result).toEqual({
      price_goal: { answer: '$285,000', kind: 'typed', amount: 285000, asked_at: '2026-12-01T00:00:00.000Z' },
    });
  });

  it('accepts a typed amount sent as a numeric string', () => {
    const result = buildPriceGoal({ price_goal: '$1,000', price_goal_kind: 'typed', price_goal_amount: '1000' });
    expect(result?.price_goal.kind).toBe('typed');
    expect(result?.price_goal.amount).toBe(1000);
  });

  it('drops the lead price goal when kind is "typed" but the amount is garbage, and the answer matches no known band', () => {
    expect(buildPriceGoal({ price_goal: '$285,000', price_goal_kind: 'typed', price_goal_amount: 'not-a-number' })).toBeNull();
    expect(buildPriceGoal({ price_goal: '$285,000', price_goal_kind: 'typed', price_goal_amount: 999 })).toBeNull();
    expect(buildPriceGoal({ price_goal: '$285,000', price_goal_kind: 'typed', price_goal_amount: 1_000_000_001 })).toBeNull();
    expect(buildPriceGoal({ price_goal: '$285,000', price_goal_kind: 'typed', price_goal_amount: 285000.5 })).toBeNull();
  });

  it('accepts the live /sell bands and the smaller /sell-preview bands', () => {
    const preview = [
      'Under $25,000',
      '$25,000 – $50,000',
      '$50,000 – $100,000',
      '$100,000 – $200,000',
      '$200,000 and up',
    ];
    const live = [
      'Under $100,000',
      '$100,000 – $250,000',
      '$250,000 – $500,000',
      '$500,000 – $1 million',
      '$1 million – $2.5 million',
      '$2.5 million and up',
    ];
    for (const band of [...live, ...preview]) {
      expect(PRICE_BANDS).toContain(band);
      const result = buildPriceGoal({
        price_goal: band,
        price_goal_kind: 'band',
        submitted_at: '2026-12-01T00:00:00.000Z',
      });
      expect(result?.price_goal).toMatchObject({ answer: band, kind: 'band', amount: null });
    }
  });

  it('drops an answer that is neither "Not sure yet", a valid typed amount, nor a known band string', () => {
    expect(buildPriceGoal({ price_goal: 'lots of money' })).toBeNull();
  });

  it('falls back to new Date().toISOString() when submitted_at is missing or not a valid ISO date string', () => {
    const noDate = buildPriceGoal({ price_goal: 'Not sure yet' });
    expect(noDate?.price_goal.asked_at).toMatch(/^\d{4}-\d{2}-\d{2}T/);

    const badDate = buildPriceGoal({ price_goal: 'Not sure yet', submitted_at: 'not-a-date' });
    expect(badDate?.price_goal.asked_at).toMatch(/^\d{4}-\d{2}-\d{2}T/);
    expect(badDate?.price_goal.asked_at).not.toBe('not-a-date');
  });

  it('stores the server-formatted answer for a typed amount, never the client free text', () => {
    const long = '<b>x</b>'.repeat(100);
    const result = buildPriceGoal({ price_goal: long, price_goal_kind: 'typed', price_goal_amount: 285000 });
    expect(result?.price_goal.answer).toBe('$285,000');
    expect(result?.price_goal.kind).toBe('typed');
  });

  it('drops an over-long answer that matches no band and is not "Not sure yet"', () => {
    const long = 'x'.repeat(500);
    expect(buildPriceGoal({ price_goal: long })).toBeNull();
  });
});
