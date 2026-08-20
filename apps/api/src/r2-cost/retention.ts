// Retention purge for soft-deleted r2_objects and reports rows.
//
// Bind order: [nowSeconds, retentionDays] for each DELETE (i.e., `? - (? * 86400)`).
//
// Design note — Worker wall clock vs D1 server time:
//   The spec SQL uses `unixepoch()` (D1 server time). This implementation instead
//   binds `nowSeconds` explicitly so tests can pass a deterministic constant without
//   mocking Date.now() or D1. In production `nowSeconds = Math.floor(Date.now()/1000)`
//   (Worker wall clock). The trade-off is acceptable because the retention window is
//   days wide; a few seconds of clock skew between the Worker and D1 is inconsequential.
//   For sub-minute precision comparisons (e.g., claim TTL), use `unixepoch()` directly.
//
// X-2: `deleted_at` is stored in SECONDS (unixepoch). `reports.created_at` is ms and
//   is irrelevant here — purge is keyed solely on `deleted_at`.
//
// X-8 column type discipline:
//   r2_objects guard: object_id = r2_objects.id  (INTEGER = INTEGER, no LIKE)
//   reports guard:    report_id = reports.report_id (TEXT = TEXT, no LIKE)

import type { D1Like } from './d1-types';

export interface PurgeTombstonesResult {
  objectsPurged: number;
  reportsPurged: number;
}

/**
 * Hard-purge soft-deleted `r2_objects` and `reports` rows older than
 * `retentionDays`. Each DELETE skips rows that still have a pending or
 * running compensation job referencing them (guard by column equality,
 * not LIKE — spec X-8).
 *
 * @param db            D1 database binding (or MockD1 in tests).
 * @param retentionDays Number of days. Rows deleted more than this many days
 *                      ago are eligible for hard purge.
 * @param nowSeconds    Seconds since epoch. Defaults to `Math.floor(Date.now()/1000)`.
 *                      Pass an explicit value in tests for determinism.
 */
export async function purgeTombstones(
  db: D1Like,
  retentionDays: number,
  nowSeconds?: number,
): Promise<PurgeTombstonesResult> {
  const now = nowSeconds ?? Math.floor(Date.now() / 1000);

  const objectsResult = await db
    .prepare(
      `DELETE FROM r2_objects
       WHERE deleted_at IS NOT NULL
         AND deleted_at < ? - (? * 86400)
         AND NOT EXISTS (
           SELECT 1 FROM r2_compensation_jobs
           WHERE status IN ('pending','running')
             AND object_id = r2_objects.id
         )`,
    )
    .bind(now, retentionDays)
    .run();

  const reportsResult = await db
    .prepare(
      `DELETE FROM reports
       WHERE deleted_at IS NOT NULL
         AND deleted_at < ? - (? * 86400)
         AND NOT EXISTS (
           SELECT 1 FROM r2_compensation_jobs
           WHERE status IN ('pending','running')
             AND report_id = reports.report_id
         )`,
    )
    .bind(now, retentionDays)
    .run();

  const objectsPurged = objectsResult.meta.changes;
  const reportsPurged = reportsResult.meta.changes;

  // eslint-disable-next-line no-console
  console.log(
    JSON.stringify({
      event: 'r2_tombstone_purge',
      objectsPurged,
      reportsPurged,
      retentionDays,
      nowSeconds: now,
    }),
  );

  return { objectsPurged, reportsPurged };
}
