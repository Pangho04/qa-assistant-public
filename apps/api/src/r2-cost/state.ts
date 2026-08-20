import type { D1Like } from './d1-types';

/**
 * State-error preflight (spec State Error Detection #1): the storage singleton
 * row must exist. Run once at request start, BEFORE any reservation, to avoid a
 * TOCTOU race with the conditional UPDATE. ok=false → caller returns 503
 * r2_storage_state_error and enqueues a reconcile_usage job (in a later plan).
 */
export async function stateErrorPreflight(
  db: D1Like,
  bucketName: string,
): Promise<{ ok: boolean }> {
  const row = await db
    .prepare(`SELECT 1 FROM r2_storage_usage WHERE bucket_name = ?`)
    .bind(bucketName)
    .first<{ 1: number }>();

  return { ok: row != null };
}
