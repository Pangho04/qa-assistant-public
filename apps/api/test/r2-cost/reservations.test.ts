import { beforeEach, describe, expect, it } from 'vitest';

import { MockD1 } from '../helpers/mocks';
import {
  reserveStorage,
  reserveClassA,
  reserveClassB,
} from '../../src/r2-cost/reservations';

describe('reservation wrappers', () => {
  let db: MockD1;

  beforeEach(() => {
    db = new MockD1();
    db.seedStorageUsage('qa-assistant-reports', 0, 0);
    // seed a current period row directly for op tests
    db.operationUsage.set('2026-06', {
      period_key: '2026-06',
      class_a_used: 0,
      class_b_used: 0,
      updated_at: 0,
    });
  });

  it('reserveStorage succeeds under the soft limit', async () => {
    const ok = await reserveStorage(db as never, {
      bucketName: 'qa-assistant-reports',
      incomingBytes: 100,
      softLimitBytes: 1000,
      nowSeconds: 5,
    });

    expect(ok).toBe(true);
    expect(db.getStorageUsage('qa-assistant-reports')?.reserved_bytes).toBe(100);
  });

  it('reserveStorage fails over the soft limit and writes nothing', async () => {
    const ok = await reserveStorage(db as never, {
      bucketName: 'qa-assistant-reports',
      incomingBytes: 2000,
      softLimitBytes: 1000,
      nowSeconds: 5,
    });

    expect(ok).toBe(false);
    expect(db.getStorageUsage('qa-assistant-reports')?.reserved_bytes).toBe(0);
  });

  it('reserveClassA respects the monthly cap', async () => {
    expect(
      await reserveClassA(db as never, {
        periodKey: '2026-06',
        count: 900_000,
        limit: 900_000,
        nowSeconds: 1,
      }),
    ).toBe(true);
    expect(
      await reserveClassA(db as never, {
        periodKey: '2026-06',
        count: 1,
        limit: 900_000,
        nowSeconds: 1,
      }),
    ).toBe(false);
  });

  it('reserveClassB respects the monthly cap', async () => {
    expect(
      await reserveClassB(db as never, {
        periodKey: '2026-06',
        count: 3,
        limit: 3,
        nowSeconds: 1,
      }),
    ).toBe(true);
    expect(
      await reserveClassB(db as never, {
        periodKey: '2026-06',
        count: 1,
        limit: 3,
        nowSeconds: 1,
      }),
    ).toBe(false);
  });
});
