export interface R2CostConfigEnv {
  R2_BUCKET_NAME?: string;
  R2_STORAGE_SOFT_LIMIT_BYTES?: string;
  R2_STORAGE_CLEAN_TARGET_BYTES?: string;
  R2_CLASS_A_MONTHLY_LIMIT?: string;
  R2_CLASS_B_MONTHLY_LIMIT?: string;
  R2_CLEANUP_BATCH_REPORTS?: string;
  R2_RESERVATION_RETRY_MAX?: string;
  R2_CLAIM_TTL_SECONDS?: string;
  R2_COMPENSATION_RUNNING_TTL_SEC?: string;
  R2_COMPENSATION_MAX_ATTEMPTS?: string;
  R2_TOMBSTONE_RETENTION_DAYS?: string;
  BILLING_PERIOD_START_DAY?: string;
}

export interface R2CostConfig {
  bucketName: string;
  storageSoftLimitBytes: number;
  storageCleanTargetBytes: number;
  classAMonthlyLimit: number;
  classBMonthlyLimit: number;
  cleanupBatchReports: number;
  reservationRetryMax: number;
  claimTtlSeconds: number;
  compensationRunningTtlSec: number;
  compensationMaxAttempts: number;
  tombstoneRetentionDays: number;
  billingPeriodStartDay: number;
}

function intVar(value: string | undefined, fallback: number): number {
  if (value == null) return fallback;

  const parsed = Number(value);

  return Number.isFinite(parsed) ? parsed : fallback;
}

export function loadR2Config(env: R2CostConfigEnv): R2CostConfig {
  return {
    // IMPORTANT: this value MUST match the `bucket_name` in migrations/0003_r2_cost_controls.sql
    // (r2_storage_usage seed row) AND wrangler.toml [[r2_buckets]].bucket_name.
    // A mismatch causes stateErrorPreflight to 503 every request because the
    // storage-usage row for this bucket name will not be found.
    bucketName: env.R2_BUCKET_NAME ?? 'qa-assistant-reports',
    storageSoftLimitBytes: intVar(env.R2_STORAGE_SOFT_LIMIT_BYTES, 8_589_934_592),
    storageCleanTargetBytes: intVar(env.R2_STORAGE_CLEAN_TARGET_BYTES, 8_053_063_680),
    classAMonthlyLimit: intVar(env.R2_CLASS_A_MONTHLY_LIMIT, 900_000),
    classBMonthlyLimit: intVar(env.R2_CLASS_B_MONTHLY_LIMIT, 9_000_000),
    cleanupBatchReports: intVar(env.R2_CLEANUP_BATCH_REPORTS, 3),
    reservationRetryMax: intVar(env.R2_RESERVATION_RETRY_MAX, 1),
    claimTtlSeconds: intVar(env.R2_CLAIM_TTL_SECONDS, 300),
    compensationRunningTtlSec: intVar(env.R2_COMPENSATION_RUNNING_TTL_SEC, 300),
    compensationMaxAttempts: intVar(env.R2_COMPENSATION_MAX_ATTEMPTS, 10),
    tombstoneRetentionDays: intVar(env.R2_TOMBSTONE_RETENTION_DAYS, 30),
    billingPeriodStartDay: intVar(env.BILLING_PERIOD_START_DAY, 1),
  };
}
