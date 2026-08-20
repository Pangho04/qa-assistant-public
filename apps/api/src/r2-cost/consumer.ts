import type { R2CostConfig } from './config';
import { enqueueCompensationJob } from './compensation';
import { derivePeriodKey } from './period';
import type { D1Like, R2Like } from './d1-types';

// ──────────────────────────────────────────────
// Types
// ──────────────────────────────────────────────
interface ClaimableJob {
  id: number;
  job_type: string;
  idempotency_key: string;
  report_id: string | null;
  object_id: number | null;
  payload_json: string;
  attempts: number;
}

// ──────────────────────────────────────────────
// Backoff helper (spec: min(60 * 2^attempts, 3600))
// ──────────────────────────────────────────────
function computeBackoff(attempts: number): number {
  return Math.min(60 * 2 ** attempts, 3600);
}

// ──────────────────────────────────────────────
// Exported entry point
// bucket is R2Like | undefined — scheduled() gates only on env.DB; env.REPORTS_BUCKET
// (possibly undefined) is passed through. R2-dependent handlers check per-job.
// ──────────────────────────────────────────────
export async function runCompensationConsumer(
  db: D1Like,
  bucket: R2Like | undefined,
  cfg: R2CostConfig,
): Promise<void> {
  const batchSize = 20;

  const { results: jobs } = await db
    .prepare(
      `SELECT id, job_type, idempotency_key, report_id, object_id, payload_json, attempts
       FROM r2_compensation_jobs
       WHERE (status = 'pending' AND next_attempt_at <= unixepoch())
          OR (status = 'running' AND running_since < unixepoch() - ?)
       ORDER BY created_at ASC
       LIMIT ?`,
    )
    .bind(cfg.compensationRunningTtlSec, batchSize)
    .all<ClaimableJob>();

  for (let i = 0; i < jobs.length; i += 1) {
    const job = jobs[i];

    // eslint-disable-next-line no-await-in-loop
    const claimResult = await db
      .prepare(
        `UPDATE r2_compensation_jobs
         SET status = 'running', running_since = unixepoch(), attempts = attempts + 1, updated_at = unixepoch()
         WHERE id = ?
           AND ( (status = 'pending' AND next_attempt_at <= unixepoch())
              OR (status = 'running' AND running_since < unixepoch() - ?) )`,
      )
      .bind(job.id, cfg.compensationRunningTtlSec)
      .run();

    if (claimResult.meta.changes === 1) {
      // eslint-disable-next-line no-await-in-loop
      await processJob(db, bucket, cfg, job);
    }
  }
}

// ──────────────────────────────────────────────
// Per-job orchestration
// ──────────────────────────────────────────────
async function processJob(
  db: D1Like,
  bucket: R2Like | undefined,
  cfg: R2CostConfig,
  job: ClaimableJob,
): Promise<void> {
  try {
    await applyJob(db, bucket, cfg, job);
  } catch (_err) {
    await handleJobFailure(db, cfg, job);
  }
}

async function applyJob(
  db: D1Like,
  bucket: R2Like | undefined,
  cfg: R2CostConfig,
  job: ClaimableJob,
): Promise<void> {
  // ── Claim-window skip for subtract_used_bytes (spec step 3) ──────
  if (job.job_type === 'subtract_used_bytes' && job.report_id != null) {
    const activeClaimRow = await db
      .prepare(
        `SELECT 1 FROM reports
         WHERE report_id = ? AND cleanup_claimed_at IS NOT NULL AND cleanup_claimed_at >= unixepoch() - ?`,
      )
      .bind(job.report_id, cfg.claimTtlSeconds)
      .first<{ 1: number }>();

    if (activeClaimRow != null) {
      // Defer: the cleanup claim-holder is still authoritative for this object's subtract.
      // IMPORTANT: decrement attempts back to undo the +1 the claim UPDATE already applied,
      // so a legitimate claim-window defer does not consume the failure budget.
      await db
        .prepare(
          `UPDATE r2_compensation_jobs
           SET status = 'pending', next_attempt_at = unixepoch() + ?, running_since = NULL,
               attempts = attempts - 1, updated_at = unixepoch()
           WHERE id = ?`,
        )
        .bind(cfg.claimTtlSeconds, job.id)
        .run();

      return;
    }
  }

  // ── Pre-batch idempotency check (spec step 3) ────────────────────
  const alreadyApplied = await db
    .prepare(`SELECT 1 FROM r2_compensation_applied WHERE idempotency_key = ?`)
    .bind(job.idempotency_key)
    .first<{ 1: number }>();

  if (alreadyApplied != null) {
    // Already-applied batch: mark done only.
    await db
      .prepare(
        `UPDATE r2_compensation_jobs SET status = 'done', updated_at = unixepoch() WHERE id = ?`,
      )
      .bind(job.id)
      .run();

    return;
  }

  // ── First-apply: job-type playbook ───────────────────────────────
  await dispatchJobType(db, bucket, cfg, job);
}

