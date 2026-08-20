import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import type { R2CostConfig } from '../../src/r2-cost/config';
import { runCompensationConsumer } from '../../src/r2-cost/consumer';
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

// 테스트가 청구 기간 키를 '2026-06'으로 고정 서술하므로, 실제 달력과 무관하게
// derivePeriodKey가 같은 키를 만들도록 시스템 시각을 그 기간 안으로 고정한다.
beforeEach(() => {
  vi.useFakeTimers({ shouldAdvanceTime: true });
  vi.setSystemTime(new Date('2026-06-15T00:00:00Z'));
});

afterEach(() => {
  vi.useRealTimers();
});

describe('runCompensationConsumer — claim loop', () => {
  let db: MockD1;
  let bucket: MockR2;

  beforeEach(() => {
    db = new MockD1();
    db.seedStorageUsage('qa-assistant-reports', 0, 0);
    bucket = new MockR2();
  });

  it('does nothing when there are no claimable jobs', async () => {
    await expect(
      runCompensationConsumer(db as never, bucket as never, makeCfg()),
    ).resolves.not.toThrow();
  });

  it('claims a pending job and marks it done (add_used_bytes path)', async () => {
    db.seedStorageUsage('qa-assistant-reports', 100, 0);
    db.seedCompJob({
      idempotency_key: 'add_used_bytes:corrective:k1',
      job_type: 'add_used_bytes',
      status: 'pending',
      next_attempt_at_override: 0,
      payload_json_override: JSON.stringify({
        size_bytes: 50,
        bucket_name: 'qa-assistant-reports',
      }),
    });

    await runCompensationConsumer(db as never, bucket as never, makeCfg());

    expect(db.compJobs[0].status).toBe('done');
    expect(db.getStorageUsage('qa-assistant-reports')?.used_bytes).toBe(150);
  });

  it('stale-running job is reclaimed and only one winner updates it', async () => {
    db.seedStorageUsage('qa-assistant-reports', 200, 0);
    db.seedCompJob({
      idempotency_key: 'add_used_bytes:stale',
      job_type: 'add_used_bytes',
      status: 'running',
      running_since_override: 0, // very stale
      payload_json_override: JSON.stringify({
        size_bytes: 10,
        bucket_name: 'qa-assistant-reports',
      }),
    });

    // Simulate two concurrent consumers: run sequentially (JS serializes).
    // The first wins (changes=1); the second finds job already done (changes=0 on claim).
    await runCompensationConsumer(db as never, bucket as never, makeCfg());

    // After the first consumer ran, status=done.
    expect(db.compJobs[0].status).toBe('done');

    // Run a second consumer tick — the job is done, not claimable.
    const usageBefore = db.getStorageUsage('qa-assistant-reports')?.used_bytes;
    await runCompensationConsumer(db as never, bucket as never, makeCfg());
    expect(db.getStorageUsage('qa-assistant-reports')?.used_bytes).toBe(usageBefore); // no double-apply
  });
});

