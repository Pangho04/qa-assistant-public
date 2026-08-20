import { beforeEach, describe, expect, it } from 'vitest';

import { MockD1, MockR2 } from './mocks';

describe('MockD1 r2 bookkeeping semantics', () => {
  let db: MockD1;

  beforeEach(() => {
    db = new MockD1();
    db.seedStorageUsage('qa-assistant-reports', 0, 0);
  });

  it('conditional storage reservation succeeds under limit (changes===1)', async () => {
    const res = await db
      .prepare(
        `UPDATE r2_storage_usage SET reserved_bytes = reserved_bytes + ?, updated_at = ?
         WHERE bucket_name = ? AND used_bytes + reserved_bytes + ? <= ?`,
      )
      .bind(100, 111, 'qa-assistant-reports', 100, 1000)
      .run();

    expect(res.meta.changes).toBe(1);
  });

  it('conditional storage reservation misses over limit (changes===0)', async () => {
    const res = await db
      .prepare(
        `UPDATE r2_storage_usage SET reserved_bytes = reserved_bytes + ?, updated_at = ?
         WHERE bucket_name = ? AND used_bytes + reserved_bytes + ? <= ?`,
      )
      .bind(2000, 111, 'qa-assistant-reports', 2000, 1000)
      .run();

    expect(res.meta.changes).toBe(0);
  });

  it('applied-log INSERT ON CONFLICT DO NOTHING returns changes===0 on conflict', async () => {
    const stmt = () =>
      db
        .prepare(
          `INSERT INTO r2_compensation_applied (idempotency_key, applied_at)
           VALUES (?, ?) ON CONFLICT DO NOTHING`,
        )
        .bind('k1', 1)
        .run();

    expect((await stmt()).meta.changes).toBe(1);
    expect((await stmt()).meta.changes).toBe(0);
  });

  it('batch rolls back a real mutation when a later statement throws', async () => {
    // Pre-insert an object so the 2nd batch statement is a genuine UNIQUE violation.
    await db
      .prepare(
        `INSERT INTO r2_objects (report_id, object_key, size_bytes, object_role, created_at) VALUES (?, ?, ?, ?, ?)`,
      )
      .bind('r1', 'dup-key', 10, 'packet', 1)
      .run();

    const objectsBefore = db.r2Objects.length;

    await expect(
      db.batch([
        // valid mutation that WOULD commit (reserved 0 → 100)
        db
          .prepare(
            `UPDATE r2_storage_usage SET reserved_bytes = reserved_bytes + ?, updated_at = ? WHERE bucket_name = ? AND used_bytes + reserved_bytes + ? <= ?`,
          )
          .bind(100, 1, 'qa-assistant-reports', 100, 1_000_000),
        // duplicate object_key → throws UNIQUE inside the batch
        db
          .prepare(
            `INSERT INTO r2_objects (report_id, object_key, size_bytes, object_role, created_at) VALUES (?, ?, ?, ?, ?)`,
          )
          .bind('r2', 'dup-key', 20, 'report', 2),
      ]),
    ).rejects.toThrow(/UNIQUE/);

    // No partial commit: the +100 reservation is rolled back, no new object row.
    expect(db.getStorageUsage('qa-assistant-reports')?.reserved_bytes).toBe(0);
    expect(db.r2Objects.length).toBe(objectsBefore);
  });

  it('contended conditional UPDATE has exactly one winner (X-5d)', async () => {
    db.seedStorageUsage('contend', 0, 900); // room for exactly one +100 under limit 1000
    const reserve = () =>
      db
        .prepare(
          `UPDATE r2_storage_usage SET reserved_bytes = reserved_bytes + ?, updated_at = ?
           WHERE bucket_name = ? AND used_bytes + reserved_bytes + ? <= ?`,
        )
        .bind(100, 1, 'contend', 100, 1000)
        .run();

    const first = await reserve();
    const second = await reserve();

    expect(first.meta.changes).toBe(1);
    expect(second.meta.changes).toBe(0);
  });

  it('autoincrement INSERT exposes last_row_id on standalone run', async () => {
    const res = await db
      .prepare(
        `INSERT INTO r2_objects (report_id, object_key, size_bytes, object_role, created_at) VALUES (?, ?, ?, ?, ?)`,
      )
      .bind('r1', 'reports/r1/packet.json', 10, 'packet', 1)
      .run();

    expect(res.meta.last_row_id).toBe(1);
  });

  it('UNIQUE(object_key) is enforced', async () => {
    const insert = () =>
      db
        .prepare(
          `INSERT INTO r2_objects (report_id, object_key, size_bytes, object_role, created_at) VALUES (?, ?, ?, ?, ?)`,
        )
        .bind('r1', 'dup-key', 10, 'packet', 1)
        .run();

    await insert();
    await expect(insert()).rejects.toThrow(/UNIQUE/);
  });
});

