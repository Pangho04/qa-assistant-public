import type { D1Like } from './d1-types';

export type CompensationJobType =
  | 'delete_objects'
  | 'release_storage_reservation'
  | 'subtract_used_bytes'
  | 'add_used_bytes'
  | 'release_class_a_operation'
  | 'release_class_b_operation'
  | 'reconcile_usage'
  | 'rebuild_from_r2';

/**
 * Enqueue a compensation job with the one canonical bind shape. The UNIQUE
 * idempotency_key + ON CONFLICT DO NOTHING make repeated enqueues no-ops, so
 * producers (Plan B abort paths, Plan D cleanup) can call this freely.
 */
export async function enqueueCompensationJob(
  db: D1Like,
  args: {
    idempotencyKey: string;
    jobType: CompensationJobType;
    reportId: string | null;
    objectId: number | null;
    payloadJson: string;
    nowSeconds: number;
  },
): Promise<void> {
  await db
    .prepare(
      `INSERT INTO r2_compensation_jobs
         (idempotency_key, job_type, report_id, object_id, payload_json, status, attempts, next_attempt_at, running_since, created_at, updated_at)
       VALUES (?, ?, ?, ?, ?, 'pending', 0, 0, NULL, ?, ?)
       ON CONFLICT (idempotency_key) DO NOTHING`,
    )
    .bind(
      args.idempotencyKey,
      args.jobType,
      args.reportId,
      args.objectId,
      args.payloadJson,
      args.nowSeconds,
      args.nowSeconds,
    )
    .run();
}
