import type { R2CostConfig } from './config';
import { reserveClassA } from './reservations';
import { enqueueCompensationJob } from './compensation';
import type { D1Like, D1Statement, R2Like } from './d1-types';

export interface CleanupResult {
  bytesFreed: number;
  /** True when Class A cap failure blocked cleanup — caller should return 429 r2_write_limit. */
  classACapFail?: boolean;
}

interface ClaimedObject {
  id: number;
  object_key: string;
  size_bytes: number;
}

/**
 * Run oldest-first cleanup for up to cfg.cleanupBatchReports reports.
 *
 * Steps per spec Cleanup Flow:
 * 1. SELECT oldest candidates (step 1).
 * 2. Generate claimId = crypto.randomUUID() (step 2 / X-3).
 * 3. Claim each report via conditional UPDATE; own only reports with changes===1 (step 2).
 * 4. Load live r2_objects for claimed reports (step 3).
 * 5. Reserve Class A = total delete count (step 4). On cap fail, release all claims, return classACapFail.
 * 6. Per-report loop:
 *    a. Pre-commit insurance: enqueue subtract_used_bytes job per object (step 7). On failure, release claim + skip.
 *    b. R2 delete calls (step 5). Track actualDeleteCalls.
 *    c. db.batch: applied-log fences + per-object soft-delete + aggregate subtract + report soft-delete (step 6).
 * 7. Stop when used_bytes < cleanTargetBytes or batch exhausted (step 10).
 * 8. Refund unused Class A reservations (step 8).
 * 9. Emit r2_cleanup_run (step X-7).
 */