// ──────────────────────────────────────────────
// Job-type playbook
// ──────────────────────────────────────────────
async function dispatchJobType(
  db: D1Like,
  bucket: R2Like | undefined,
  cfg: R2CostConfig,
  job: ClaimableJob,
): Promise<void> {
  const payload = JSON.parse(job.payload_json) as Record<string, unknown>;

  if (job.job_type === 'subtract_used_bytes') {
    await applySubtractUsedBytes(db, cfg, job, payload);
    return;
  }

  if (job.job_type === 'add_used_bytes') {
    await applyAddUsedBytes(db, cfg, job, payload);
    return;
  }

  if (job.job_type === 'delete_objects') {
    await applyDeleteObjects(db, bucket, job, payload);
    return;
  }

  if (job.job_type === 'release_storage_reservation') {
    await applyReleaseStorageReservation(db, cfg, job, payload);
    return;
  }

  if (job.job_type === 'release_class_a_operation') {
    await applyReleaseOperationCounter(db, job, payload, 'class_a');
    return;
  }

  if (job.job_type === 'release_class_b_operation') {
    await applyReleaseOperationCounter(db, job, payload, 'class_b');
    return;
  }

  if (job.job_type === 'reconcile_usage') {
    await applyReconcileUsage(db, bucket, cfg, job);
    return;
  }

  if (job.job_type === 'rebuild_from_r2') {
    await applyRebuildFromR2(db, bucket, cfg, job);
    return;
  }

  // Unknown job type: throw so handleJobFailure catches it and applies the
  // permanent-failure cap when attempts reaches compensationMaxAttempts.
  throw new Error(`r2_compensation_unknown_type: ${job.job_type}`);
}

// ──────────────────────────────────────────────
// subtract_used_bytes
// Two statements: 1a soft-delete r2_objects row, 1b decrement used_bytes.
// ──────────────────────────────────────────────
async function applySubtractUsedBytes(
  db: D1Like,
  cfg: R2CostConfig,
  job: ClaimableJob,
  payload: Record<string, unknown>,
): Promise<void> {
  const sizeBytes = Number(payload.size_bytes);
  const bucketName =
    typeof payload.bucket_name === 'string' ? payload.bucket_name : cfg.bucketName;
  const objectId = job.object_id;

  if (objectId == null) {
    // Malformed job — mark permanently failed (not retryable).
    await db
      .prepare(
        `UPDATE r2_compensation_jobs SET status = 'failed', updated_at = unixepoch() WHERE id = ?`,
      )
      .bind(job.id)
      .run();

    // eslint-disable-next-line no-console
    console.log(
      JSON.stringify({
        event: 'r2_compensation_failed',
        job_type: job.job_type,
        idempotency_key: job.idempotency_key,
        reason: 'missing_object_id',
        attempts: job.attempts,
      }),
    );

    return;
  }

  // Statement 1a: soft-delete the r2_objects row (idempotent — deleted_at IS NULL guard).
  const softDeleteRow = db
    .prepare(
      `UPDATE r2_objects SET deleted_at = unixepoch() WHERE id = ? AND deleted_at IS NULL`,
    )
    .bind(objectId);

  // Statement 1b: decrement used_bytes (underflow-guarded).
  const decrementUsed = db
    .prepare(
      `UPDATE r2_storage_usage SET used_bytes = used_bytes - ?, updated_at = unixepoch()
       WHERE bucket_name = ? AND used_bytes >= ?`,
    )
    .bind(sizeBytes, bucketName, sizeBytes);

  // Statement 2: applied-log fence.
  const appliedLog = db
    .prepare(
      `INSERT INTO r2_compensation_applied (idempotency_key, applied_at) VALUES (?, unixepoch()) ON CONFLICT DO NOTHING`,
    )
    .bind(job.idempotency_key);

  // Statement 3: mark done.
  const markDone = db
    .prepare(
      `UPDATE r2_compensation_jobs SET status = 'done', updated_at = unixepoch() WHERE id = ?`,
    )
    .bind(job.id);

  const results = await db.batch([softDeleteRow, decrementUsed, appliedLog, markDone]);

  // Post-batch: applied-log INSERT is statement index 2.
  if (results[2].meta.changes === 0) {
    // Double-apply race: we over-subtracted. Corrective: add_used_bytes.
    // eslint-disable-next-line no-console
    console.log(
      JSON.stringify({
        event: 'r2_compensation_double_apply',
        idempotency_key: job.idempotency_key,
      }),
    );

    await enqueueCompensationJob(db, {
      idempotencyKey: `corrective:${job.idempotency_key}`,
      jobType: 'add_used_bytes',
      reportId: job.report_id,
      objectId: job.object_id,
      payloadJson: JSON.stringify({ size_bytes: sizeBytes, bucket_name: bucketName }),
      nowSeconds: Math.floor(Date.now() / 1000),
    });
  }
}

