import type { D1Like } from './d1-types';

async function changed(db: D1Like, sql: string, binds: unknown[]): Promise<boolean> {
  const res = await db
    .prepare(sql)
    .bind(...binds)
    .run();

  return res.meta.changes === 1;
}

export async function reserveStorage(
  db: D1Like,
  args: {
    bucketName: string;
    incomingBytes: number;
    softLimitBytes: number;
    nowSeconds: number;
  },
): Promise<boolean> {
  return changed(
    db,
    `UPDATE r2_storage_usage
     SET reserved_bytes = reserved_bytes + ?, updated_at = ?
     WHERE bucket_name = ? AND used_bytes + reserved_bytes + ? <= ?`,
    [
      args.incomingBytes,
      args.nowSeconds,
      args.bucketName,
      args.incomingBytes,
      args.softLimitBytes,
    ],
  );
}

export async function reserveClassA(
  db: D1Like,
  args: { periodKey: string; count: number; limit: number; nowSeconds: number },
): Promise<boolean> {
  return changed(
    db,
    `UPDATE r2_operation_usage
     SET class_a_used = class_a_used + ?, updated_at = ?
     WHERE period_key = ? AND class_a_used + ? <= ?`,
    [args.count, args.nowSeconds, args.periodKey, args.count, args.limit],
  );
}

export async function reserveClassB(
  db: D1Like,
  args: { periodKey: string; count: number; limit: number; nowSeconds: number },
): Promise<boolean> {
  return changed(
    db,
    `UPDATE r2_operation_usage
     SET class_b_used = class_b_used + ?, updated_at = ?
     WHERE period_key = ? AND class_b_used + ? <= ?`,
    [args.count, args.nowSeconds, args.periodKey, args.count, args.limit],
  );
}