export async function runCleanup(
  db: D1Like,
  bucket: R2Like,
  cfg: R2CostConfig,
  periodKey: string,
  nowSeconds: number,
): Promise<CleanupResult> {
  const startMs = Date.now();
  const batchLimit = cfg.cleanupBatchReports;

  // Step 1: SELECT oldest unclaimed candidates.
  // status = 'active' guard: prevents claiming in-flight 'pending' uploads or
  // 'failed' rows — only finalized active reports are eligible for eviction.
  const candidateRes = await db
    .prepare(
      `SELECT report_id FROM reports
       WHERE deleted_at IS NULL
         AND status = 'active'
         AND (cleanup_claimed_at IS NULL OR cleanup_claimed_at < unixepoch() - ?)
       ORDER BY created_at ASC LIMIT ?`,
    )
    .bind(cfg.claimTtlSeconds, batchLimit)
    .all<{ report_id: string }>();

  const candidates = candidateRes.results;

  if (candidates.length === 0) {
    return { bytesFreed: 0 };
  }

  // Step 2: Generate one claimId per cleanup run (X-3); also serves as cleanup_run_id.
  const claimId = crypto.randomUUID();

  // Step 2 (continued): Claim each candidate.
  const claimedReportIds: string[] = [];

  for (let i = 0; i < candidates.length; i += 1) {
    const reportId = candidates[i]!.report_id;
    // eslint-disable-next-line no-await-in-loop
    const res = await db
      .prepare(
        `UPDATE reports
         SET cleanup_claimed_at = unixepoch(), cleanup_claim_id = ?
         WHERE report_id = ?
           AND deleted_at IS NULL
           AND (cleanup_claimed_at IS NULL OR cleanup_claimed_at < unixepoch() - ?)`,
      )
      .bind(claimId, reportId, cfg.claimTtlSeconds)
      .run();

    if (res.meta.changes === 1) {
      claimedReportIds.push(reportId);
    }
  }

  if (claimedReportIds.length === 0) {
    return { bytesFreed: 0 };
  }

  // Step 3: Load live objects for all claimed reports.
  const reportObjects = new Map<string, ClaimedObject[]>();

  for (let i = 0; i < claimedReportIds.length; i += 1) {
    const reportId = claimedReportIds[i]!;
    // eslint-disable-next-line no-await-in-loop
    const objRes = await db
      .prepare(
        `SELECT id, object_key, size_bytes FROM r2_objects
         WHERE report_id = ? AND deleted_at IS NULL`,
      )
      .bind(reportId)
      .all<ClaimedObject>();

    reportObjects.set(reportId, objRes.results);
  }

  // Step 4: Reserve Class A = total object count across all claimed reports.
  let totalDeleteCount = 0;

  reportObjects.forEach((objs) => {
    totalDeleteCount += objs.length;
  });

  const classAOk = await reserveClassA(db, {
    periodKey,
    count: totalDeleteCount,
    limit: cfg.classAMonthlyLimit,
    nowSeconds,
  });

  if (!classAOk) {
    // Cap failure: release all claims taken this run (spec step 4 cap-fail path).
    await db
      .prepare(
        `UPDATE reports
         SET cleanup_claimed_at = NULL, cleanup_claim_id = NULL
         WHERE cleanup_claim_id = ?
           AND deleted_at IS NULL`,
      )
      .bind(claimId)
      .run();

    return { bytesFreed: 0, classACapFail: true };
  }

  // Step 5–6: Per-report loop.
  let bytesFreed = 0;
  let actualDeleteCalls = 0;
  const storageRow = await db
    .prepare(`SELECT used_bytes FROM r2_storage_usage WHERE bucket_name = ?`)
    .bind(cfg.bucketName)
    .first<{ used_bytes: number }>();

  let currentUsedBytes = storageRow ? storageRow.used_bytes : 0;

  for (let ri = 0; ri < claimedReportIds.length; ri += 1) {
    const reportId = claimedReportIds[ri]!;
    const objects = reportObjects.get(reportId) ?? [];

    if (objects.length > 0) {
      // Step 7 (pre-commit insurance): enqueue subtract_used_bytes job per object
      // BEFORE R2 deletes. If any enqueue fails, release this report's claim and skip.
      let insuranceFailed = false;

      for (let oi = 0; oi < objects.length; oi += 1) {
        const obj = objects[oi]!;

        if (!insuranceFailed) {
          try {
            // eslint-disable-next-line no-await-in-loop
            await enqueueCompensationJob(db, {
              idempotencyKey: `subtract_used_bytes:${obj.id}`,
              jobType: 'subtract_used_bytes',
              reportId,
              objectId: obj.id,
              payloadJson: JSON.stringify({ size_bytes: obj.size_bytes }),
              nowSeconds,
            });
          } catch {
            insuranceFailed = true;
          }
        }
      }

      if (insuranceFailed) {
        // Release this single report's claim.
        // eslint-disable-next-line no-await-in-loop
        await db
          .prepare(
            `UPDATE reports
             SET cleanup_claimed_at = NULL, cleanup_claim_id = NULL
             WHERE report_id = ?
               AND cleanup_claim_id = ?`,
          )
          .bind(reportId, claimId)
          .run();
      } else {
        // Step 5: R2 delete calls (treat missing as success per spec step 5).
        for (let oi = 0; oi < objects.length; oi += 1) {
          const obj = objects[oi]!;

          // eslint-disable-next-line no-await-in-loop
          await bucket.delete(obj.object_key).catch(() => undefined);
          actualDeleteCalls += 1;
        }

        // Step 6: db.batch — applied-log fences + per-object soft-delete + aggregate subtract + report soft-delete.
        const objectIds = objects.map((o) => o.id);
        const idPlaceholders = objectIds.map(() => '?').join(', ');

        const batchStatements: D1Statement[] = [];

        // Statements 1..n: per-object applied-log fence.
        objects.forEach((obj) => {
          batchStatements.push(
            db
              .prepare(
                `INSERT INTO r2_compensation_applied (idempotency_key, applied_at) VALUES (?, ?) ON CONFLICT DO NOTHING`,
              )
              .bind(`subtract_used_bytes:${obj.id}`, nowSeconds),
          );
        });

        // Statements n+1..2n: per-object soft-delete.
        objects.forEach((obj) => {
          batchStatements.push(
            db
              .prepare(
                `UPDATE r2_objects SET deleted_at = ?, cleanup_run_id = ? WHERE id = ? AND deleted_at IS NULL`,
              )
              .bind(nowSeconds, claimId, obj.id),
          );
        });

        // Statement 2n+1: aggregate subtract.
        // Bind order: [claimId, id_1..id_n, nowSeconds, bucketName, claimId, id_1..id_n]
        batchStatements.push(
          db
            .prepare(
              `UPDATE r2_storage_usage
             SET used_bytes = used_bytes - (
                   SELECT COALESCE(SUM(size_bytes), 0)
                   FROM r2_objects
                   WHERE cleanup_run_id = ?
                     AND id IN (${idPlaceholders})
                 ),
                 updated_at = ?
             WHERE bucket_name = ?
               AND used_bytes >= (
                   SELECT COALESCE(SUM(size_bytes), 0)
                   FROM r2_objects
                   WHERE cleanup_run_id = ?
                     AND id IN (${idPlaceholders})
                 )`,
            )
            .bind(
              claimId,
              ...objectIds,
              nowSeconds,
              cfg.bucketName,
              claimId,
              ...objectIds,
            ),
        );

        // Statement 2n+2: report soft-delete + release claim.
        batchStatements.push(
          db
            .prepare(
              `UPDATE reports
             SET deleted_at = ?, cleanup_claimed_at = NULL, cleanup_claim_id = NULL
             WHERE report_id = ?
               AND deleted_at IS NULL
               AND cleanup_claim_id = ?`,
            )
            .bind(nowSeconds, reportId, claimId),
        );

        // eslint-disable-next-line no-await-in-loop
        const batchResults = await db.batch(batchStatements);

        const objectSizeSum = objects.reduce((sum, o) => sum + o.size_bytes, 0);

        // The aggregate subtract is at index 2n (n = objects.length): applied-log fences
        // occupy 0..n-1, per-object soft-deletes occupy n..2n-1.
        const subtractIndex = 2 * objects.length;
        const subtractChanged = batchResults[subtractIndex]?.meta.changes ?? 0;

        // Only mirror the subtract when the DB row was actually updated.
        // If changes===0, the underflow guard blocked the subtract (concurrent stale
        // used_bytes); keeping the mirror in sync prevents premature loop termination.
        if (subtractChanged > 0) {
          bytesFreed += objectSizeSum;
          currentUsedBytes -= objectSizeSum;
        }
      }
    } else {
      // Zero live objects: still soft-delete the report and release the claim
      // so cleanup converges and reads stop returning spurious r2_report_gone.
      // eslint-disable-next-line no-await-in-loop
      await db
        .prepare(
          `UPDATE reports
           SET deleted_at = ?, cleanup_claimed_at = NULL, cleanup_claim_id = NULL
           WHERE report_id = ?
             AND deleted_at IS NULL
             AND cleanup_claim_id = ?`,
        )
        .bind(nowSeconds, reportId, claimId)
        .run();
    }

    // Step 10: Stop when usage is below cleanTargetBytes.
    if (currentUsedBytes < cfg.storageCleanTargetBytes) {
      break;
    }
  }

  // Step 8: Refund unused Class A reservations (only operations reserved but not attempted).
  const unusedClassA = totalDeleteCount - actualDeleteCalls;

  if (unusedClassA > 0) {
    try {
      await db
        .prepare(
          `UPDATE r2_operation_usage
           SET class_a_used = class_a_used - ?, updated_at = ?
           WHERE period_key = ? AND class_a_used >= ?`,
        )
        .bind(unusedClassA, nowSeconds, periodKey, unusedClassA)
        .run();
    } catch {
      // Inline refund failed; enqueue compensation.
      await enqueueCompensationJob(db, {
        idempotencyKey: `release_class_a:${claimId}:over_reservation`,
        jobType: 'release_class_a_operation',
        reportId: null,
        objectId: null,
        payloadJson: JSON.stringify({
          release_count: unusedClassA,
          period_key: periodKey,
        }),
        nowSeconds,
      }).catch(() => undefined);
    }
  }

  // Step X-7: Observability — emit r2_cleanup_run event with duration_ms for spec parity.
  // eslint-disable-next-line no-console
  console.log(
    JSON.stringify({
      event: 'r2_cleanup_run',
      reports_deleted: claimedReportIds.length,
      bytes_freed: bytesFreed,
      class_a_reserved: totalDeleteCount,
      class_a_actual: actualDeleteCalls,
      cleanup_run_id: claimId,
      duration_ms: Date.now() - startMs,
    }),
  );

  return { bytesFreed };
}
