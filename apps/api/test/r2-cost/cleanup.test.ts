import { beforeEach, describe, expect, it, vi } from 'vitest';

import { loadR2Config } from '../../src/r2-cost/config';
import { runCleanup } from '../../src/r2-cost/cleanup';
import { MockD1, MockR2 } from '../helpers/mocks';

// Helper to seed a full report + its r2_objects into MockD1.
// objectSizes: array of size_bytes values — one r2_objects row per entry.
// Objects are immediately seeded into db.r2Objects so the load-objects SELECT
// in runCleanup will find them.
function seedReport(
  db: MockD1,
  opts: {
    reportId: string;
    createdAt: number;
    objectSizes: number[];
  },
): void {
  db.reports.set(opts.reportId, {
    report_id: opts.reportId,
    install_id: 'i1',
    client_upload_id: opts.reportId,
    token_hash: 'th',
    packet_key: `reports/${opts.reportId}/packet.json`,
    report_key: `reports/${opts.reportId}/report.json`,
    screenshot_key: null,
    schema_version: 1,
    screenshot_content_type: null,
    screenshot_byte_length: null,
    project_name: null,
    environment: null,
    page_url: null,
    status: 'active',
    created_at: opts.createdAt,
    expires_at: 9_999_999_999,
    revoked_at: null,
    payload_hash: 'ph',
    screenshot_hash: null,
    deleted_at: null,
    cleanup_claimed_at: null,
    cleanup_claim_id: null,
    pinned_at: null,
  });

  let nextId =
    db.r2Objects.length > 0 ? Math.max(...db.r2Objects.map((o) => o.id)) + 1 : 1;

  opts.objectSizes.forEach((sizeBytes) => {
    db.r2Objects.push({
      id: nextId,
      report_id: opts.reportId,
      object_key: `reports/${opts.reportId}/obj-${nextId}.json`,
      size_bytes: sizeBytes,
      object_role: 'report',
      cleanup_run_id: null,
      created_at: 1,
      deleted_at: null,
    });

    nextId += 1;
  });
}

