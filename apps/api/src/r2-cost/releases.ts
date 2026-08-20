import type { D1Like } from './d1-types';

/**
 * Release a held storage reservation, idempotently. The pre-batch SELECT on the
 * applied-log is the runtime decision: if the key was already applied, no-op.
 * Otherwise the batch writes the applied-log fence + the reserved_bytes decrement
 * atomically. Underflow-guarded by `reserved_bytes >= ?`.
 */
export async function releaseStorageReservation(
  db: D1Like,
  args: { bucketName: string; bytes: number; idempotencyKey: string; nowSeconds: number },
): Promise<void> {
  const already = await db
    .prepare(`SELECT 1 FROM r2_compensation_applied WHERE idempotency_key = ?`)
    .bind(args.idempotencyKey)
    .first<{ 1: number }>();

  if (already) return;

  const insertApplied = db
    .prepare(
      `INSERT INTO r2_compensation_applied (idempotency_key, applied_at)
       VALUES (?, ?) ON CONFLICT DO NOTHING`,
    )
    .bind(args.idempotencyKey, args.nowSeconds);

  const release = db
    .prepare(
      `UPDATE r2_storage_usage
       SET reserved_bytes = reserved_bytes - ?, updated_at = ?
       WHERE bucket_name = ? AND reserved_bytes >= ?`,
    )
    .bind(args.bytes, args.nowSeconds, args.bucketName, args.bytes);

  await db.batch([insertApplied, release]);
}

/**
 * Release a Class B operation reservation, idempotently. The pre-batch SELECT
 * on the applied-log is the runtime decision: if the key was already applied,
 * no-op. Otherwise the batch writes the applied-log fence + the class_b_used
 * decrement atomically. Underflow-guarded by `WHERE class_b_used >= ?`.
 *
 * Spec bind order — Statement 1: [idempotency_key, applied_at].
 * Statement 2: [release_count, updated_at, period_key, release_count].
 *
 * Plan A Task 5b already added the corresponding `class_b_used = class_b_used - ?`
 * UPDATE branch to MockD1.run(), so no mock changes are needed here.
 */
export async function releaseClassBOperation(
  db: D1Like,
  args: { periodKey: string; count: number; idempotencyKey: string; nowSeconds: number },
): Promise<void> {
  const already = await db
    .prepare(`SELECT 1 FROM r2_compensation_applied WHERE idempotency_key = ?`)
    .bind(args.idempotencyKey)
    .first<{ 1: number }>();

  if (already) return;

  const insertApplied = db
    .prepare(
      `INSERT INTO r2_compensation_applied (idempotency_key, applied_at)
       VALUES (?, ?) ON CONFLICT DO NOTHING`,
    )
    .bind(args.idempotencyKey, args.nowSeconds);

  const release = db
    .prepare(
      `UPDATE r2_operation_usage
       SET class_b_used = class_b_used - ?, updated_at = ?
       WHERE period_key = ?
         AND class_b_used >= ?`,
    )
    .bind(args.count, args.nowSeconds, args.periodKey, args.count);

  await db.batch([insertApplied, release]);
}
