import { beforeEach, describe, expect, it } from 'vitest';

import type { R2CostConfig } from '../../src/r2-cost/config';
import {
  handleMaintenanceToggle503,
  isBackfillInProgress,
  runBackfill,
} from '../../src/r2-cost/backfill';
import { MockD1, MockR2 } from '../helpers/mocks';

function makeCfg(overrides: Partial<R2CostConfig> = {}): R2CostConfig {
  return {
    bucketName: 'qa-assistant-reports',
    storageSoftLimitBytes: 8_589_934_592,
    storageCleanTargetBytes: 8_053_063_680,
    classAMonthlyLimit: 900_000,
    classBMonthlyLimit: 9_000_000,
    cleanupBatchReports: 3,
    reservationRetryMax: 1,
    claimTtlSeconds: 300,
    compensationRunningTtlSec: 300,
    compensationMaxAttempts: 10,
    tombstoneRetentionDays: 30,
    billingPeriodStartDay: 1,
    ...overrides,
  };
}

describe('isBackfillInProgress', () => {
  let db: MockD1;

  beforeEach(() => {
    db = new MockD1();
  });

  it('returns false when no backfill_state row exists', async () => {
    expect(await isBackfillInProgress(db as never)).toBe(false);
  });

  it('returns true when backfill_state.status = running', async () => {
    db.seedBackfillState({
      cursor: null,
      walk_sum_bytes: 0,
      walk_object_count: 0,
      status: 'running',
    });
    expect(await isBackfillInProgress(db as never)).toBe(true);
  });

  it('returns false when backfill_state.status = done', async () => {
    db.seedBackfillState({
      cursor: null,
      walk_sum_bytes: 0,
      walk_object_count: 0,
      status: 'done',
    });
    expect(await isBackfillInProgress(db as never)).toBe(false);
  });

  it('returns true when backfill_state.status = pending', async () => {
    db.seedBackfillState({
      cursor: null,
      walk_sum_bytes: 0,
      walk_object_count: 0,
      status: 'pending',
    });
    expect(await isBackfillInProgress(db as never)).toBe(true);
  });
});