describe('runCleanup', () => {
  let db: MockD1;
  let bucket: MockR2;
  const cfg = loadR2Config({
    R2_STORAGE_SOFT_LIMIT_BYTES: '1000',
    R2_STORAGE_CLEAN_TARGET_BYTES: '500',
    R2_CLEANUP_BATCH_REPORTS: '3',
    R2_CLASS_A_MONTHLY_LIMIT: '900000',
    R2_CLAIM_TTL_SECONDS: '300',
  });
  const periodKey = '2026-06';
  const nowSeconds = Math.floor(Date.now() / 1000);

  beforeEach(() => {
    db = new MockD1();
    bucket = new MockR2();

    db.seedStorageUsage('qa-assistant-reports', 800, 0);

    db.operationUsage.set(periodKey, {
      period_key: periodKey,
      class_a_used: 0,
      class_b_used: 0,
      updated_at: 0,
    });
  });

  it('frees space and returns bytesFreed', async () => {
    seedReport(db, { reportId: 'rep-1', createdAt: 1_000, objectSizes: [300] });

    const result = await runCleanup(
      db as never,
      bucket as never,
      cfg,
      periodKey,
      nowSeconds,
    );

    expect(result.bytesFreed).toBe(300);
    expect(db.getStorageUsage('qa-assistant-reports')?.used_bytes).toBe(500);

    // Report soft-deleted.
    expect(db.reports.get('rep-1')?.deleted_at).toBeTypeOf('number');
  });

  it('processes oldest reports first (oldest-first ordering)', async () => {
    seedReport(db, { reportId: 'rep-newer', createdAt: 2_000, objectSizes: [100] });
    seedReport(db, { reportId: 'rep-older', createdAt: 1_000, objectSizes: [100] });

    const deletedOrder: string[] = [];
    const origDelete = bucket.delete.bind(bucket);

    vi.spyOn(bucket, 'delete').mockImplementation(async (key: string) => {
      // Extract report id from the key (format: reports/<reportId>/...).
      const parts = key.split('/');

      if (parts[1] && !deletedOrder.includes(parts[1])) {
        deletedOrder.push(parts[1]);
      }

      return origDelete(key);
    });

    await runCleanup(db as never, bucket as never, cfg, periodKey, nowSeconds);

    // Older report's objects deleted first.
    expect(deletedOrder[0]).toBe('rep-older');
  });

  it('stops when tracked usage falls below cleanTargetBytes', async () => {
    // used_bytes=800, cleanTarget=500.
    // rep-1 (200 bytes) brings usage to 600 — still above 500.
    // rep-2 (200 bytes) brings usage to 400 — below 500, stop.
    seedReport(db, { reportId: 'rep-1', createdAt: 1_000, objectSizes: [200] });
    seedReport(db, { reportId: 'rep-2', createdAt: 2_000, objectSizes: [200] });
    seedReport(db, { reportId: 'rep-3', createdAt: 3_000, objectSizes: [200] });

    const result = await runCleanup(
      db as never,
      bucket as never,
      cfg,
      periodKey,
      nowSeconds,
    );

    // Should delete rep-1 and rep-2 (400 bytes freed), leaving used_bytes = 400 < 500.
    expect(result.bytesFreed).toBe(400);
    expect(db.reports.get('rep-1')?.deleted_at).toBeTypeOf('number');
    expect(db.reports.get('rep-2')?.deleted_at).toBeTypeOf('number');
    // rep-3 untouched (cleanup stopped).
    expect(db.reports.get('rep-3')?.deleted_at).toBeNull();
  });

  it('respects batch limit — processes at most cfg.cleanupBatchReports reports per run', async () => {
    // Seed 5 reports; batch limit is 3. None reach cleanTarget (each is 50 bytes, 5×50=250 < 500).
    for (let i = 0; i < 5; i += 1) {
      seedReport(db, {
        reportId: `rep-${i}`,
        createdAt: (i + 1) * 1_000,
        objectSizes: [50],
      });
    }

    const result = await runCleanup(
      db as never,
      bucket as never,
      cfg,
      periodKey,
      nowSeconds,
    );

    // At most 3 reports deleted (batch limit).
    const deletedCount = Array.from(db.reports.values()).filter(
      (r) => r.deleted_at != null,
    ).length;

    expect(deletedCount).toBeLessThanOrEqual(3);

    // bytesFreed reflects how many were actually processed.
    expect(result.bytesFreed).toBe(deletedCount * 50);
  });

  it('Class A cap failure releases all claims and returns 429 r2_write_limit signal', async () => {
    // Cap Class A at 0.
    db.operationUsage.set(periodKey, {
      period_key: periodKey,
      class_a_used: 900_000,
      class_b_used: 0,
      updated_at: 0,
    });

    seedReport(db, { reportId: 'rep-1', createdAt: 1_000, objectSizes: [100] });

    const result = await runCleanup(
      db as never,
      bucket as never,
      { ...cfg, classAMonthlyLimit: 900_000 },
      periodKey,
      nowSeconds,
    );

    expect(result.classACapFail).toBe(true);
    expect(result.bytesFreed).toBe(0);

    // All claims released.
    expect(db.reports.get('rep-1')?.cleanup_claimed_at).toBeNull();
    expect(db.reports.get('rep-1')?.cleanup_claim_id).toBeNull();

    // No R2 deletes attempted.
    expect(bucket.deleteCallCount).toBe(0);
  });

  it('pre-enqueue failure skips R2 deletes for that report (insurance invariant)', async () => {
    seedReport(db, { reportId: 'rep-1', createdAt: 1_000, objectSizes: [100] });

    // Make enqueueCompensationJob fail for this report by making the INSERT throw.
    // We simulate this by breaking the compensation INSERT branch once.
    let insertCount = 0;
    const origPrepare = db.prepare.bind(db);

    vi.spyOn(db, 'prepare').mockImplementation((sql: string) => {
      const stmt = origPrepare(sql);
      const normalizedSql = sql.replace(/\s+/g, ' ').trim();

      if (normalizedSql.includes('INSERT INTO r2_compensation_jobs')) {
        const origBind = stmt.bind.bind(stmt);

        // eslint-disable-next-line @typescript-eslint/no-explicit-any
        const overrideStmt: any = {
          ...stmt,
          bind: (...args: unknown[]) => {
            const bound = origBind(...args);

            insertCount += 1;

            if (insertCount === 1) {
              // eslint-disable-next-line @typescript-eslint/no-explicit-any
              const failBound: any = {
                ...bound,
                run: async () => {
                  throw new Error('D1 transient: insurance insert fail');
                },
              };

              return failBound;
            }

            return bound;
          },
        };

        return overrideStmt;
      }

      return stmt;
    });

    const result = await runCleanup(
      db as never,
      bucket as never,
      cfg,
      periodKey,
      nowSeconds,
    );

    // No R2 deletes for rep-1 because insurance INSERT failed.
    expect(bucket.deleteCallCount).toBe(0);

    // Claim released.
    expect(db.reports.get('rep-1')?.cleanup_claimed_at).toBeNull();

    // bytesFreed = 0.
    expect(result.bytesFreed).toBe(0);
  });

  it('two-runner race: same nowSeconds, distinct claimIds → no double-subtract', async () => {
    seedReport(db, { reportId: 'rep-shared', createdAt: 1_000, objectSizes: [100] });

    // Runner A claims and processes the report.
    const resultA = await runCleanup(
      db as never,
      bucket as never,
      cfg,
      periodKey,
      nowSeconds,
    );

    // Runner B tries to clean: rep-shared is already deleted_at != null (runner A committed).
    // Runner B finds zero candidates.
    const resultB = await runCleanup(
      db as never,
      bucket as never,
      cfg,
      periodKey,
      nowSeconds,
    );

    expect(resultA.bytesFreed).toBe(100);
    expect(resultB.bytesFreed).toBe(0);

    // used_bytes is exactly 700 (800 - 100), not 600 (800 - 100 - 100).
    expect(db.getStorageUsage('qa-assistant-reports')?.used_bytes).toBe(700);
  });

  it('pre-commit insurance jobs are enqueued before R2 deletes', async () => {
    seedReport(db, { reportId: 'rep-1', createdAt: 1_000, objectSizes: [100, 200] });

    const deleteCallsWhenInsuranceEnqueued: number[] = [];
    const origDelete = bucket.delete.bind(bucket);

    vi.spyOn(bucket, 'delete').mockImplementation(async (key: string) => {
      // Record how many comp jobs exist at delete time.
      deleteCallsWhenInsuranceEnqueued.push(db.compJobs.length);

      return origDelete(key);
    });

    await runCleanup(db as never, bucket as never, cfg, periodKey, nowSeconds);

    // All deletes happened AFTER insurance jobs were enqueued (comp jobs count > 0 at delete time).
    deleteCallsWhenInsuranceEnqueued.forEach((count) => {
      expect(count).toBeGreaterThan(0);
    });
  });

  // ── Fix 1: claimed report with ZERO live r2_objects is soft-deleted + claim cleared ──
  it('soft-deletes + releases claim for a claimed report with zero live objects', async () => {
    // Seed a report with NO r2_objects (they were already deleted or never created).
    db.reports.set('rep-empty', {
      report_id: 'rep-empty',
      install_id: 'i1',
      client_upload_id: 'rep-empty',
      token_hash: 'th',
      packet_key: 'reports/rep-empty/packet.json',
      report_key: 'reports/rep-empty/report.json',
      screenshot_key: null,
      schema_version: 1,
      screenshot_content_type: null,
      screenshot_byte_length: null,
      project_name: null,
      environment: null,
      page_url: null,
      status: 'active',
      created_at: 1_000,
      expires_at: 9_999_999_999,
      revoked_at: null,
      payload_hash: 'ph',
      screenshot_hash: null,
      deleted_at: null,
      cleanup_claimed_at: null,
      cleanup_claim_id: null,
      pinned_at: null,
    });
    // No r2Objects seeded — objects.length = 0.

    const result = await runCleanup(
      db as never,
      bucket as never,
      cfg,
      periodKey,
      nowSeconds,
    );

    // Claim must have been released (not stuck).
    const rep = db.reports.get('rep-empty');

    expect(rep?.cleanup_claim_id).toBeNull();
    expect(rep?.cleanup_claimed_at).toBeNull();

    // deleted_at must be set (soft-delete executed).
    expect(rep?.deleted_at).toBeTypeOf('number');

    // No R2 deletes attempted (no objects).
    expect(bucket.deleteCallCount).toBe(0);

    // bytesFreed = 0 (no actual bytes freed, but cleanup made progress).
    expect(result.bytesFreed).toBe(0);
  });

  // ── Fix 2: candidate SELECT only targets active reports ──────────────────────
  it('skips pending and failed reports — only active reports are cleanup candidates', async () => {
    // Seed a 'pending' report and a 'failed' report — neither should be claimed.
    db.reports.set('rep-pending', {
      report_id: 'rep-pending',
      install_id: 'i1',
      client_upload_id: 'rep-pending',
      token_hash: 'th',
      packet_key: 'reports/rep-pending/packet.json',
      report_key: 'reports/rep-pending/report.json',
      screenshot_key: null,
      schema_version: 1,
      screenshot_content_type: null,
      screenshot_byte_length: null,
      project_name: null,
      environment: null,
      page_url: null,
      status: 'pending',
      created_at: 1_000,
      expires_at: 9_999_999_999,
      revoked_at: null,
      payload_hash: 'ph',
      screenshot_hash: null,
      deleted_at: null,
      cleanup_claimed_at: null,
      cleanup_claim_id: null,
      pinned_at: null,
    });
    db.reports.set('rep-failed', {
      report_id: 'rep-failed',
      install_id: 'i1',
      client_upload_id: 'rep-failed',
      token_hash: 'th',
      packet_key: 'reports/rep-failed/packet.json',
      report_key: 'reports/rep-failed/report.json',
      screenshot_key: null,
      schema_version: 1,
      screenshot_content_type: null,
      screenshot_byte_length: null,
      project_name: null,
      environment: null,
      page_url: null,
      status: 'failed',
      created_at: 1_100,
      expires_at: 9_999_999_999,
      revoked_at: null,
      payload_hash: 'ph',
      screenshot_hash: null,
      deleted_at: null,
      cleanup_claimed_at: null,
      cleanup_claim_id: null,
      pinned_at: null,
    });

    await runCleanup(db as never, bucket as never, cfg, periodKey, nowSeconds);

    // Neither pending nor failed report should be soft-deleted or claimed.
    expect(db.reports.get('rep-pending')?.deleted_at).toBeNull();
    expect(db.reports.get('rep-pending')?.cleanup_claim_id).toBeNull();
    expect(db.reports.get('rep-failed')?.deleted_at).toBeNull();
    expect(db.reports.get('rep-failed')?.cleanup_claim_id).toBeNull();
  });

  it('existing active-only tests still pass after status filter: two-runner/stop-condition unaffected', async () => {
    // Re-verify the oldest-first and stop-condition tests work with status='active' reports.
    seedReport(db, { reportId: 'rep-a1', createdAt: 500, objectSizes: [200] });
    seedReport(db, { reportId: 'rep-a2', createdAt: 600, objectSizes: [200] });

    const result = await runCleanup(
      db as never,
      bucket as never,
      cfg,
      periodKey,
      nowSeconds,
    );

    // Both active reports should be candidates and processed.
    expect(result.bytesFreed).toBe(400);
    expect(db.reports.get('rep-a1')?.deleted_at).toBeTypeOf('number');
    expect(db.reports.get('rep-a2')?.deleted_at).toBeTypeOf('number');
  });

  // ── Fix 3: JS mirror must NOT decrement when used_bytes subtract is blocked by underflow guard ──
  it('does not terminate early when the used_bytes subtract is blocked by the underflow guard on one report', async () => {
    // Setup: used_bytes=600, cleanTarget=500.
    // rep-1 has size_bytes=700 → aggregate subtract guard fires (600 < 700) → changes===0,
    //   DB used_bytes stays at 600.
    // rep-2 has size_bytes=100 → subtract succeeds (600 >= 100) → DB used_bytes=500.
    //
    // Bug: without the fix, after rep-1's batch the JS mirror decrements unconditionally by 700
    //   → currentUsedBytes = 600 - 700 = -100 < 500 → early break, rep-2 never processed.
    //
    // Fix: when the aggregate subtract statement returns changes===0, the JS mirror must NOT
    //   decrement; currentUsedBytes stays 600 → 600 >= 500 → loop continues → rep-2 processed.
    db.seedStorageUsage('qa-assistant-reports', 600, 0);

    seedReport(db, { reportId: 'rep-1', createdAt: 1_000, objectSizes: [700] });
    seedReport(db, { reportId: 'rep-2', createdAt: 2_000, objectSizes: [100] });

    const result = await runCleanup(
      db as never,
      bucket as never,
      cfg,
      periodKey,
      nowSeconds,
    );

    // rep-2 MUST be processed (loop did not terminate early).
    // If the bug is present the mirror goes to -100 after rep-1, breaks before rep-2.
    expect(db.reports.get('rep-2')?.deleted_at).toBeTypeOf('number');

    // bytesFreed reflects only the successful subtract (rep-1 was blocked, rep-2 succeeded).
    expect(result.bytesFreed).toBe(100);

    // DB used_bytes should be 500 (600 - 100 from rep-2; rep-1 subtract was guarded out).
    expect(db.getStorageUsage('qa-assistant-reports')?.used_bytes).toBe(500);
  });
});