describe('MockD1 compensation jobs + retention', () => {
  let db: MockD1;

  beforeEach(() => {
    db = new MockD1();
  });

  it('enqueues a compensation job with the canonical bind shape', async () => {
    const res = await db
      .prepare(
        `INSERT INTO r2_compensation_jobs
           (idempotency_key, job_type, report_id, object_id, payload_json, status, attempts, next_attempt_at, running_since, created_at, updated_at)
         VALUES (?, ?, ?, ?, ?, 'pending', 0, 0, NULL, ?, ?)
         ON CONFLICT (idempotency_key) DO NOTHING`,
      )
      .bind(
        'delete_objects:k1',
        'delete_objects',
        'r1',
        null,
        '{"object_key":"k1"}',
        5,
        5,
      )
      .run();

    expect(res.meta.changes).toBe(1);
    expect(db.compJobs.length).toBe(1);
    expect(db.compJobs[0].idempotency_key).toBe('delete_objects:k1');
    expect(db.compJobs[0].job_type).toBe('delete_objects');
  });

  it('compensation job INSERT is idempotent on duplicate idempotency_key', async () => {
    const stmt = () =>
      db
        .prepare(
          `INSERT INTO r2_compensation_jobs
             (idempotency_key, job_type, report_id, object_id, payload_json, status, attempts, next_attempt_at, running_since, created_at, updated_at)
           VALUES (?, ?, ?, ?, ?, 'pending', 0, 0, NULL, ?, ?)
           ON CONFLICT (idempotency_key) DO NOTHING`,
        )
        .bind('k', 'delete_objects', null, null, '{}', 1, 1)
        .run();

    expect((await stmt()).meta.changes).toBe(1);
    expect((await stmt()).meta.changes).toBe(0);
  });

  it('retention DELETE purges a stale object with no outstanding job', async () => {
    db.seedObject({ id: 1, report_id: 'r1', deleted_at: 100 });

    const res = await db
      .prepare(
        `DELETE FROM r2_objects
         WHERE deleted_at IS NOT NULL AND deleted_at < ? - (? * 86400)
           AND NOT EXISTS (SELECT 1 FROM r2_compensation_jobs WHERE status IN ('pending','running') AND object_id = r2_objects.id)`,
      )
      .bind(100 + 31 * 86400, 30)
      .run();

    expect(res.meta.changes).toBe(1);
    expect(db.r2Objects.length).toBe(0);
  });

  it('retention DELETE keeps an object guarded by a pending job (and sibling ids do not cross-protect)', async () => {
    db.seedObject({ id: 1, report_id: 'r1', deleted_at: 100 });
    db.seedObject({ id: 10, report_id: 'r1', deleted_at: 100 });
    db.seedCompJob({
      idempotency_key: 'subtract_used_bytes:1',
      job_type: 'subtract_used_bytes',
      object_id: 1,
      status: 'pending',
    });

    const now = 100 + 31 * 86400;
    const del = () =>
      db
        .prepare(
          `DELETE FROM r2_objects
           WHERE deleted_at IS NOT NULL AND deleted_at < ? - (? * 86400)
             AND NOT EXISTS (SELECT 1 FROM r2_compensation_jobs WHERE status IN ('pending','running') AND object_id = r2_objects.id)`,
        )
        .bind(now, 30)
        .run();

    await del();
    expect(db.r2Objects.map((o) => o.id).sort()).toEqual([1]); // id=10 purged, id=1 protected

    db.compJobs[0].status = 'done';
    await del();
    expect(db.r2Objects.length).toBe(0); // now id=1 purged too
  });

  it('MockR2.failPutAfter injects a put failure', async () => {
    const r2 = new MockR2();
    r2.failPutAfter(1);

    await r2.put('a', 'x');
    await expect(r2.put('b', 'y')).rejects.toThrow(/injected put failure/);
  });
});