describe('runCompensationConsumer — job-type playbook', () => {
  let db: MockD1;
  let bucket: MockR2;
  const cfg = makeCfg();

  beforeEach(() => {
    db = new MockD1();
    db.seedStorageUsage('qa-assistant-reports', 1000, 0);
    bucket = new MockR2();
  });

  // ── subtract_used_bytes ───────────────────────────────────────────
  it('subtract_used_bytes: soft-deletes the r2_objects row and decrements used_bytes', async () => {
    db.seedObject({
      id: 7,
      report_id: 'r1',
      deleted_at: null,
      object_key: 'reports/r1/packet.json',
      size_bytes: 200,
    });
    db.seedCompJob({
      idempotency_key: 'subtract_used_bytes:7',
      job_type: 'subtract_used_bytes',
      report_id: 'r1',
      object_id: 7,
      status: 'pending',
      next_attempt_at_override: 0,
      payload_json_override: JSON.stringify({
        size_bytes: 200,
        bucket_name: 'qa-assistant-reports',
        object_id: 7,
      }),
    });

    await runCompensationConsumer(db as never, bucket as never, cfg);

    expect(db.compJobs[0].status).toBe('done');
    expect(db.r2Objects.find((o) => o.id === 7)?.deleted_at).not.toBeNull();
    expect(db.getStorageUsage('qa-assistant-reports')?.used_bytes).toBe(800);
  });

  it('subtract_used_bytes: idempotent — second run is a no-op (applied-log fence)', async () => {
    db.seedObject({
      id: 8,
      report_id: 'r1',
      deleted_at: null,
      object_key: 'reports/r1/report.json',
      size_bytes: 100,
    });
    db.seedCompJob({
      idempotency_key: 'subtract_used_bytes:8',
      job_type: 'subtract_used_bytes',
      report_id: 'r1',
      object_id: 8,
      status: 'pending',
      next_attempt_at_override: 0,
      payload_json_override: JSON.stringify({
        size_bytes: 100,
        bucket_name: 'qa-assistant-reports',
        object_id: 8,
      }),
    });

    await runCompensationConsumer(db as never, bucket as never, cfg);

    const usageAfterFirst = db.getStorageUsage('qa-assistant-reports')?.used_bytes;

    // Manually re-queue (simulate a retry arriving after the applied-log is present).
    db.compJobs[0].status = 'pending';
    db.compJobs[0].next_attempt_at = 0;

    await runCompensationConsumer(db as never, bucket as never, cfg);

    expect(db.getStorageUsage('qa-assistant-reports')?.used_bytes).toBe(usageAfterFirst);
  });

  it('subtract_used_bytes: deferred while report has a non-stale claim', async () => {
    const nowSec = Math.floor(Date.now() / 1000);
    db.seedReport({ report_id: 'r1', cleanup_claimed_at: nowSec });
    db.seedObject({
      id: 9,
      report_id: 'r1',
      deleted_at: null,
      object_key: 'reports/r1/screenshot',
      size_bytes: 50,
    });
    db.seedCompJob({
      idempotency_key: 'subtract_used_bytes:9',
      job_type: 'subtract_used_bytes',
      report_id: 'r1',
      object_id: 9,
      status: 'pending',
      next_attempt_at_override: 0,
      payload_json_override: JSON.stringify({
        size_bytes: 50,
        bucket_name: 'qa-assistant-reports',
        object_id: 9,
      }),
    });

    await runCompensationConsumer(db as never, bucket as never, cfg);

    // Job must remain pending (deferred), used_bytes unchanged.
    expect(db.compJobs[0].status).toBe('pending');
    expect(db.getStorageUsage('qa-assistant-reports')?.used_bytes).toBe(1000);
  });

  // ── delete_objects ────────────────────────────────────────────────
  it('delete_objects: drains R2 object and soft-deletes the D1 row', async () => {
    await bucket.put('reports/r1/packet.json', 'data');
    db.seedObject({
      id: 2,
      report_id: 'r1',
      deleted_at: null,
      object_key: 'reports/r1/packet.json',
      size_bytes: 4,
    });
    db.seedCompJob({
      idempotency_key: 'delete_objects:reports/r1/packet.json',
      job_type: 'delete_objects',
      report_id: 'r1',
      status: 'pending',
      next_attempt_at_override: 0,
      payload_json_override: JSON.stringify({ object_key: 'reports/r1/packet.json' }),
    });

    await runCompensationConsumer(db as never, bucket as never, cfg);

    expect(db.compJobs[0].status).toBe('done');
    // R2 object deleted.
    expect(bucket.objects.has('reports/r1/packet.json')).toBe(false);
    // D1 row soft-deleted.
    expect(
      db.r2Objects.find((o) => o.object_key === 'reports/r1/packet.json')?.deleted_at,
    ).not.toBeNull();
  });

  it('delete_objects: idempotent when R2 key already missing', async () => {
    // No R2 object — should not throw.
    db.seedCompJob({
      idempotency_key: 'delete_objects:reports/r1/gone.json',
      job_type: 'delete_objects',
      status: 'pending',
      next_attempt_at_override: 0,
      payload_json_override: JSON.stringify({ object_key: 'reports/r1/gone.json' }),
    });

    await expect(
      runCompensationConsumer(db as never, bucket as never, cfg),
    ).resolves.not.toThrow();
    expect(db.compJobs[0].status).toBe('done');
  });

  // ── release_storage_reservation ──────────────────────────────────
  it('release_storage_reservation: decrements reserved_bytes', async () => {
    db.seedStorageUsage('qa-assistant-reports', 0, 500);
    db.seedCompJob({
      idempotency_key: 'release_storage:req1:abort',
      job_type: 'release_storage_reservation',
      status: 'pending',
      next_attempt_at_override: 0,
      payload_json_override: JSON.stringify({
        bytes_to_release: 200,
        bucket_name: 'qa-assistant-reports',
      }),
    });

    await runCompensationConsumer(db as never, bucket as never, cfg);

    expect(db.compJobs[0].status).toBe('done');
    expect(db.getStorageUsage('qa-assistant-reports')?.reserved_bytes).toBe(300);
  });

  // ── release_class_a_operation ─────────────────────────────────────
  it('release_class_a_operation: decrements class_a_used using payload period_key', async () => {
    db.operationUsage.set('2026-05', {
      period_key: '2026-05',
      class_a_used: 100,
      class_b_used: 0,
      updated_at: 0,
    });
    db.seedCompJob({
      idempotency_key: 'release_class_a:req1:over_reservation',
      job_type: 'release_class_a_operation',
      status: 'pending',
      next_attempt_at_override: 0,
      payload_json_override: JSON.stringify({ release_count: 5, period_key: '2026-05' }),
    });

    await runCompensationConsumer(db as never, bucket as never, cfg);

    expect(db.compJobs[0].status).toBe('done');
    expect(db.operationUsage.get('2026-05')?.class_a_used).toBe(95);
  });

  it('release_class_a_operation: uses payload period_key (not current period)', async () => {
    // Job was queued in period '2026-05'; consumer runs in '2026-06'.
    // The decrement must hit '2026-05', not '2026-06'.
    db.operationUsage.set('2026-05', {
      period_key: '2026-05',
      class_a_used: 50,
      class_b_used: 0,
      updated_at: 0,
    });
    db.operationUsage.set('2026-06', {
      period_key: '2026-06',
      class_a_used: 10,
      class_b_used: 0,
      updated_at: 0,
    });
    db.seedCompJob({
      idempotency_key: 'release_class_a:old',
      job_type: 'release_class_a_operation',
      status: 'pending',
      next_attempt_at_override: 0,
      payload_json_override: JSON.stringify({ release_count: 3, period_key: '2026-05' }),
    });

    await runCompensationConsumer(db as never, bucket as never, cfg);

    expect(db.operationUsage.get('2026-05')?.class_a_used).toBe(47);
    expect(db.operationUsage.get('2026-06')?.class_a_used).toBe(10); // untouched
  });

  // ── release_class_b_operation ─────────────────────────────────────
  it('release_class_b_operation: decrements class_b_used', async () => {
    db.operationUsage.set('2026-06', {
      period_key: '2026-06',
      class_a_used: 0,
      class_b_used: 30,
      updated_at: 0,
    });
    db.seedCompJob({
      idempotency_key: 'release_class_b:req2',
      job_type: 'release_class_b_operation',
      status: 'pending',
      next_attempt_at_override: 0,
      payload_json_override: JSON.stringify({ release_count: 10, period_key: '2026-06' }),
    });

    await runCompensationConsumer(db as never, bucket as never, cfg);

    expect(db.compJobs[0].status).toBe('done');
    expect(db.operationUsage.get('2026-06')?.class_b_used).toBe(20);
  });

  // ── reconcile_usage ───────────────────────────────────────────────
  it('reconcile_usage: alert-only — emits r2_storage_drift_detected, does NOT mutate used_bytes', async () => {
    const consoleSpy = vi.spyOn(console, 'log');
    db.operationUsage.set('2026-06', {
      period_key: '2026-06',
      class_a_used: 0,
      class_b_used: 0,
      updated_at: 0,
    });
    db.seedCompJob({
      idempotency_key: 'reconcile:orphan:k1',
      job_type: 'reconcile_usage',
      status: 'pending',
      next_attempt_at_override: 0,
      payload_json_override: JSON.stringify({
        kind: 'orphan_object',
        object_key: 'orphan/key',
      }),
    });
    // Seed a small R2 object in the mock bucket for bucket.list() to return.
    await bucket.put('orphan/key', 'small');

    await runCompensationConsumer(
      db as never,
      bucket as never,
      makeCfg({ classBMonthlyLimit: 9_000_000 }),
    );

    expect(db.compJobs[0].status).toBe('done');
    // used_bytes not mutated.
    expect(db.getStorageUsage('qa-assistant-reports')?.used_bytes).toBe(1000);
    // Drift event emitted.
    const calls = consoleSpy.mock.calls.map((c) => String(c[0]));
    const driftCall = calls.find((c) => c.includes('r2_storage_drift_detected'));
    expect(driftCall).toBeDefined();
    consoleSpy.mockRestore();
  });

  it('reconcile_usage: defers to next tick when Class B reservation rejects', async () => {
    db.operationUsage.set('2026-06', {
      period_key: '2026-06',
      class_a_used: 0,
      class_b_used: 9_000_000,
      updated_at: 0,
    });
    db.seedCompJob({
      idempotency_key: 'reconcile:low-cap',
      job_type: 'reconcile_usage',
      status: 'pending',
      next_attempt_at_override: 0,
      payload_json_override: JSON.stringify({ kind: 'orphan_object', object_key: 'x' }),
    });

    await runCompensationConsumer(
      db as never,
      bucket as never,
      makeCfg({ classBMonthlyLimit: 9_000_000 }),
    );

    // Status stays pending (deferred).
    expect(db.compJobs[0].status).toBe('pending');
  });

  // ── transient failure / permanent failure ─────────────────────────
  it('transient D1 batch failure sets status=pending with next_attempt_at advanced and running_since cleared', async () => {
    // Inject a batch failure by calling db.failNextBatch() (additive mock hook — see Task 1 Step 3(d)).
    // The consumer's processJob catches the thrown error and calls handleJobFailure → markTransient.
    db.seedCompJob({
      idempotency_key: 'subtract_used_bytes:batch-fail',
      job_type: 'subtract_used_bytes',
      report_id: null,
      object_id: 42,
      status: 'pending',
      next_attempt_at_override: 0,
      attempts_override: 0,
      payload_json_override: JSON.stringify({
        size_bytes: 100,
        bucket_name: 'qa-assistant-reports',
        object_id: 42,
      }),
    });
    db.seedObject({
      id: 42,
      report_id: 'r1',
      deleted_at: null,
      object_key: 'reports/r1/x.json',
      size_bytes: 100,
    });

    db.failNextBatch(); // hook: next db.batch() call throws an Error

    const nowBefore = Math.floor(Date.now() / 1000);

    await runCompensationConsumer(db as never, bucket as never, cfg);

    const job = db.compJobs[0];

    expect(job.status).toBe('pending');
    expect(job.running_since).toBeNull();
    // next_attempt_at must be advanced by at least 60 seconds (backoff for attempts=1 after claim).
    expect(job.next_attempt_at).toBeGreaterThan(nowBefore + 59);
  });

  it('transient failure after attempts reaches compensationMaxAttempts → status=failed + r2_compensation_failed event', async () => {
    const consoleSpy = vi.spyOn(console, 'log');
    db.seedCompJob({
      idempotency_key: 'subtract_used_bytes:final-fail',
      job_type: 'subtract_used_bytes',
      report_id: null,
      object_id: 55,
      status: 'pending',
      next_attempt_at_override: 0,
      // attempts already at max — claim UPDATE adds 1 more, so handleJobFailure will see attempts >= max.
      attempts_override: cfg.compensationMaxAttempts,
      payload_json_override: JSON.stringify({
        size_bytes: 100,
        bucket_name: 'qa-assistant-reports',
        object_id: 55,
      }),
    });
    db.seedObject({
      id: 55,
      report_id: 'r1',
      deleted_at: null,
      object_key: 'reports/r1/y.json',
      size_bytes: 100,
    });

    db.failNextBatch(); // force failure path

    await runCompensationConsumer(db as never, bucket as never, cfg);

    expect(db.compJobs[0].status).toBe('failed');
    const calls = consoleSpy.mock.calls.map((c) => String(c[0]));
    expect(calls.find((c) => c.includes('r2_compensation_failed'))).toBeDefined();
    consoleSpy.mockRestore();
  });

  it('permanent failure after compensationMaxAttempts: status=failed + event emitted', async () => {
    const consoleSpy = vi.spyOn(console, 'log');

    // Reset and use an unhandled job_type with attempts at limit.
    db.seedCompJob({
      idempotency_key: 'unknown_type:perm',
      job_type: 'unknown_job_type_for_testing' as never,
      status: 'pending',
      next_attempt_at_override: 0,
      attempts_override: cfg.compensationMaxAttempts,
      payload_json_override: '{}',
    });

    await runCompensationConsumer(db as never, bucket as never, cfg);

    expect(db.compJobs[0].status).toBe('failed');
    const calls = consoleSpy.mock.calls.map((c) => String(c[0]));
    expect(calls.find((c) => c.includes('r2_compensation_failed'))).toBeDefined();
    consoleSpy.mockRestore();
  });

  // ── double-apply corrective ───────────────────────────────────────
  it('double-apply on subtract_used_bytes: pre-batch SELECT finds applied row → mark-done-only (no corrective)', async () => {
    const consoleSpy = vi.spyOn(console, 'log');
    // Pre-insert the applied-log row so the pre-batch SELECT returns a row.
    db.compApplied.add('subtract_used_bytes:77');
    db.seedObject({
      id: 77,
      report_id: 'r1',
      deleted_at: null,
      object_key: 'reports/r1/pk.json',
      size_bytes: 100,
    });
    db.seedCompJob({
      idempotency_key: 'subtract_used_bytes:77',
      job_type: 'subtract_used_bytes',
      report_id: 'r1',
      object_id: 77,
      status: 'pending',
      next_attempt_at_override: 0,
      payload_json_override: JSON.stringify({
        size_bytes: 100,
        bucket_name: 'qa-assistant-reports',
        object_id: 77,
      }),
    });

    await runCompensationConsumer(db as never, bucket as never, cfg);

    // Job goes to done (already-applied path).
    expect(db.compJobs[0].status).toBe('done');
    // No mutation to used_bytes (already-applied path — mark-done only).
    expect(db.getStorageUsage('qa-assistant-reports')?.used_bytes).toBe(1000);

    consoleSpy.mockRestore();
  });

  it('double-apply race: pre-batch SELECT returns null BUT in-batch INSERT returns changes=0 → emits event + enqueues corrective add_used_bytes', async () => {
    const consoleSpy = vi.spyOn(console, 'log');
    db.seedObject({
      id: 99,
      report_id: 'r1',
      deleted_at: null,
      object_key: 'reports/r1/race.json',
      size_bytes: 75,
    });
    db.seedCompJob({
      idempotency_key: 'subtract_used_bytes:99',
      job_type: 'subtract_used_bytes',
      report_id: 'r1',
      object_id: 99,
      status: 'pending',
      next_attempt_at_override: 0,
      payload_json_override: JSON.stringify({
        size_bytes: 75,
        bucket_name: 'qa-assistant-reports',
        object_id: 99,
      }),
    });

    // Simulate the race: pre-batch SELECT will return null (compApplied does NOT
    // have the key yet), but we hook the mock to add the key just before the batch
    // runs so the in-batch INSERT returns changes=0.
    // The simplest way is to add the key to compApplied now (before the consumer
    // runs), because the mock's `first()` for the applied-log SELECT uses the same
    // Set as `run()`. To separate the two, we temporarily monkey-patch first():
    const originalFirst = db.first.bind(db);
    let intercepted = false;
    db.first = async <T>(query: string, values: unknown[]): Promise<T | null> => {
      if (query.includes('FROM r2_compensation_applied') && !intercepted) {
        intercepted = true;
        // Return null for the pre-batch SELECT (simulating "not applied yet").
        return null as T | null;
      }
      return originalFirst<T>(query, values);
    };
    // Now add the key to compApplied so the in-batch INSERT returns changes=0.
    db.compApplied.add('subtract_used_bytes:99');

    await runCompensationConsumer(db as never, bucket as never, cfg);

    // Job went to done (the mark-done inside the batch ran).
    expect(db.compJobs[0].status).toBe('done');

    // Corrective add_used_bytes enqueued.
    const corrective = db.compJobs.find(
      (j) => j.idempotency_key === 'corrective:subtract_used_bytes:99',
    );
    expect(corrective).toBeDefined();
    expect(corrective?.job_type).toBe('add_used_bytes');

    // Event emitted.
    const calls = consoleSpy.mock.calls.map((c) => String(c[0]));
    expect(calls.find((c) => c.includes('r2_compensation_double_apply'))).toBeDefined();

    consoleSpy.mockRestore();
  });
});