// ──────────────────────────────────────────────
// add_used_bytes
// ──────────────────────────────────────────────
async function applyAddUsedBytes(
  db: D1Like,
  cfg: R2CostConfig,
  job: ClaimableJob,
  payload: Record<string, unknown>,
): Promise<void> {
  const sizeBytes = Number(payload.size_bytes);
  const bucketName =
    typeof payload.bucket_name === 'string' ? payload.bucket_name : cfg.bucketName;

  const sideEffect = db
    .prepare(
      `UPDATE r2_storage_usage SET used_bytes = used_bytes + ?, updated_at = unixepoch()
       WHERE bucket_name = ?`,
    )
    .bind(sizeBytes, bucketName);

  const appliedLog = db
    .prepare(
      `INSERT INTO r2_compensation_applied (idempotency_key, applied_at) VALUES (?, unixepoch()) ON CONFLICT DO NOTHING`,
    )
    .bind(job.idempotency_key);

  const markDone = db
    .prepare(
      `UPDATE r2_compensation_jobs SET status = 'done', updated_at = unixepoch() WHERE id = ?`,
    )
    .bind(job.id);

  const results = await db.batch([sideEffect, appliedLog, markDone]);

  if (results[1].meta.changes === 0) {
    // Double-apply race: we over-added. Corrective: subtract_used_bytes.
    // eslint-disable-next-line no-console
    console.log(
      JSON.stringify({
        event: 'r2_compensation_double_apply',
        idempotency_key: job.idempotency_key,
      }),
    );

    await enqueueCompensationJob(db, {
      idempotencyKey: `corrective:${job.idempotency_key}`,
      jobType: 'subtract_used_bytes',
      reportId: job.report_id,
      objectId: job.object_id,
      payloadJson: JSON.stringify({ size_bytes: sizeBytes, bucket_name: bucketName }),
      nowSeconds: Math.floor(Date.now() / 1000),
    });
  }
}

// ──────────────────────────────────────────────
// rebuild_from_r2
// Full R2-walk reconcile. Single-flight guard + delta-abort (terminal).
// ──────────────────────────────────────────────
interface LiveR2ObjectRow {
  id: number;
  object_key: string;
  size_bytes: number;
}

/**
 * Resolves a report_id from the object key scheme reports/{reportId}/...
 * Returns null for orphan keys.
 */
function resolveReportIdForRebuild(objectKey: string): string | null {
  const parts = objectKey.split('/');

  if (parts.length >= 3 && parts[0] === 'reports') {
    return parts[1];
  }

  return null;
}

