import { beforeEach, describe, expect, it, vi } from 'vitest';

import * as retention from '../../src/r2-cost/retention';
import worker from '../../src/index';
import { MockD1, MockR2 } from '../helpers/mocks';

describe('scheduled() → purgeTombstones integration', () => {
  let db: MockD1;
  const NOW_SEC = 1_000_000;
  const RETENTION_DAYS = 30; // matches loadR2Config default
  const THRESHOLD = NOW_SEC - RETENTION_DAYS * 86400;

  // Collect ctx.waitUntil promises so tests can await all scheduled tasks to completion.
  // purgeTombstones is now registered via waitUntil (not awaited inline) to allow
  // error-isolation; tests must drain tasks to observe side-effects.
  function makeCtx(tasks: Promise<unknown>[]) {
    return {
      waitUntil: (p: Promise<unknown>) => {
        tasks.push(p);
      },
      passThroughOnException: () => undefined,
    } as never;
  }

  beforeEach(() => {
    db = new MockD1();
    // eslint-disable-next-line no-console
    vi.spyOn(console, 'log').mockImplementation(() => undefined);
    // Stub Date.now so purgeTombstones resolves nowSeconds deterministically.
    vi.spyOn(Date, 'now').mockReturnValue(NOW_SEC * 1000);
  });

  it('skips purge and logs r2_scheduled_skip when env.DB is absent', async () => {
    const consoleSpy = vi.spyOn(console, 'log');

    await worker.scheduled(
      { scheduledTime: Date.now(), cron: '* * * * *', noRetry: () => undefined } as never,
      {} as never,
      { waitUntil: () => undefined, passThroughOnException: () => undefined } as never,
    );

    const calls = consoleSpy.mock.calls.map((c) => String(c[0]));

    expect(calls.some((s) => s.includes('"reason":"no_db_binding"'))).toBe(true);
  });

  it('purges a qualifying r2_objects row via the real scheduled() path', async () => {
    db.seedObject({ id: 1, report_id: 'rpt-1', deleted_at: THRESHOLD - 1 });

    const consoleSpy = vi.spyOn(console, 'log');
    const tasks: Promise<unknown>[] = [];

    await worker.scheduled(
      { scheduledTime: Date.now(), cron: '* * * * *', noRetry: () => undefined } as never,
      { DB: db as never } as never,
      makeCtx(tasks),
    );

    await Promise.allSettled(tasks);

    expect(db.r2Objects).toHaveLength(0);

    const calls = consoleSpy.mock.calls.map((c) => String(c[0]));

    expect(calls.some((s) => s.includes('"objectsPurged":1'))).toBe(true);
  });

  it('keeps an r2_objects row whose pending job is matched by object_id', async () => {
    db.seedObject({ id: 5, report_id: 'rpt-5', deleted_at: THRESHOLD - 1 });
    db.seedCompJob({
      idempotency_key: 'subtract_used_bytes:5',
      job_type: 'subtract_used_bytes',
      object_id: 5,
      status: 'pending',
    });

    const tasks: Promise<unknown>[] = [];

    await worker.scheduled(
      { scheduledTime: Date.now(), cron: '* * * * *', noRetry: () => undefined } as never,
      { DB: db as never } as never,
      makeCtx(tasks),
    );

    await Promise.allSettled(tasks);

    expect(db.r2Objects).toHaveLength(1);
    expect(db.r2Objects[0]!.id).toBe(5);
  });

  it('purges an r2_objects row after its pending job is flipped to done', async () => {
    db.seedObject({ id: 5, report_id: 'rpt-5', deleted_at: THRESHOLD - 1 });
    db.seedCompJob({
      idempotency_key: 'subtract_used_bytes:5',
      job_type: 'subtract_used_bytes',
      object_id: 5,
      status: 'done',
    });

    const tasks: Promise<unknown>[] = [];

    await worker.scheduled(
      { scheduledTime: Date.now(), cron: '* * * * *', noRetry: () => undefined } as never,
      { DB: db as never } as never,
      makeCtx(tasks),
    );

    await Promise.allSettled(tasks);

    expect(db.r2Objects).toHaveLength(0);
  });
});