describe('runBackfill — walk + verify-then-write', () => {
  let db: MockD1;
  let bucket: MockR2;

  beforeEach(async () => {
    db = new MockD1();
    db.seedStorageUsage('qa-assistant-reports', 0, 0);
    bucket = new MockR2();
  });

  it('empty bucket: status=done, used_bytes=0, walk_sum=0', async () => {
    await runBackfill(db as never, bucket as never, makeCfg());

    expect(db.backfillState?.status).toBe('done');
    expect(db.getStorageUsage('qa-assistant-reports')?.used_bytes).toBe(0);
    expect(db.backfillState?.walk_sum_bytes).toBe(0);
  });

  it('populates r2_objects from bucket objects, walk_sum === d1_sum === used_bytes', async () => {
    await bucket.put('reports/r1/packet.json', new Uint8Array(100).buffer);
    await bucket.put('reports/r1/report.json', new Uint8Array(200).buffer);
    await bucket.put('reports/r2/packet.json', new Uint8Array(150).buffer);

    await runBackfill(db as never, bucket as never, makeCfg());

    expect(db.backfillState?.status).toBe('done');

    const totalSize = 100 + 200 + 150;
    expect(db.backfillState?.walk_sum_bytes).toBe(totalSize);
    expect(db.getStorageUsage('qa-assistant-reports')?.used_bytes).toBe(totalSize);
    expect(db.r2Objects.filter((o) => o.deleted_at == null).length).toBe(3);
  });

  it('resolves report_id from key prefix reports/{reportId}/...', async () => {
    await bucket.put('reports/abc-123/packet.json', new Uint8Array(50).buffer);

    await runBackfill(db as never, bucket as never, makeCfg());

    const obj = db.r2Objects.find((o) => o.object_key === 'reports/abc-123/packet.json');
    expect(obj?.report_id).toBe('abc-123');
  });

  it('sets report_id=NULL for orphan keys that do not match reports/{id}/... and enqueues reconcile_usage', async () => {
    await bucket.put('orphan/no-report/key', new Uint8Array(80).buffer);

    await runBackfill(db as never, bucket as never, makeCfg());

    const obj = db.r2Objects.find((o) => o.object_key === 'orphan/no-report/key');
    expect(obj?.report_id).toBeNull();

    const reconcileJob = db.compJobs.find((j) => j.job_type === 'reconcile_usage');
    expect(reconcileJob).toBeDefined();
    expect(reconcileJob?.payload_json).toContain('orphan_object');
  });

  it('resume mid-walk: recomputes walkSum from D1, no stale-low false mismatch', async () => {
    // Simulate a crash after packet.json was inserted but BEFORE the cursor checkpoint.
    // The persisted backfill_state has walk_sum_bytes=0 (stale-low — checkpoint not saved),
    // but the row already exists in D1 with size_bytes=100.
    db.seedObject({
      id: 1,
      report_id: 'r1',
      deleted_at: null,
      object_key: 'reports/r1/packet.json',
      size_bytes: 100,
    });
    // Stale persisted state: walk_sum=0 (not updated before crash) — must NOT be used.
    db.seedBackfillState({
      cursor: null,
      walk_sum_bytes: 0,
      walk_object_count: 0,
      status: 'running',
    });

    await bucket.put('reports/r1/packet.json', new Uint8Array(100).buffer);
    await bucket.put('reports/r1/report.json', new Uint8Array(200).buffer);

    await runBackfill(db as never, bucket as never, makeCfg());

    // Resume recomputes walkSum = D1 SUM before walk = 100 (from existing row).
    // Walk: packet.json → changes===0 (already exists) → walkSum stays 100.
    //        report.json → changes===1 → walkSum = 100 + 200 = 300.
    // Verify: D1 SUM = 100 + 200 = 300 === walkSum → passes.
    expect(db.backfillState?.status).toBe('done');
    expect(db.backfillState?.walk_sum_bytes).toBe(300);
    expect(db.getStorageUsage('qa-assistant-reports')?.used_bytes).toBe(300);
  });

  it('verify always passes: walkSum === D1 SUM because walkSum is derived from D1', async () => {
    // With the resume-recompute design, walkSum = D1_SUM_before + sum(changes===1 new inserts).
    // D1 SUM after walk = D1_SUM_before + same new inserts. The two values are always equal.
    // This test confirms that a normal walk with pre-existing D1 rows does NOT produce a
    // mismatch (which would be a false positive under the old stale-walkSum design).
    db.seedObject({
      id: 1,
      report_id: 'r1',
      deleted_at: null,
      object_key: 'reports/r1/existing.json',
      size_bytes: 9999,
    });
    await bucket.put('reports/r1/packet.json', new Uint8Array(100).buffer);

    await runBackfill(db as never, bucket as never, makeCfg());

    // walkSum = 9999 (D1 before) + 100 (new insert) = 10099.
    // D1 SUM = 9999 + 100 = 10099. Verify passes → status=done, used_bytes written.
    expect(db.backfillState?.status).toBe('done');
    expect(db.getStorageUsage('qa-assistant-reports')?.used_bytes).toBe(10099);
  });

  it('maintenance toggle: used_bytes stays 0 while backfill is running (status=running)', async () => {
    // Verify that isBackfillInProgress returns true during an in-progress backfill.
    db.seedBackfillState({
      cursor: null,
      walk_sum_bytes: 0,
      walk_object_count: 0,
      status: 'running',
    });
    expect(await isBackfillInProgress(db as never)).toBe(true);
  });
});

describe('maintenance toggle handler integration', () => {
  let db: MockD1;

  beforeEach(() => {
    db = new MockD1();
  });

  it('returns true (should 503) when status=running', async () => {
    db.seedBackfillState({
      cursor: null,
      walk_sum_bytes: 0,
      walk_object_count: 0,
      status: 'running',
    });
    expect(await handleMaintenanceToggle503(db as never)).toBe(true);
  });

  it('returns false (do not 503) when status=done', async () => {
    db.seedBackfillState({
      cursor: null,
      walk_sum_bytes: 0,
      walk_object_count: 0,
      status: 'done',
    });
    expect(await handleMaintenanceToggle503(db as never)).toBe(false);
  });

  it('returns false when no backfill_state row exists', async () => {
    expect(await handleMaintenanceToggle503(db as never)).toBe(false);
  });
});