describe('scheduled() wiring', () => {
  it('exported default has a scheduled() method', async () => {
    const { default: worker } = await import('../../src/index');

    expect(typeof (worker as { scheduled?: unknown }).scheduled).toBe('function');
  });
});

describe('runCompensationConsumer — rebuild_from_r2', () => {
  let db: MockD1;
  let bucket: MockR2;
  const cfg = makeCfg();

  beforeEach(async () => {
    db = new MockD1();
    db.seedStorageUsage('qa-assistant-reports', 0, 0);
    bucket = new MockR2();
    // Seed operation usage for period key derivation.
    db.operationUsage.set('2026-06', {
      period_key: '2026-06',
      class_a_used: 0,
      class_b_used: 0,
      updated_at: 0,
    });
  });

  it('rebuild: UPSERTs r2_objects from bucket, resets reserved_bytes=0, sets used_bytes to live sum', async () => {
    // Seed R2 objects.
    await bucket.put('reports/r1/packet.json', 'data-100');
    await bucket.put('reports/r1/report.json', 'data-200');

    // Seed a stale D1 row absent from R2 (should be soft-deleted).
    db.seedObject({
      id: 1,
      report_id: 'r1',
      deleted_at: null,
      object_key: 'reports/r1/old-screenshot',
      size_bytes: 500,
    });
    db.seedStorageUsage('qa-assistant-reports', 500, 50); // old state

    // Enqueue the rebuild job.
    db.seedCompJob({
      idempotency_key: 'rebuild:1',
      job_type: 'rebuild_from_r2',
      status: 'pending',
      next_attempt_at_override: 0,
      payload_json_override: '{}',
    });

    await runCompensationConsumer(db as never, bucket as never, cfg);

    expect(db.compJobs[0].status).toBe('done');

    // r2_objects: packet.json + report.json inserted; old-screenshot soft-deleted.
    expect(
      db.r2Objects.find((o) => o.object_key === 'reports/r1/packet.json')?.deleted_at,
    ).toBeNull();
    expect(
      db.r2Objects.find((o) => o.object_key === 'reports/r1/report.json')?.deleted_at,
    ).toBeNull();
    expect(
      db.r2Objects.find((o) => o.object_key === 'reports/r1/old-screenshot')?.deleted_at,
    ).not.toBeNull();

    // reserved_bytes reset to 0.
    expect(db.getStorageUsage('qa-assistant-reports')?.reserved_bytes).toBe(0);
    // used_bytes = size of 'data-100' + 'data-200' strings (8 + 8 = 16 chars encoded as UTF-8).
    const packetSize = new TextEncoder().encode('data-100').byteLength;
    const reportSize = new TextEncoder().encode('data-200').byteLength;
    expect(db.getStorageUsage('qa-assistant-reports')?.used_bytes).toBe(
      packetSize + reportSize,
    );
  });

  it('rebuild: single-flight — defers when a counter-mutating job is pending', async () => {
    db.seedCompJob({
      idempotency_key: 'rebuild:1',
      job_type: 'rebuild_from_r2',
      status: 'pending',
      next_attempt_at_override: 0,
      payload_json_override: '{}',
    });
    const rebuildId = db.compJobs[0].id;

    // Another pending counter-mutating job.
    db.seedCompJob({
      idempotency_key: 'subtract_used_bytes:9',
      job_type: 'subtract_used_bytes',
      status: 'pending',
    });

    await runCompensationConsumer(db as never, bucket as never, cfg);

    // Rebuild deferred — stays pending (status reverted to pending via markTransient).
    const rebuildJob = db.compJobs.find((j) => j.id === rebuildId);
    expect(rebuildJob?.status).toBe('pending');
    // used_bytes unchanged.
    expect(db.getStorageUsage('qa-assistant-reports')?.used_bytes).toBe(0);
  });

  it('rebuild: delta-abort — emits r2_rebuild_delta_exceeded, marks job FAILED (terminal), writes nothing', async () => {
    // Use a delta > 50% of storageSoftLimitBytes (8 GiB → threshold 4 GiB).
    // old = 8 GiB, new = 0 → delta = 8 GiB > 4 GiB → abort.
    const eightGib = 8_589_934_592;
    db.seedStorageUsage('qa-assistant-reports', eightGib, 0);

    const consoleSpy = (await import('vitest')).vi.spyOn(console, 'log');

    db.seedCompJob({
      idempotency_key: 'rebuild:delta',
      job_type: 'rebuild_from_r2',
      status: 'pending',
      next_attempt_at_override: 0,
      payload_json_override: '{}',
    });

    await runCompensationConsumer(db as never, bucket as never, cfg);

    const calls = consoleSpy.mock.calls.map((c) => String(c[0]));
    expect(calls.find((c) => c.includes('r2_rebuild_delta_exceeded'))).toBeDefined();

    // used_bytes NOT changed (still 8 GiB) — abort wrote nothing.
    expect(db.getStorageUsage('qa-assistant-reports')?.used_bytes).toBe(eightGib);

    // Job must be marked FAILED (terminal), not pending/transient — prevents infinite re-walk.
    expect(db.compJobs.find((j) => j.idempotency_key === 'rebuild:delta')?.status).toBe(
      'failed',
    );

    consoleSpy.mockRestore();
  });

  it('rebuild: orphan key enqueues reconcile_usage with orphan_object kind', async () => {
    await bucket.put('no-prefix/orphan-key', 'small');

    db.seedCompJob({
      idempotency_key: 'rebuild:orphan',
      job_type: 'rebuild_from_r2',
      status: 'pending',
      next_attempt_at_override: 0,
      payload_json_override: '{}',
    });

    await runCompensationConsumer(db as never, bucket as never, cfg);

    const orphanJob = db.compJobs.find((j) => j.job_type === 'reconcile_usage');
    expect(orphanJob).toBeDefined();
    expect(orphanJob?.payload_json).toContain('orphan_object');

    // The object is still inserted with report_id=NULL.
    const obj = db.r2Objects.find((o) => o.object_key === 'no-prefix/orphan-key');
    expect(obj?.report_id).toBeNull();
  });
});