describe('scheduled() → runBackfill integration', () => {
  let db: MockD1;
  let bucket: MockR2;

  // Collect ctx.waitUntil promises so the test can await backfill completion
  // deterministically (no setTimeout race). scheduled() schedules both
  // runBackfill and runCompensationConsumer via waitUntil.
  function makeCtx(tasks: Promise<unknown>[]) {
    return {
      waitUntil: (p: Promise<unknown>) => {
        tasks.push(p);
      },
      passThroughOnException: () => undefined,
    } as never;
  }

  beforeEach(() => {
    db = new MockD1();
    bucket = new MockR2();
    db.seedStorageUsage('qa-assistant-reports', 0, 0);
    // eslint-disable-next-line no-console
    vi.spyOn(console, 'log').mockImplementation(() => undefined);
    vi.spyOn(Date, 'now').mockReturnValue(1_000_000 * 1000);
  });

  it('runs runBackfill via scheduled when backfill_state is pending', async () => {
    db.seedBackfillState({
      cursor: null,
      walk_sum_bytes: 0,
      walk_object_count: 0,
      status: 'pending',
    });
    await bucket.put('reports/r1/packet.json', new Uint8Array(100).buffer);

    const tasks: Promise<unknown>[] = [];

    await worker.scheduled(
      { scheduledTime: Date.now(), cron: '* * * * *', noRetry: () => undefined } as never,
      { DB: db as never, REPORTS_BUCKET: bucket as never } as never,
      makeCtx(tasks),
    );

    await Promise.allSettled(tasks);

    expect(db.backfillState?.status).toBe('done');
    expect(db.getStorageUsage('qa-assistant-reports')?.used_bytes).toBe(100);
  });

  it('skips runBackfill (no-op) when backfill_state is done', async () => {
    db.seedBackfillState({
      cursor: null,
      walk_sum_bytes: 500,
      walk_object_count: 2,
      status: 'done',
    });
    db.seedStorageUsage('qa-assistant-reports', 500, 0);

    const tasks: Promise<unknown>[] = [];

    await worker.scheduled(
      { scheduledTime: Date.now(), cron: '* * * * *', noRetry: () => undefined } as never,
      { DB: db as never, REPORTS_BUCKET: bucket as never } as never,
      makeCtx(tasks),
    );

    await Promise.allSettled(tasks);

    // used_bytes unchanged — runBackfill returned early on status='done'
    expect(db.getStorageUsage('qa-assistant-reports')?.used_bytes).toBe(500);
    expect(db.backfillState?.status).toBe('done');
  });
});

describe('scheduled() — error isolation: purge failure does not prevent consumer registration', () => {
  let db: MockD1;

  function makeCtx(tasks: Promise<unknown>[]) {
    return {
      waitUntil: (p: Promise<unknown>) => {
        tasks.push(p);
      },
      passThroughOnException: () => undefined,
    } as never;
  }

  beforeEach(() => {
    db = new MockD1();
    vi.spyOn(console, 'log').mockImplementation(() => undefined);
    vi.spyOn(console, 'warn').mockImplementation(() => undefined);
    vi.spyOn(Date, 'now').mockReturnValue(1_000_000 * 1000);
  });

  it('registers the compensation consumer via waitUntil even when purgeTombstones rejects', async () => {
    vi.spyOn(retention, 'purgeTombstones').mockRejectedValueOnce(
      new Error('DB purge exploded'),
    );

    const tasks: Promise<unknown>[] = [];

    await worker.scheduled(
      { scheduledTime: Date.now(), cron: '* * * * *', noRetry: () => undefined } as never,
      { DB: db as never } as never,
      makeCtx(tasks),
    );

    // The consumer must have been registered (tasks.length >= 1) despite purge failure.
    expect(tasks.length).toBeGreaterThanOrEqual(1);
  });
});
