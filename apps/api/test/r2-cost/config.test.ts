import { describe, expect, it } from 'vitest';

import { loadR2Config } from '../../src/r2-cost/config';

describe('loadR2Config', () => {
  it('returns defaults when vars are absent', () => {
    const cfg = loadR2Config({});

    expect(cfg.bucketName).toBe('qa-assistant-reports');
    expect(cfg.storageSoftLimitBytes).toBe(8_589_934_592);
    expect(cfg.storageCleanTargetBytes).toBe(8_053_063_680);
    expect(cfg.classAMonthlyLimit).toBe(900_000);
    expect(cfg.classBMonthlyLimit).toBe(9_000_000);
    expect(cfg.cleanupBatchReports).toBe(3);
    expect(cfg.reservationRetryMax).toBe(1);
    expect(cfg.claimTtlSeconds).toBe(300);
    expect(cfg.compensationRunningTtlSec).toBe(300);
    expect(cfg.compensationMaxAttempts).toBe(10);
    expect(cfg.tombstoneRetentionDays).toBe(30);
    expect(cfg.billingPeriodStartDay).toBe(1);
  });

  it('parses overrides from string env vars', () => {
    const cfg = loadR2Config({
      R2_BUCKET_NAME: 'other-bucket',
      R2_STORAGE_SOFT_LIMIT_BYTES: '1000',
      BILLING_PERIOD_START_DAY: '15',
    });

    expect(cfg.bucketName).toBe('other-bucket');
    expect(cfg.storageSoftLimitBytes).toBe(1000);
    expect(cfg.billingPeriodStartDay).toBe(15);
  });

  it('falls back to default on non-numeric override', () => {
    const cfg = loadR2Config({ R2_STORAGE_SOFT_LIMIT_BYTES: 'oops' });

    expect(cfg.storageSoftLimitBytes).toBe(8_589_934_592);
  });
});