describe('MockD1 consumer branches (E1 additive)', () => {
  let db: MockD1;

  beforeEach(() => {
    db = new MockD1();
    db.seedStorageUsage('qa-assistant-reports', 500, 0);
  });

  it('claimable-jobs SELECT all() returns pending jobs due now', async () => {
    db.seedCompJob({
      idempotency_key: 'subtract_used_bytes:1',
      job_type: 'subtract_used_bytes',
      status: 'pending',
      next_attempt_at_override: 0,
    });
    db.seedCompJob({
      idempotency_key: 'subtract_used_bytes:2',
      job_type: 'subtract_used_bytes',
      status: 'pending',
      next_attempt_at_override: 9_999_999_999, // future — must be excluded
    });

    const rows = await db
      .prepare(
        `SELECT id, job_type, idempotency_key, report_id, object_id, payload_json, attempts
         FROM r2_compensation_jobs
         WHERE (status = 'pending' AND next_attempt_at <= unixepoch())
            OR (status = 'running' AND running_since < unixepoch() - ?)
         ORDER BY created_at ASC
         LIMIT ?`,
      )
      .bind(300, 10)
      .all<{ id: number; job_type: string; idempotency_key: string }>();

    expect(rows.results).toHaveLength(1);
    expect(rows.results[0].idempotency_key).toBe('subtract_used_bytes:1');
  });

  it('claimable-jobs SELECT all() returns stale-running jobs', async () => {
    db.seedCompJob({
      idempotency_key: 'delete_objects:k1',
      job_type: 'delete_objects',
      status: 'running',
      running_since_override: 0, // epoch 0 is very stale
    });

    const rows = await db
      .prepare(
        `SELECT id, job_type, idempotency_key, report_id, object_id, payload_json, attempts
         FROM r2_compensation_jobs
         WHERE (status = 'pending' AND next_attempt_at <= unixepoch())
            OR (status = 'running' AND running_since < unixepoch() - ?)
         ORDER BY created_at ASC
         LIMIT ?`,
      )
      .bind(300, 10)
      .all<{ id: number; job_type: string; idempotency_key: string }>();

    expect(rows.results).toHaveLength(1);
    expect(rows.results[0].idempotency_key).toBe('delete_objects:k1');
  });

  it('job-claim UPDATE returns changes=1 on a pending job (wins the claim)', async () => {
    db.seedCompJob({
      idempotency_key: 'k',
      job_type: 'add_used_bytes',
      status: 'pending',
      next_attempt_at_override: 0,
    });
    const jobId = db.compJobs[0].id;

    const res = await db
      .prepare(
        `UPDATE r2_compensation_jobs
         SET status = 'running', running_since = unixepoch(), attempts = attempts + 1, updated_at = unixepoch()
         WHERE id = ?
           AND ( (status = 'pending' AND next_attempt_at <= unixepoch())
              OR (status = 'running' AND running_since < unixepoch() - ?) )`,
      )
      .bind(jobId, 300)
      .run();

    expect(res.meta.changes).toBe(1);
    expect(db.compJobs[0].status).toBe('running');
    expect(db.compJobs[0].attempts).toBe(1);
  });

  it('job-claim UPDATE returns changes=0 when another worker already claimed (stale predicate no longer matches)', async () => {
    db.seedCompJob({
      idempotency_key: 'k',
      job_type: 'add_used_bytes',
      status: 'running',
      running_since_override: Date.now() / 1000,
    });
    const jobId = db.compJobs[0].id;

    // running_since is NOW (not stale) — predicate misses
    const res = await db
      .prepare(
        `UPDATE r2_compensation_jobs
         SET status = 'running', running_since = unixepoch(), attempts = attempts + 1, updated_at = unixepoch()
         WHERE id = ?
           AND ( (status = 'pending' AND next_attempt_at <= unixepoch())
              OR (status = 'running' AND running_since < unixepoch() - ?) )`,
      )
      .bind(jobId, 300)
      .run();

    expect(res.meta.changes).toBe(0);
  });

  it('claim-window-skip SELECT returns a row when the report has a non-stale claim', async () => {
    const nowSec = Math.floor(Date.now() / 1000);
    db.seedReport({ report_id: 'r1', cleanup_claimed_at: nowSec });

    const row = await db
      .prepare(
        `SELECT 1 FROM reports
         WHERE report_id = ? AND cleanup_claimed_at IS NOT NULL AND cleanup_claimed_at >= unixepoch() - ?`,
      )
      .bind('r1', 300)
      .first<{ 1: number }>();

    expect(row).not.toBeNull();
  });

  it('claim-window-skip SELECT returns null when there is no active claim', async () => {
    db.seedReport({ report_id: 'r1', cleanup_claimed_at: null });

    const row = await db
      .prepare(
        `SELECT 1 FROM reports
         WHERE report_id = ? AND cleanup_claimed_at IS NOT NULL AND cleanup_claimed_at >= unixepoch() - ?`,
      )
      .bind('r1', 300)
      .first<{ 1: number }>();

    expect(row).toBeNull();
  });

  it('subtract_used_bytes 1a soft-deletes a live r2_objects row', async () => {
    db.seedObject({
      id: 5,
      report_id: 'r1',
      deleted_at: null,
      object_key: 'reports/r1/packet.json',
      size_bytes: 100,
    });

    const res = await db
      .prepare(
        `UPDATE r2_objects SET deleted_at = unixepoch() WHERE id = ? AND deleted_at IS NULL`,
      )
      .bind(5)
      .run();

    expect(res.meta.changes).toBe(1);
    expect(db.r2Objects.find((o) => o.id === 5)?.deleted_at).not.toBeNull();
  });

  it('subtract_used_bytes 1a is a no-op when already soft-deleted', async () => {
    db.seedObject({
      id: 5,
      report_id: 'r1',
      deleted_at: 1,
      object_key: 'reports/r1/packet.json',
      size_bytes: 100,
    });

    const res = await db
      .prepare(
        `UPDATE r2_objects SET deleted_at = unixepoch() WHERE id = ? AND deleted_at IS NULL`,
      )
      .bind(5)
      .run();

    expect(res.meta.changes).toBe(0);
  });

  it('subtract_used_bytes 1b decrements used_bytes with underflow guard', async () => {
    const res = await db
      .prepare(
        `UPDATE r2_storage_usage SET used_bytes = used_bytes - ?, updated_at = unixepoch()
         WHERE bucket_name = ? AND used_bytes >= ?`,
      )
      .bind(100, 'qa-assistant-reports', 100)
      .run();

    expect(res.meta.changes).toBe(1);
    expect(db.getStorageUsage('qa-assistant-reports')?.used_bytes).toBe(400);
  });

  it('subtract_used_bytes 1b is a no-op on underflow', async () => {
    const res = await db
      .prepare(
        `UPDATE r2_storage_usage SET used_bytes = used_bytes - ?, updated_at = unixepoch()
         WHERE bucket_name = ? AND used_bytes >= ?`,
      )
      .bind(9999, 'qa-assistant-reports', 9999)
      .run();

    expect(res.meta.changes).toBe(0);
  });

  it('add_used_bytes increments used_bytes', async () => {
    const res = await db
      .prepare(
        `UPDATE r2_storage_usage SET used_bytes = used_bytes + ?, updated_at = unixepoch()
         WHERE bucket_name = ?`,
      )
      .bind(50, 'qa-assistant-reports')
      .run();

    expect(res.meta.changes).toBe(1);
    expect(db.getStorageUsage('qa-assistant-reports')?.used_bytes).toBe(550);
  });

  it('delete_objects soft-delete-by-object_key is a no-op when already deleted', async () => {
    db.seedObject({
      id: 3,
      report_id: 'r1',
      deleted_at: 1,
      object_key: 'reports/r1/report.json',
      size_bytes: 50,
    });

    const res = await db
      .prepare(
        `UPDATE r2_objects SET deleted_at = unixepoch() WHERE object_key = ? AND deleted_at IS NULL`,
      )
      .bind('reports/r1/report.json')
      .run();

    expect(res.meta.changes).toBe(0);
  });

  it('mark-done UPDATE sets status=done', async () => {
    db.seedCompJob({
      idempotency_key: 'k',
      job_type: 'add_used_bytes',
      status: 'running',
    });
    const jobId = db.compJobs[0].id;

    const res = await db
      .prepare(
        `UPDATE r2_compensation_jobs SET status = 'done', updated_at = unixepoch() WHERE id = ?`,
      )
      .bind(jobId)
      .run();

    expect(res.meta.changes).toBe(1);
    expect(db.compJobs[0].status).toBe('done');
  });

  it('transient-failure UPDATE sets status=pending with backoff', async () => {
    db.seedCompJob({
      idempotency_key: 'k',
      job_type: 'add_used_bytes',
      status: 'running',
    });
    const jobId = db.compJobs[0].id;

    const res = await db
      .prepare(
        `UPDATE r2_compensation_jobs
         SET status = 'pending', next_attempt_at = unixepoch() + ?, running_since = NULL, updated_at = unixepoch()
         WHERE id = ?`,
      )
      .bind(60, jobId)
      .run();

    expect(res.meta.changes).toBe(1);
    expect(db.compJobs[0].status).toBe('pending');
    expect(db.compJobs[0].running_since).toBeNull();
  });

  it('permanent-failure UPDATE sets status=failed', async () => {
    db.seedCompJob({
      idempotency_key: 'k',
      job_type: 'add_used_bytes',
      status: 'running',
    });
    const jobId = db.compJobs[0].id;

    const res = await db
      .prepare(
        `UPDATE r2_compensation_jobs SET status = 'failed', updated_at = unixepoch() WHERE id = ?`,
      )
      .bind(jobId)
      .run();

    expect(res.meta.changes).toBe(1);
    expect(db.compJobs[0].status).toBe('failed');
  });

  it('claim-window defer UPDATE decrements attempts back by 1', async () => {
    db.seedCompJob({
      idempotency_key: 'k',
      job_type: 'subtract_used_bytes',
      status: 'running',
      attempts_override: 2,
    });
    const jobId = db.compJobs[0].id;

    const res = await db
      .prepare(
        `UPDATE r2_compensation_jobs
         SET status = 'pending', next_attempt_at = unixepoch() + ?, running_since = NULL,
             attempts = attempts - 1, updated_at = unixepoch()
         WHERE id = ?`,
      )
      .bind(300, jobId)
      .run();

    expect(res.meta.changes).toBe(1);
    expect(db.compJobs[0].status).toBe('pending');
    expect(db.compJobs[0].attempts).toBe(1); // 2 - 1 = 1
    expect(db.compJobs[0].running_since).toBeNull();
  });

  it('failNextBatch() causes next batch() call to throw', async () => {
    db.failNextBatch();
    await expect(db.batch([])).rejects.toThrow('simulated batch failure');
    // Subsequent batch calls are not affected.
    await expect(db.batch([])).resolves.toBeDefined();
  });

  it('corrective reserved_bytes restore increments reserved_bytes', async () => {
    db.seedStorageUsage('qa-assistant-reports', 0, 100);

    const res = await db
      .prepare(
        `UPDATE r2_storage_usage SET reserved_bytes = reserved_bytes + ?, updated_at = unixepoch()
         WHERE bucket_name = ?`,
      )
      .bind(50, 'qa-assistant-reports')
      .run();

    expect(res.meta.changes).toBe(1);
    expect(db.getStorageUsage('qa-assistant-reports')?.reserved_bytes).toBe(150);
  });

  it('corrective class_a_used restore increments class_a_used', async () => {
    db.operationUsage.set('2026-06', {
      period_key: '2026-06',
      class_a_used: 10,
      class_b_used: 0,
      updated_at: 0,
    });

    const res = await db
      .prepare(
        `UPDATE r2_operation_usage SET class_a_used = class_a_used + ?, updated_at = unixepoch()
         WHERE period_key = ?`,
      )
      .bind(5, '2026-06')
      .run();

    expect(res.meta.changes).toBe(1);
    expect(db.operationUsage.get('2026-06')?.class_a_used).toBe(15);
  });

  it('corrective class_b_used restore increments class_b_used', async () => {
    db.operationUsage.set('2026-06', {
      period_key: '2026-06',
      class_a_used: 0,
      class_b_used: 20,
      updated_at: 0,
    });

    const res = await db
      .prepare(
        `UPDATE r2_operation_usage SET class_b_used = class_b_used + ?, updated_at = unixepoch()
         WHERE period_key = ?`,
      )
      .bind(8, '2026-06')
      .run();

    expect(res.meta.changes).toBe(1);
    expect(db.operationUsage.get('2026-06')?.class_b_used).toBe(28);
  });
});

