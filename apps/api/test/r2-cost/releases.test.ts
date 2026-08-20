import { beforeEach, describe, expect, it } from 'vitest';

import { MockD1 } from '../helpers/mocks';
import {
  releaseStorageReservation,
  releaseClassBOperation,
} from '../../src/r2-cost/releases';

describe('releaseStorageReservation (idempotent)', () => {
  let db: MockD1;

  beforeEach(() => {
    db = new MockD1();
    db.seedStorageUsage('qa-assistant-reports', 0, 500);
  });

  it('releases reserved bytes once', async () => {
    await releaseStorageReservation(db as never, {
      bucketName: 'qa-assistant-reports',
      bytes: 200,
      idempotencyKey: 'release_storage:req1:abort',
      nowSeconds: 1,
    });

    expect(db.getStorageUsage('qa-assistant-reports')?.reserved_bytes).toBe(300);
  });

  it('is a no-op on a repeated idempotency key', async () => {
    const args = {
      bucketName: 'qa-assistant-reports',
      bytes: 200,
      idempotencyKey: 'release_storage:req1:abort',
      nowSeconds: 1,
    };

    await releaseStorageReservation(db as never, args);
    await releaseStorageReservation(db as never, args);

    expect(db.getStorageUsage('qa-assistant-reports')?.reserved_bytes).toBe(300);
  });
});

describe('releaseClassBOperation (idempotent)', () => {
  let db: MockD1;

  beforeEach(() => {
    db = new MockD1();
    // Seed an operation usage row with class_b_used = 5
    db.operationUsage.set('2026-06', {
      period_key: '2026-06',
      class_a_used: 0,
      class_b_used: 5,
      updated_at: 0,
    });
  });

  it('decrements class_b_used by the release count', async () => {
    await releaseClassBOperation(db as never, {
      periodKey: '2026-06',
      count: 3,
      idempotencyKey: 'release_class_b:req1:abort_after_gets:0',
      nowSeconds: 100,
    });

    expect(db.operationUsage.get('2026-06')?.class_b_used).toBe(2);
  });

  it('is a no-op on repeated idempotency key', async () => {
    const args = {
      periodKey: '2026-06',
      count: 3,
      idempotencyKey: 'release_class_b:req1:abort_after_gets:0',
      nowSeconds: 100,
    };

    await releaseClassBOperation(db as never, args);
    await releaseClassBOperation(db as never, args);

    expect(db.operationUsage.get('2026-06')?.class_b_used).toBe(2);
  });

  it('does not underflow below zero (guard: class_b_used >= count)', async () => {
    await releaseClassBOperation(db as never, {
      periodKey: '2026-06',
      count: 10,
      idempotencyKey: 'release_class_b:req2:abort',
      nowSeconds: 100,
    });

    // class_b_used was 5, release 10 would underflow → WHERE class_b_used >= ? guard prevents it
    expect(db.operationUsage.get('2026-06')?.class_b_used).toBe(5);
  });
});