// ── BUG 1: off-by-one in permanent-failure budget ─────────────────────────
describe('runCompensationConsumer — permanent failure off-by-one (BUG 1)', () => {
  let db: MockD1;
  let bucket: MockR2;
  const cfg = makeCfg();

  beforeEach(() => {
    db = new MockD1();
    db.seedStorageUsage('qa-assistant-reports', 1000, 0);
    bucket = new MockR2();
  });

  it('job whose post-claim attempts reaches compensationMaxAttempts is marked failed (not transient)', async () => {
    // The job starts at attempts = compensationMaxAttempts - 1 (pre-claim).
    // After the claim UPDATE (attempts + 1 in DB), the in-memory job object still
    // holds the pre-claim value. handleJobFailure must compare using the POST-claim
    // attempt count, so attempts = compensationMaxAttempts → status must be 'failed'.
    const consoleSpy = vi.spyOn(console, 'log');

    db.seedCompJob({
      idempotency_key: 'unknown_type:off-by-one',
      job_type: 'unknown_job_type_for_testing' as never,
      status: 'pending',
      next_attempt_at_override: 0,
      // pre-claim attempts = max - 1; after claim it becomes max → must be permanent failure.
      attempts_override: cfg.compensationMaxAttempts - 1,
      payload_json_override: '{}',
    });

    await runCompensationConsumer(db as never, bucket as never, cfg);

    expect(db.compJobs[0].status).toBe('failed');
    const calls = consoleSpy.mock.calls.map((c) => String(c[0]));
    expect(calls.find((c) => c.includes('r2_compensation_failed'))).toBeDefined();

    consoleSpy.mockRestore();
  });

  it('job gets EXACTLY compensationMaxAttempts processing attempts before being marked failed', async () => {
    // Each consumer tick attempts once.
    // With compensationMaxAttempts = 3 (overridden), the job should fail on the 3rd
    // processing attempt (attempts goes 0→1, 1→2, 2→3 = max → failed on 3rd tick).
    const smallMaxCfg = makeCfg({ compensationMaxAttempts: 3 });

    db.seedCompJob({
      idempotency_key: 'unknown_type:exact-count',
      job_type: 'unknown_job_type_for_testing' as never,
      status: 'pending',
      next_attempt_at_override: 0,
      attempts_override: 0,
      payload_json_override: '{}',
    });

    // Tick 1: attempts 0 → 1 (post-claim). 1 < 3 → transient.
    await runCompensationConsumer(db as never, bucket as never, smallMaxCfg);
    expect(db.compJobs[0].status).toBe('pending');

    // Re-queue for tick 2.
    db.compJobs[0].next_attempt_at = 0;

    // Tick 2: attempts 1 → 2 (post-claim). 2 < 3 → transient.
    await runCompensationConsumer(db as never, bucket as never, smallMaxCfg);
    expect(db.compJobs[0].status).toBe('pending');

    // Re-queue for tick 3.
    db.compJobs[0].next_attempt_at = 0;

    // Tick 3: attempts 2 → 3 (post-claim). 3 >= 3 → MUST be failed.
    await runCompensationConsumer(db as never, bucket as never, smallMaxCfg);
    expect(db.compJobs[0].status).toBe('failed');

    // The DB record should show exactly compensationMaxAttempts total attempts.
    expect(db.compJobs[0].attempts).toBe(smallMaxCfg.compensationMaxAttempts);
  });
});

