import { describe, expect, it } from 'vitest';

import { derivePeriodKey } from '../../src/r2-cost/period';

const utc = (y: number, m: number, d: number) => Date.UTC(y, m - 1, d);

describe('derivePeriodKey', () => {
  it('startDay=1 → YYYY-MM', () => {
    expect(derivePeriodKey(utc(2026, 6, 4), 1)).toBe('2026-06');
    expect(derivePeriodKey(utc(2026, 12, 31), 1)).toBe('2026-12');
  });

  it('startDay=15 picks current month when today >= 15', () => {
    expect(derivePeriodKey(utc(2026, 6, 20), 15)).toBe('2026-06-15');
  });

  it('startDay=15 walks back when today < 15', () => {
    expect(derivePeriodKey(utc(2026, 6, 3), 15)).toBe('2026-05-15');
  });

  it('startDay=31 clamps to short month (Feb non-leap)', () => {
    expect(derivePeriodKey(utc(2026, 3, 1), 31)).toBe('2026-02-28');
  });

  it('startDay=31 clamps to Feb leap day', () => {
    expect(derivePeriodKey(utc(2024, 3, 1), 31)).toBe('2024-02-29');
  });

  it('startDay=31 on the 31st picks current month', () => {
    expect(derivePeriodKey(utc(2026, 3, 31), 31)).toBe('2026-03-31');
  });
});