async function applyRebuildFromR2(
  db: D1Like,
  bucket: R2Like | undefined,
  cfg: R2CostConfig,
  job: ClaimableJob,
): Promise<void> {
  const nowSec = Math.floor(Date.now() / 1000);

  // Single-flight guard: verify no other counter-mutating job is pending/running.
  // KNOWN LIMITATION (TOCTOU): This COUNT guard only defers rebuild while other
  // counter-mutating jobs are queued at the moment of the check. A job enqueued
  // AFTER this check still races the non-batched writes below. Acceptable because:
  // (a) the Cron runs single-instance per tick, (b) only one rebuild runs (it is
  // claimed), (c) the rollback runbook quiesces by keeping the maintenance toggle ON
  // and waiting one request duration before enabling the rebuild, (d) on re-run the
  // SUM recompute converges (the applied-log fence is decorative for this job type).
  const countRow = await db
    .prepare(
      `SELECT COUNT(*) AS cnt FROM r2_compensation_jobs
       WHERE status IN ('pending','running')
         AND job_type IN ('subtract_used_bytes','add_used_bytes','delete_objects','release_storage_reservation','release_class_a_operation','release_class_b_operation')
         AND id <> ?`,
    )
    .bind(job.id)
    .first<{ cnt: number }>();

  if ((countRow?.cnt ?? 0) > 0) {
    // Counter-mutating jobs still in flight — defer to let the queue drain.
    await markTransient(db, job);

    return;
  }

  // Seed the period row if absent, then reserve 1 Class B for bucket.list().
  // NOTE: estimatedPages=1 under-reserves Class B for buckets with >1000 objects.
  // MVP simplification — see reconcile_usage for the same note.
  const periodKey = derivePeriodKey(Date.now(), cfg.billingPeriodStartDay);

  await db
    .prepare(
      `INSERT INTO r2_operation_usage (period_key, class_a_used, class_b_used, updated_at) VALUES (?, 0, 0, ?) ON CONFLICT (period_key) DO NOTHING`,
    )
    .bind(periodKey, nowSec)
    .run();

  const reserveResult = await db
    .prepare(
      `UPDATE r2_operation_usage SET class_b_used = class_b_used + ?, updated_at = ?
       WHERE period_key = ? AND class_b_used + ? <= ?`,
    )
    .bind(1, nowSec, periodKey, 1, cfg.classBMonthlyLimit)
    .run();

  if (reserveResult.meta.changes !== 1) {
    // Class B cap — defer.
    await markTransient(db, job);

    return;
  }

  // Walk R2 bucket fully and collect all object keys + sizes.
  const r2Map = new Map<string, number>();

  if (bucket != null) {
    let cursor: string | undefined;
    let walking = true;

    while (walking) {
      // eslint-disable-next-line no-await-in-loop
      const page = await bucket.list({ cursor });

      for (let i = 0; i < page.objects.length; i += 1) {
        r2Map.set(page.objects[i].key, page.objects[i].size);
      }

      if (!page.truncated) {
        walking = false;
      } else {
        cursor = page.cursor;
      }
    }
  }

  // UPSERT each R2 object into r2_objects.
  // objectRole heuristic (documented assumption): report.json → 'report', screenshot → 'screenshot', else 'packet'.
  const r2Keys = Array.from(r2Map.keys());

  for (let i = 0; i < r2Keys.length; i += 1) {
    const key = r2Keys[i];
    const size = r2Map.get(key) ?? 0;
    const reportId = resolveReportIdForRebuild(key);
    const filename = key.split('/').pop() ?? '';
    let objectRole = 'packet';

    if (filename === 'report.json') objectRole = 'report';
    else if (filename === 'screenshot') objectRole = 'screenshot';

    // eslint-disable-next-line no-await-in-loop
    const upsertResult = await db
      .prepare(
        `INSERT INTO r2_objects (report_id, object_key, size_bytes, object_role, created_at)
         VALUES (?, ?, ?, ?, ?)
         ON CONFLICT(object_key) DO UPDATE SET deleted_at = NULL, size_bytes = excluded.size_bytes`,
      )
      .bind(reportId, key, size, objectRole, nowSec)
      .run();

    // Enqueue reconcile_usage for orphan keys ONLY when the UPSERT returned changes===1
    // (i.e. newly inserted or restored). On resume, a row already reconciled returns
    // changes===1 again on DO UPDATE — but the idempotency_key ON CONFLICT DO NOTHING
    // on enqueueCompensationJob prevents duplicate jobs regardless.
    if (reportId == null && upsertResult.meta.changes === 1) {
      // eslint-disable-next-line no-await-in-loop
      await enqueueCompensationJob(db, {
        idempotencyKey: `reconcile_usage:orphan:${key}`,
        jobType: 'reconcile_usage',
        reportId: null,
        objectId: null,
        payloadJson: JSON.stringify({ kind: 'orphan_object', object_key: key }),
        nowSeconds: nowSec,
      });
    }
  }

  // Soft-delete D1 rows absent from R2.
  const { results: liveRows } = await db
    .prepare(`SELECT id, object_key, size_bytes FROM r2_objects WHERE deleted_at IS NULL`)
    .all<LiveR2ObjectRow>();

  for (let i = 0; i < liveRows.length; i += 1) {
    const row = liveRows[i];

    if (!r2Map.has(row.object_key)) {
      // eslint-disable-next-line no-await-in-loop
      await db
        .prepare(
          `UPDATE r2_objects SET deleted_at = unixepoch() WHERE id = ? AND deleted_at IS NULL`,
        )
        .bind(row.id)
        .run();
    }
  }

  // Recompute used_bytes from D1 SUM (consistent with the mock's single branch).
  const sumRow = await db
    .prepare(
      `SELECT SUM(size_bytes) AS total, COUNT(*) AS cnt FROM r2_objects WHERE deleted_at IS NULL`,
    )
    .first<{ total: number; cnt: number }>();

  const newUsedBytes = sumRow?.total ?? 0;

  // Fetch old used_bytes for delta check.
  const storageRow = await db
    .prepare(`SELECT used_bytes FROM r2_storage_usage WHERE bucket_name = ?`)
    .bind(cfg.bucketName)
    .first<{ used_bytes: number }>();

  const oldUsedBytes = storageRow?.used_bytes ?? 0;
  const delta = Math.abs(newUsedBytes - oldUsedBytes);

  if (delta > 0.5 * cfg.storageSoftLimitBytes) {
    // Delta too large — terminal safety abort. Mark the job FAILED (operator-review required).
    // Do NOT mark transient — re-running every Cron tick would re-walk R2 (Class B cost)
    // and re-emit the event indefinitely. An operator must inspect and manually re-enqueue.
    // Do NOT write any storage values.
    // eslint-disable-next-line no-console
    console.log(
      JSON.stringify({
        event: 'r2_rebuild_delta_exceeded',
        old: oldUsedBytes,
        new: newUsedBytes,
        delta,
      }),
    );

    await markFailed(db, job);

    return;
  }

  // Write: reset reserved_bytes=0 and set new used_bytes.
  await db
    .prepare(
      `UPDATE r2_storage_usage SET reserved_bytes = 0, used_bytes = ?, updated_at = ? WHERE bucket_name = ?`,
    )
    .bind(newUsedBytes, nowSec, cfg.bucketName)
    .run();

  // Apply applied-log fence + mark-done.
  const appliedLog = db
    .prepare(
      `INSERT INTO r2_compensation_applied (idempotency_key, applied_at) VALUES (?, unixepoch()) ON CONFLICT DO NOTHING`,
    )
    .bind(job.idempotency_key);

  const markDoneStmt = db
    .prepare(
      `UPDATE r2_compensation_jobs SET status = 'done', updated_at = unixepoch() WHERE id = ?`,
    )
    .bind(job.id);

  await db.batch([appliedLog, markDoneStmt]);
}

