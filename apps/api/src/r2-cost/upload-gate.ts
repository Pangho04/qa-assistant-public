// ---------------------------------------------------------------------------
// Types
// ---------------------------------------------------------------------------

import type { D1Like, D1Statement } from './d1-types';

export interface ObjectToWrite {
  key: string;
  sizeBytes: number;
  role: 'packet' | 'report' | 'screenshot';
}

export interface FinalizeBatchArgs {
  bucketName: string;
  reportId: string;
  incomingBytes: number;
  objects: ObjectToWrite[];
  nowSeconds: number;
}

// ---------------------------------------------------------------------------
// Pure computations
// ---------------------------------------------------------------------------

/**
 * Total bytes that will be reserved and billed. Computed from the serialized
 * strings (UTF-8 byte length) + raw screenshot buffer size.
 * Spec Upload Flow step 3.
 */
export function computeIncomingBytes(
  packetJson: string,
  reportJson: string,
  screenshotByteLength: number | null,
): number {
  const encoder = new TextEncoder();
  const packetBytes = encoder.encode(packetJson).byteLength;
  const reportBytes = encoder.encode(reportJson).byteLength;
  const ssBytes = screenshotByteLength ?? 0;

  return packetBytes + reportBytes + ssBytes;
}

/**
 * Number of Class A operations needed: one per object written (direct bucket.put
 * = 1 op each). H-6: screenshot is optional, so count = 2 or 3.
 * Spec Upload Flow step 4.
 */
export function computeClassANeeded(hasScreenshot: boolean): number {
  return hasScreenshot ? 3 : 2;
}

// ---------------------------------------------------------------------------
// Finalize batch builder
// ---------------------------------------------------------------------------

/**
 * Assemble the atomic finalize db.batch statements (spec Upload Flow step 11).
 * Statement ordering:
 *   1. Convert reservation to used_bytes (underflow-guarded).
 *   2..N+1. One r2_objects INSERT per written object.
 *   N+2. Set reports.status = 'active'.
 *
 * Returns a D1Statement[] (canonical r2-cost type). No conditional types —
 * callers pass this directly to db.batch().
 *
 * Precondition: actual_bytes_total === incomingBytes (spec invariant).
 * If the finalize batch throws (e.g. UNIQUE violation on object_key),
 * the entire batch is rolled back — see Task 7 test.
 */
export function buildFinalizeBatch(db: D1Like, args: FinalizeBatchArgs): D1Statement[] {
  const { bucketName, reportId, incomingBytes, objects, nowSeconds } = args;

  // Statement 1: reservation → used (spec step 11, statement 1).
  // The underflow guard (reserved_bytes >= ?) ensures a partial-commit is impossible.
  const reservationToUsed = db
    .prepare(
      `UPDATE r2_storage_usage
       SET reserved_bytes = reserved_bytes - ?,
           used_bytes = used_bytes + ?,
           updated_at = ?
       WHERE bucket_name = ?
         AND reserved_bytes >= ?`,
    )
    .bind(incomingBytes, incomingBytes, nowSeconds, bucketName, incomingBytes);

  // Statements 2..N+1: one row per written object.
  // If any key already exists (UNIQUE on object_key), the whole batch rolls back.
  const objectInserts = objects.map((obj) =>
    db
      .prepare(
        `INSERT INTO r2_objects (report_id, object_key, size_bytes, object_role, created_at)
         VALUES (?, ?, ?, ?, ?)`,
      )
      .bind(reportId, obj.key, obj.sizeBytes, obj.role, nowSeconds),
  );

  // Statement N+2: mark report active.
  const markActive = db
    .prepare(`UPDATE reports SET status = 'active' WHERE report_id = ?`)
    .bind(reportId);

  return [reservationToUsed, ...objectInserts, markActive];
}
