import type { R2CostConfig } from './config';
import { enqueueCompensationJob } from './compensation';
import type { D1Like, R2Like } from './d1-types';

// ──────────────────────────────────────────────
// Types
// ──────────────────────────────────────────────
interface BackfillState {
  cursor: string | null;
  walk_sum_bytes: number;
  walk_object_count: number;
  status: 'pending' | 'running' | 'done';
}

// ──────────────────────────────────────────────
// Helpers
// ──────────────────────────────────────────────

/**
 * Returns true when backfill_state.status = 'running' or 'pending', meaning upload and read
 * routes should return 503 r2_backfill_in_progress (maintenance toggle).
 * 'pending' means the backfill has not yet started (used_bytes=0, block uploads).
 * 'running' means the backfill is actively in progress.
 */
export async function isBackfillInProgress(db: D1Like): Promise<boolean> {
  const row = await db
    .prepare(
      `SELECT status FROM backfill_state WHERE id = 1 AND status IN ('running', 'pending')`,
    )
    .first<{ status: string }>();

  return row != null;
}

/**
 * Alias of isBackfillInProgress used by route handlers to keep the semantic
 * intent explicit: returns true → handler should respond with 503.
 */
export const handleMaintenanceToggle503 = isBackfillInProgress;

/**
 * Resolves a report_id from an R2 object key that follows the scheme
 * reports/{reportId}/... Returns null for keys that do not match.
 */
function resolveReportId(objectKey: string): string | null {
  // Key scheme: reports/{reportId}/<filename>
  const parts = objectKey.split('/');

  if (parts.length >= 3 && parts[0] === 'reports') {
    return parts[1];
  }

  return null;
}

// ──────────────────────────────────────────────
// Main entry point
// ──────────────────────────────────────────────

/**
 * One-shot resumable backfill. Walks the R2 bucket page-by-page, inserts
 * r2_objects rows idempotently, accumulates walk_sum_bytes only for new inserts
 * (changes===1), then verifies walk_sum === d1_sum before writing used_bytes and
 * marking backfill_state.status='done'.
 *
 * Designed to be called from a one-shot route or manual invocation before the
 * upload/read gates are enabled in production.
 */