// ──────────────────────────────────────────────
// delete_objects
// R2 delete runs BEFORE the batch (idempotent on missing).
// Requires bucket binding — defer with a transient back-off if absent.
// ──────────────────────────────────────────────
async function applyDeleteObjects(
  db: D1Like,
  bucket: R2Like | undefined,
  job: ClaimableJob,
  payload: Record<string, unknown>,
): Promise<void> {
  if (bucket == null) {
    // Bucket binding absent (misconfiguration or env mismatch) — defer, do NOT fail permanently.
    // eslint-disable-next-line no-console
    console.log(
      JSON.stringify({
        event: 'r2_compensation_bucket_missing',
        job_type: job.job_type,
        job_id: job.id,
      }),
    );
    await markTransient(db, job);

    return;
  }

  const objectKey = String(payload.object_key);

  // R2 delete: idempotent on missing keys per R2 binding docs.
  await bucket.delete(objectKey);

  // In-batch: soft-delete D1 row + applied-log fence + mark done.
  const softDeleteRow = db
    .prepare(
      `UPDATE r2_objects SET deleted_at = unixepoch() WHERE object_key = ? AND deleted_at IS NULL`,
    )
    .bind(objectKey);

  const appliedLog = db
    .prepare(
      `INSERT INTO r2_compensation_applied (idempotency_key, applied_at) VALUES (?, unixepoch()) ON CONFLICT DO NOTHING`,
    )
    .bind(job.idempotency_key);

  const markDone = db
    .prepare(
      `UPDATE r2_compensation_jobs SET status = 'done', updated_at = unixepoch() WHERE id = ?`,
    )
    .bind(job.id);

  // delete_objects is naturally idempotent — no double-apply corrective needed.
  await db.batch([softDeleteRow, appliedLog, markDone]);
}