// ── BUG 2: reconcile_usage walks only first 1000 objects ──────────────────
describe('runCompensationConsumer — reconcile_usage cursor loop (BUG 2)', () => {
  let db: MockD1;
  let bucket: MockR2;

  beforeEach(() => {
    db = new MockD1();
    db.seedStorageUsage('qa-assistant-reports', 0, 0);
    bucket = new MockR2();
    db.operationUsage.set('2026-06', {
      period_key: '2026-06',
      class_a_used: 0,
      class_b_used: 0,
      updated_at: 0,
    });
  });

  it('walks all objects across 2 truncated pages — no false drift when D1 matches full sum', async () => {
    // Seed 1001 objects across 2 pages so that bucket.list({ limit: 1000 }) is truncated.
    // Each object value is 'x' (1 byte).
    for (let i = 0; i < 1001; i += 1) {
      // eslint-disable-next-line no-await-in-loop
      await bucket.put(`reports/r${i}/packet.json`, 'x');
    }

    // D1 used_bytes matches the full sum: 1001 bytes.
    db.seedStorageUsage('qa-assistant-reports', 1001, 0);

    db.seedCompJob({
      idempotency_key: 'reconcile:multi-page',
      job_type: 'reconcile_usage',
      status: 'pending',
      next_attempt_at_override: 0,
      payload_json_override: JSON.stringify({ kind: 'orphan_object', object_key: 'x' }),
    });

    const consoleSpy = vi.spyOn(console, 'log');

    await runCompensationConsumer(
      db as never,
      bucket as never,
      makeCfg({ classBMonthlyLimit: 9_000_000 }),
    );

    expect(db.compJobs[0].status).toBe('done');

    // Full sum walked → no drift event.
    const calls = consoleSpy.mock.calls.map((c) => String(c[0]));
    expect(calls.find((c) => c.includes('r2_storage_drift_detected'))).toBeUndefined();

    consoleSpy.mockRestore();
  });

  it('reserves Class B for 2 pages (not 1) when bucket spans 2 list() calls', async () => {
    // Seed 1001 objects → 2 list() calls required.
    for (let i = 0; i < 1001; i += 1) {
      // eslint-disable-next-line no-await-in-loop
      await bucket.put(`reports/r${i}/packet.json`, 'x');
    }

    db.seedStorageUsage('qa-assistant-reports', 1001, 0);

    db.seedCompJob({
      idempotency_key: 'reconcile:class-b-pages',
      job_type: 'reconcile_usage',
      status: 'pending',
      next_attempt_at_override: 0,
      payload_json_override: JSON.stringify({ kind: 'orphan_object', object_key: 'x' }),
    });

    await runCompensationConsumer(
      db as never,
      bucket as never,
      makeCfg({ classBMonthlyLimit: 9_000_000 }),
    );

    expect(db.compJobs[0].status).toBe('done');

    // Class B should have been reserved for 2 pages, not 1.
    expect(db.operationUsage.get('2026-06')?.class_b_used).toBe(2);
  });

  it('does NOT emit drift and leaves job retryable when Class B cap is exhausted mid-walk', async () => {
    // 1001 objects → 2 list() calls required (still truncated after page 1).
    for (let i = 0; i < 1001; i += 1) {
      // eslint-disable-next-line no-await-in-loop
      await bucket.put(`reports/r${i}/packet.json`, 'x');
    }

    // D1 used_bytes matches the FULL sum (1001). A complete walk would find no drift.
    db.seedStorageUsage('qa-assistant-reports', 1001, 0);

    // Pre-fill class_b_used to (limit - 1): the first page reservation (+1) succeeds
    // (reaches the cap exactly), but the second page reservation is rejected →
    // the walk stops EARLY while the bucket is still truncated (partial walkSum=1000).
    const classBLimit = 100;

    db.operationUsage.set('2026-06', {
      period_key: '2026-06',
      class_a_used: 0,
      class_b_used: classBLimit - 1,
      updated_at: 0,
    });

    db.seedCompJob({
      idempotency_key: 'reconcile:cap-mid-walk',
      job_type: 'reconcile_usage',
      status: 'pending',
      next_attempt_at_override: 0,
      payload_json_override: JSON.stringify({ kind: 'orphan_object', object_key: 'x' }),
    });

    const consoleSpy = vi.spyOn(console, 'log');

    await runCompensationConsumer(
      db as never,
      bucket as never,
      makeCfg({ classBMonthlyLimit: classBLimit }),
    );

    // No drift conclusion may be drawn from an incomplete (cap-truncated) walk.
    const calls = consoleSpy.mock.calls.map((c) => String(c[0]));
    expect(calls.find((c) => c.includes('r2_storage_drift_detected'))).toBeUndefined();

    // The job must remain retryable (transient) so it re-walks the full bucket next
    // tick — it must NOT be marked done with a partial conclusion.
    expect(db.compJobs[0].status).toBe('pending');

    consoleSpy.mockRestore();
  });
});