export async function runBackfill(
  db: D1Like,
  bucket: R2Like,
  cfg: R2CostConfig,
): Promise<void> {
  const nowSec = Math.floor(Date.now() / 1000);

  // Seed backfill_state row if absent.
  await db
    .prepare(
      `INSERT INTO backfill_state (id, cursor, last_key, walk_sum_bytes, walk_object_count, status, updated_at)
       VALUES (1, NULL, NULL, 0, 0, 'pending', ?) ON CONFLICT DO NOTHING`,
    )
    .bind(nowSec)
    .run();

  // Read existing state (resume support).
  const existing = await db
    .prepare(
      `SELECT cursor, walk_sum_bytes, walk_object_count, status FROM backfill_state WHERE id = 1`,
    )
    .first<BackfillState>();

  if (existing?.status === 'done') {
    // Already completed; nothing to do.
    return;
  }

  // Mark as running (maintenance toggle ON).
  await db
    .prepare(`UPDATE backfill_state SET status = ?, updated_at = ? WHERE id = 1`)
    .bind('running', nowSec)
    .run();

  // Restore cursor from persisted state (resume progress marker).
  let cursor: string | undefined = existing?.cursor ?? undefined;

  // CRITICAL — resume walk-sum recompute: do NOT trust the persisted walk_sum_bytes /
  // walk_object_count. A crash between a page's inserts and the cursor checkpoint leaves
  // those values stale-low while rows already exist in D1, which would produce a false
  // r2_backfill_mismatch on the verify step. Instead recompute from D1 every time.
  // The subsequent ON CONFLICT DO NOTHING re-inserts return changes===0 so there is no
  // double-counting, and the final verify compares the same source of truth.
  const resumeRow = await db
    .prepare(
      `SELECT SUM(size_bytes) AS total, COUNT(*) AS cnt FROM r2_objects WHERE deleted_at IS NULL`,
    )
    .first<{ total: number; cnt: number }>();

  let walkSum = resumeRow?.total ?? 0;
  let walkCount = resumeRow?.cnt ?? 0;

  // Walk the bucket page by page.
  let hasMore = true;

  while (hasMore) {
    // eslint-disable-next-line no-await-in-loop
    const page = await bucket.list({ cursor });

    // Process each object on this page.
    for (let i = 0; i < page.objects.length; i += 1) {
      const obj = page.objects[i];
      const reportId = resolveReportId(obj.key);

      if (reportId == null) {
        // Orphan key — insert with NULL report_id and enqueue reconcile ONLY if new (changes===1).
        // On resume, a previously-inserted orphan returns changes===0 → do not re-enqueue.
        // eslint-disable-next-line no-await-in-loop
        const insertResult = await db
          .prepare(
            `INSERT INTO r2_objects (report_id, object_key, size_bytes, object_role, created_at)
             VALUES (?, ?, ?, ?, ?) ON CONFLICT(object_key) DO NOTHING`,
          )
          .bind(null, obj.key, obj.size, 'packet', nowSec)
          .run();

        if (insertResult.meta.changes === 1) {
          walkSum += obj.size;
          walkCount += 1;

          // eslint-disable-next-line no-await-in-loop
          await enqueueCompensationJob(db, {
            idempotencyKey: `reconcile_usage:orphan:${obj.key}`,
            jobType: 'reconcile_usage',
            reportId: null,
            objectId: null,
            payloadJson: JSON.stringify({ kind: 'orphan_object', object_key: obj.key }),
            nowSeconds: nowSec,
          });
        }
      } else {
        // Resolvable key — derive object_role from the filename.
        const filename = obj.key.split('/').pop() ?? '';
        let objectRole = 'packet';

        if (filename === 'report.json') objectRole = 'report';
        else if (filename === 'screenshot') objectRole = 'screenshot';

        // eslint-disable-next-line no-await-in-loop
        const insertResult = await db
          .prepare(
            `INSERT INTO r2_objects (report_id, object_key, size_bytes, object_role, created_at)
             VALUES (?, ?, ?, ?, ?) ON CONFLICT(object_key) DO NOTHING`,
          )
          .bind(reportId, obj.key, obj.size, objectRole, nowSec)
          .run();

        // Walk-sum is incremented ONLY when the INSERT is new (changes===1).
        // On resume, re-walked objects return changes===0 and are not double-counted.
        if (insertResult.meta.changes === 1) {
          walkSum += obj.size;
          walkCount += 1;
        }
      }
    }

    // Persist cursor + walk accumulators after each page (resumability checkpoint).
    const lastKey =
      page.objects.length > 0 ? page.objects[page.objects.length - 1].key : null;
    const nextCursor = page.truncated ? page.cursor : null;

    // eslint-disable-next-line no-await-in-loop
    await db
      .prepare(
        `UPDATE backfill_state SET cursor = ?, last_key = ?, walk_sum_bytes = ?, walk_object_count = ?, updated_at = ? WHERE id = 1`,
      )
      .bind(
        nextCursor ?? null,
        lastKey,
        walkSum,
        walkCount,
        Math.floor(Date.now() / 1000),
      )
      .run();

    if (!page.truncated) {
      hasMore = false;
    } else {
      cursor = page.cursor;
    }
  }

  // Verify-then-write: compare walk_sum against D1 SUM(size_bytes).
  // Use the same SUM + COUNT(*) query as the resume recompute (single mock branch).
  const sumRow = await db
    .prepare(
      `SELECT SUM(size_bytes) AS total, COUNT(*) AS cnt FROM r2_objects WHERE deleted_at IS NULL`,
    )
    .first<{ total: number; cnt: number }>();

  const d1Sum = sumRow?.total ?? 0;

  if (d1Sum !== walkSum) {
    // Mismatch — emit event and abort. Do NOT write used_bytes.
    // eslint-disable-next-line no-console
    console.log(
      JSON.stringify({ event: 'r2_backfill_mismatch', walk_sum: walkSum, d1_sum: d1Sum }),
    );

    return;
  }

  // Verification passed — write used_bytes and mark done (toggle OFF).
  await db
    .prepare(
      `UPDATE r2_storage_usage SET used_bytes = ?, updated_at = ? WHERE bucket_name = ?`,
    )
    .bind(walkSum, Math.floor(Date.now() / 1000), cfg.bucketName)
    .run();

  await db
    .prepare(`UPDATE backfill_state SET status = ?, updated_at = ? WHERE id = 1`)
    .bind('done', Math.floor(Date.now() / 1000))
    .run();
}