// ──────────────────────────────────────────────
// release_storage_reservation
// ──────────────────────────────────────────────
async function applyReleaseStorageReservation(
  db: D1Like,
  cfg: R2CostConfig,
  job: ClaimableJob,
  payload: Record<string, unknown>,
): Promise<void> {
  const bytesToRelease = Number(payload.bytes_to_release);
  const bucketName =
    typeof payload.bucket_name === 'string' ? payload.bucket_name : cfg.bucketName;

  const releaseUpdate = db
    .prepare(
      `UPDATE r2_storage_usage
       SET reserved_bytes = reserved_bytes - ?, updated_at = unixepoch()
       WHERE bucket_name = ? AND reserved_bytes >= ?`,
    )
    .bind(bytesToRelease, bucketName, bytesToRelease);

  const appliedLog = db
    .prepare(
      `INSERT INTO r2_compensation_applied (idempotency_key, applied_at) VALUES (?, unixepoch()) ON CONFLICT DO NOTHING`,
    )
    .bind(job.idempotency_key);

  const markDone = db
    .prepare(
      `UPDATE r2_compensation_jobs SET status = 'done', updated_at = unixepoch() WHERE id = ?`,
    )
    .bind(job.id);

  const results = await db.batch([releaseUpdate, appliedLog, markDone]);

  if (results[1].meta.changes === 0) {
    // Double-apply race: we over-released reserved_bytes.
    // eslint-disable-next-line no-console
    console.log(
      JSON.stringify({
        event: 'r2_compensation_double_apply',
        idempotency_key: job.idempotency_key,
      }),
    );

    // Corrective: re-add the over-released reserved_bytes directly (inverse of the release).
    const correctiveKey = `corrective:${job.idempotency_key}`;
    const alreadyCorrected = await db
      .prepare(`SELECT 1 FROM r2_compensation_applied WHERE idempotency_key = ?`)
      .bind(correctiveKey)
      .first<{ 1: number }>();

    if (alreadyCorrected == null) {
      const restoreReserved = db
        .prepare(
          `UPDATE r2_storage_usage SET reserved_bytes = reserved_bytes + ?, updated_at = unixepoch()
           WHERE bucket_name = ?`,
        )
        .bind(bytesToRelease, bucketName);

      const correctiveFence = db
        .prepare(
          `INSERT INTO r2_compensation_applied (idempotency_key, applied_at) VALUES (?, unixepoch()) ON CONFLICT DO NOTHING`,
        )
        .bind(correctiveKey);

      await db.batch([restoreReserved, correctiveFence]);
    }
  }
}