describe('MockD1 backfill + rebuild branches (F additive)', () => {
  let db: MockD1;

  beforeEach(() => {
    db = new MockD1();
    db.seedStorageUsage('qa-assistant-reports', 0, 0);
  });

  // ── backfill_state INSERT (seed) ──────────────────────────────────
  it('backfill_state seed INSERT creates a row with status=pending', async () => {
    const res = await db
      .prepare(
        `INSERT INTO backfill_state (id, cursor, last_key, walk_sum_bytes, walk_object_count, status, updated_at)
         VALUES (1, NULL, NULL, 0, 0, 'pending', ?) ON CONFLICT DO NOTHING`,
      )
      .bind(12345)
      .run();

    expect(res.meta.changes).toBe(1);
    expect(db.backfillState?.status).toBe('pending');
  });

  it('backfill_state seed INSERT is a no-op when row exists', async () => {
    await db
      .prepare(
        `INSERT INTO backfill_state (id, cursor, last_key, walk_sum_bytes, walk_object_count, status, updated_at)
         VALUES (1, NULL, NULL, 0, 0, 'pending', ?) ON CONFLICT DO NOTHING`,
      )
      .bind(1)
      .run();

    const res = await db
      .prepare(
        `INSERT INTO backfill_state (id, cursor, last_key, walk_sum_bytes, walk_object_count, status, updated_at)
         VALUES (1, NULL, NULL, 0, 0, 'pending', ?) ON CONFLICT DO NOTHING`,
      )
      .bind(2)
      .run();

    expect(res.meta.changes).toBe(0);
  });

  // ── backfill_state SELECT (first) ─────────────────────────────────
  it('backfill_state SELECT returns the seeded row', async () => {
    db.seedBackfillState({
      cursor: 'cur1',
      walk_sum_bytes: 100,
      walk_object_count: 2,
      status: 'running',
    });

    const row = await db
      .prepare(
        `SELECT cursor, walk_sum_bytes, walk_object_count, status FROM backfill_state WHERE id = 1`,
      )
      .first<{
        cursor: string | null;
        walk_sum_bytes: number;
        walk_object_count: number;
        status: string;
      }>();

    expect(row).not.toBeNull();
    expect(row!.cursor).toBe('cur1');
    expect(row!.walk_sum_bytes).toBe(100);
    expect(row!.status).toBe('running');
  });

  it('backfill_state SELECT returns null when no row exists', async () => {
    const row = await db
      .prepare(
        `SELECT cursor, walk_sum_bytes, walk_object_count, status FROM backfill_state WHERE id = 1`,
      )
      .first<{ status: string }>();

    expect(row).toBeNull();
  });

  // ── backfill_state UPDATE (cursor checkpoint) ─────────────────────
  it('backfill_state UPDATE persists cursor + walk_sum per page', async () => {
    db.seedBackfillState({
      cursor: null,
      walk_sum_bytes: 0,
      walk_object_count: 0,
      status: 'running',
    });

    const res = await db
      .prepare(
        `UPDATE backfill_state SET cursor = ?, last_key = ?, walk_sum_bytes = ?, walk_object_count = ?, updated_at = ? WHERE id = 1`,
      )
      .bind('page2', 'reports/r1/packet.json', 500, 3, 9999)
      .run();

    expect(res.meta.changes).toBe(1);
    expect(db.backfillState?.cursor).toBe('page2');
    expect(db.backfillState?.walk_sum_bytes).toBe(500);
    expect(db.backfillState?.walk_object_count).toBe(3);
  });

  // ── backfill_state status UPDATE ─────────────────────────────────
  it('backfill_state status UPDATE marks done', async () => {
    db.seedBackfillState({
      cursor: 'c',
      walk_sum_bytes: 100,
      walk_object_count: 2,
      status: 'running',
    });

    const res = await db
      .prepare(`UPDATE backfill_state SET status = ?, updated_at = ? WHERE id = 1`)
      .bind('done', 9999)
      .run();

    expect(res.meta.changes).toBe(1);
    expect(db.backfillState?.status).toBe('done');
  });

  // ── backfill_state status preflight SELECT (isBackfillInProgress) ─
  it('isBackfillInProgress SELECT returns running row', async () => {
    db.seedBackfillState({
      cursor: null,
      walk_sum_bytes: 0,
      walk_object_count: 0,
      status: 'running',
    });

    const row = await db
      .prepare(`SELECT status FROM backfill_state WHERE id = 1 AND status = 'running'`)
      .first<{ status: string }>();

    expect(row).not.toBeNull();
  });

  it('isBackfillInProgress SELECT returns null when not running', async () => {
    db.seedBackfillState({
      cursor: null,
      walk_sum_bytes: 0,
      walk_object_count: 0,
      status: 'done',
    });

    const row = await db
      .prepare(`SELECT status FROM backfill_state WHERE id = 1 AND status = 'running'`)
      .first<{ status: string }>();

    expect(row).toBeNull();
  });

  // ── SUM(size_bytes), COUNT(*) SELECT (resume recompute + verify) ───
  it('SUM(size_bytes) + COUNT(*) SELECT returns sum and count of live objects', async () => {
    db.seedObject({
      id: 1,
      report_id: 'r1',
      deleted_at: null,
      object_key: 'k1',
      size_bytes: 100,
    });
    db.seedObject({
      id: 2,
      report_id: 'r1',
      deleted_at: null,
      object_key: 'k2',
      size_bytes: 200,
    });
    db.seedObject({
      id: 3,
      report_id: 'r1',
      deleted_at: 1,
      object_key: 'k3',
      size_bytes: 500,
    }); // soft-deleted, excluded

    const row = await db
      .prepare(
        `SELECT SUM(size_bytes) AS total, COUNT(*) AS cnt FROM r2_objects WHERE deleted_at IS NULL`,
      )
      .first<{ total: number; cnt: number }>();

    expect(row?.total).toBe(300);
    expect(row?.cnt).toBe(2);
  });

  it('SUM(size_bytes) + COUNT(*) SELECT returns 0/0 when no live objects', async () => {
    const row = await db
      .prepare(
        `SELECT SUM(size_bytes) AS total, COUNT(*) AS cnt FROM r2_objects WHERE deleted_at IS NULL`,
      )
      .first<{ total: number; cnt: number }>();

    expect(row?.total ?? 0).toBe(0);
    expect(row?.cnt ?? 0).toBe(0);
  });

  // ── single-flight COUNT SELECT (rebuild) ──────────────────────────
  it('single-flight COUNT SELECT returns 0 when no counter-mutating jobs pending/running', async () => {
    const row = await db
      .prepare(
        `SELECT COUNT(*) AS cnt FROM r2_compensation_jobs
         WHERE status IN ('pending','running')
           AND job_type IN ('subtract_used_bytes','add_used_bytes','delete_objects','release_storage_reservation','release_class_a_operation','release_class_b_operation')
           AND id <> ?`,
      )
      .bind(999)
      .first<{ cnt: number }>();

    expect(row?.cnt).toBe(0);
  });

  it('single-flight COUNT SELECT counts pending counter-mutating jobs', async () => {
    db.seedCompJob({
      idempotency_key: 'sub:1',
      job_type: 'subtract_used_bytes',
      status: 'pending',
    });
    db.seedCompJob({
      idempotency_key: 'rel:1',
      job_type: 'release_class_a_operation',
      status: 'running',
    });
    db.seedCompJob({
      idempotency_key: 'done:1',
      job_type: 'subtract_used_bytes',
      status: 'done',
    }); // excluded (done)

    const selfId = db.compJobs[0].id; // exclude self

    const row = await db
      .prepare(
        `SELECT COUNT(*) AS cnt FROM r2_compensation_jobs
         WHERE status IN ('pending','running')
           AND job_type IN ('subtract_used_bytes','add_used_bytes','delete_objects','release_storage_reservation','release_class_a_operation','release_class_b_operation')
           AND id <> ?`,
      )
      .bind(selfId)
      .first<{ cnt: number }>();

    // selfId is subtract_used_bytes pending, so cnt should be 1 (the running rel:1)
    expect(row?.cnt).toBe(1);
  });

  // ── used_bytes direct SET (verify-then-write) ────────────────────
  it('used_bytes SET UPDATE (backfill finalize) writes the value directly', async () => {
    const res = await db
      .prepare(
        `UPDATE r2_storage_usage SET used_bytes = ?, updated_at = ? WHERE bucket_name = ?`,
      )
      .bind(12345, 9999, 'qa-assistant-reports')
      .run();

    expect(res.meta.changes).toBe(1);
    expect(db.getStorageUsage('qa-assistant-reports')?.used_bytes).toBe(12345);
  });

  // ── reserved_bytes = 0 SET (rebuild reset) ────────────────────────
  it('reserved_bytes SET 0 UPDATE (rebuild reset) zeroes reserved_bytes', async () => {
    db.seedStorageUsage('qa-assistant-reports', 100, 500);

    const res = await db
      .prepare(
        `UPDATE r2_storage_usage SET reserved_bytes = 0, used_bytes = ?, updated_at = ? WHERE bucket_name = ?`,
      )
      .bind(100, 9999, 'qa-assistant-reports')
      .run();

    expect(res.meta.changes).toBe(1);
    expect(db.getStorageUsage('qa-assistant-reports')?.reserved_bytes).toBe(0);
    expect(db.getStorageUsage('qa-assistant-reports')?.used_bytes).toBe(100);
  });
});