// ──────────────────────────────────────────────
// release_class_a_operation / release_class_b_operation
// period_key comes from payload (pinned at producer time).
// ──────────────────────────────────────────────
async function applyReleaseOperationCounter(
  db: D1Like,
  job: ClaimableJob,
  payload: Record<string, unknown>,
  dimension: 'class_a' | 'class_b',
): Promise<void> {
  const releaseCount = Number(payload.release_count);
  const periodKey = String(payload.period_key);
  const column = dimension === 'class_a' ? 'class_a_used' : 'class_b_used';

  const releaseUpdate = db
    .prepare(
      `UPDATE r2_operation_usage
       SET ${column} = ${column} - ?, updated_at = unixepoch()
       WHERE period_key = ? AND ${column} >= ?`,
    )
    .bind(releaseCount, periodKey, releaseCount);

  const appliedLog = db
    .prepare(
      `INSERT INTO r2_compensation_applied (idempotency_key, applied_at) VALUES (?, unixepoch()) ON CONFLICT DO NOTHING`,
    )
    .bind(job.idempotency_key);

  const markDone = db
    .prepare(
      `UPDATE r2_compensation_jobs SET status = 'done', updated_at = unixepoch() WHERE id = ?`,
    )
    .bind(job.id);

  const results = await db.batch([releaseUpdate, appliedLog, markDone]);

  if (results[1].meta.changes === 0) {
    // Double-apply race: we over-released the op counter.
    // Corrective: RE-INCREMENT the same column by releaseCount on the SAME period_key.
    // eslint-disable-next-line no-console
    console.log(
      JSON.stringify({
        event: 'r2_compensation_double_apply',
        idempotency_key: job.idempotency_key,
      }),
    );

    const correctiveKey = `corrective:${job.idempotency_key}`;
    const alreadyCorrected = await db
      .prepare(`SELECT 1 FROM r2_compensation_applied WHERE idempotency_key = ?`)
      .bind(correctiveKey)
      .first<{ 1: number }>();

    if (alreadyCorrected == null) {
      // Template literal is safe here: `column` is one of two hardcoded string literals.
      const restoreCounter = db
        .prepare(
          `UPDATE r2_operation_usage SET ${column} = ${column} + ?, updated_at = unixepoch()
           WHERE period_key = ?`,
        )
        .bind(releaseCount, periodKey);

      const correctiveFence = db
        .prepare(
          `INSERT INTO r2_compensation_applied (idempotency_key, applied_at) VALUES (?, unixepoch()) ON CONFLICT DO NOTHING`,
        )
        .bind(correctiveKey);

      await db.batch([restoreCounter, correctiveFence]);
    }
  }
}

// ──────────────────────────────────────────────
// reconcile_usage
// MVP: alert-only. Reserve Class B for bucket.list(), defer if rejected.
// Requires bucket binding — defer with a transient back-off if absent.
// ──────────────────────────────────────────────
async function applyReconcileUsage(
  db: D1Like,
  bucket: R2Like | undefined,
  cfg: R2CostConfig,
  job: ClaimableJob,
): Promise<void> {
  if (bucket == null) {
    // Bucket binding absent — defer, do NOT fail permanently.
    // eslint-disable-next-line no-console
    console.log(
      JSON.stringify({
        event: 'r2_compensation_bucket_missing',
        job_type: job.job_type,
        job_id: job.id,
      }),
    );
    await markTransient(db, job);

    return;
  }

  const nowMs = Date.now();
  const periodKey = derivePeriodKey(nowMs, cfg.billingPeriodStartDay);
  const nowSec = Math.floor(nowMs / 1000);

  // Ensure the period row exists (idempotent seed).
  await db
    .prepare(
      `INSERT INTO r2_operation_usage (period_key, class_a_used, class_b_used, updated_at)
       VALUES (?, 0, 0, ?) ON CONFLICT (period_key) DO NOTHING`,
    )
    .bind(periodKey, nowSec)
    .run();

  // Reserve Class B for the first list() page before walking.
  const firstPageReserved = await db
    .prepare(
      `UPDATE r2_operation_usage
       SET class_b_used = class_b_used + ?, updated_at = ?
       WHERE period_key = ? AND class_b_used + ? <= ?`,
    )
    .bind(1, nowSec, periodKey, 1, cfg.classBMonthlyLimit)
    .run();

  if (firstPageReserved.meta.changes !== 1) {
    // Class B cap hit — defer to next Cron tick.
    await markTransient(db, job);

    return;
  }

  // Walk the full bucket via cursor loop (alert-only; do NOT mutate used_bytes).
  // Mirror the cursor pattern from applyRebuildFromR2. Reserve one Class B op
  // per additional list() call beyond the first.
  let walkSum = 0;
  let walkCursor: string | undefined;
  let walking = true;
  let capTruncated = false;

  while (walking) {
    // eslint-disable-next-line no-await-in-loop
    const page = await bucket.list({ cursor: walkCursor, limit: 1000 });

    for (let i = 0; i < page.objects.length; i += 1) {
      walkSum += page.objects[i].size;
    }

    if (!page.truncated) {
      walking = false;
    } else {
      walkCursor = page.cursor;

      // Reserve one additional Class B op for the next page.
      // eslint-disable-next-line no-await-in-loop
      const extraReserved = await db
        .prepare(
          `UPDATE r2_operation_usage
           SET class_b_used = class_b_used + ?, updated_at = ?
           WHERE period_key = ? AND class_b_used + ? <= ?`,
        )
        .bind(1, nowSec, periodKey, 1, cfg.classBMonthlyLimit)
        .run();

      if (extraReserved.meta.changes !== 1) {
        // Class B cap exhausted while the bucket is still truncated: the walk is
        // INCOMPLETE. Drawing a drift conclusion from a partial walkSum vs the full
        // D1 used_bytes would emit a bogus alert. Defer so the job genuinely retries
        // the full walk on a later tick once Class B budget is available again.
        capTruncated = true;
        walking = false;
      }
    }
  }

  if (capTruncated) {
    await markTransient(db, job);

    return;
  }

  // Compare against D1 used_bytes (alert-only).
  const storageRow = await db
    .prepare(`SELECT used_bytes FROM r2_storage_usage WHERE bucket_name = ?`)
    .bind(cfg.bucketName)
    .first<{ used_bytes: number }>();

  const d1UsedBytes = storageRow?.used_bytes ?? 0;
  const delta = Math.abs(walkSum - d1UsedBytes);

  if (delta > 0) {
    // eslint-disable-next-line no-console
    console.log(
      JSON.stringify({
        event: 'r2_storage_drift_detected',
        walk_sum: walkSum,
        d1_used_bytes: d1UsedBytes,
        delta,
      }),
    );
  }

  // Mark done (applied-log fence + mark done).
  const appliedLog = db
    .prepare(
      `INSERT INTO r2_compensation_applied (idempotency_key, applied_at) VALUES (?, unixepoch()) ON CONFLICT DO NOTHING`,
    )
    .bind(job.idempotency_key);

  const markDone = db
    .prepare(
      `UPDATE r2_compensation_jobs SET status = 'done', updated_at = unixepoch() WHERE id = ?`,
    )
    .bind(job.id);

  await db.batch([appliedLog, markDone]);
}

// ──────────────────────────────────────────────
// Failure helpers
// ──────────────────────────────────────────────
async function markTransient(db: D1Like, job: ClaimableJob): Promise<void> {
  const backoff = computeBackoff(job.attempts);

  await db
    .prepare(
      `UPDATE r2_compensation_jobs
       SET status = 'pending', next_attempt_at = unixepoch() + ?, running_since = NULL, updated_at = unixepoch()
       WHERE id = ?`,
    )
    .bind(backoff, job.id)
    .run();
}

async function markFailed(db: D1Like, job: ClaimableJob): Promise<void> {
  await db
    .prepare(
      `UPDATE r2_compensation_jobs
       SET status = 'failed', updated_at = unixepoch()
       WHERE id = ?`,
    )
    .bind(job.id)
    .run();
}

async function handleJobFailure(
  db: D1Like,
  cfg: R2CostConfig,
  job: ClaimableJob,
): Promise<void> {
  // job.attempts is the PRE-claim value (from the SELECT before the claim UPDATE
  // did `attempts = attempts + 1`). Add 1 to compare against the actual
  // post-claim attempt count.
  if (job.attempts + 1 >= cfg.compensationMaxAttempts) {
    await db
      .prepare(
        `UPDATE r2_compensation_jobs SET status = 'failed', updated_at = unixepoch() WHERE id = ?`,
      )
      .bind(job.id)
      .run();

    // eslint-disable-next-line no-console
    console.log(
      JSON.stringify({
        event: 'r2_compensation_failed',
        job_type: job.job_type,
        idempotency_key: job.idempotency_key,
        attempts: job.attempts,
      }),
    );

    return;
  }

  await markTransient(db, job);
}
