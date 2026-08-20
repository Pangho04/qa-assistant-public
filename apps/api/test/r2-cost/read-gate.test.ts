import { beforeEach, describe, expect, it } from 'vitest';

import { MockD1 } from '../helpers/mocks';
import {
  checkClaimGuard,
  classBNeededForRead,
  refundCount,
} from '../../src/r2-cost/read-gate';

// ---------------------------------------------------------------------------
// checkClaimGuard
// ---------------------------------------------------------------------------

describe('checkClaimGuard', () => {
  let db: MockD1;

  beforeEach(() => {
    db = new MockD1();
  });

  it('gone=false when report exists with no claim', async () => {
    // Plan A Task 5b added deleted_at/cleanup_claimed_at/cleanup_claim_id/pinned_at
    // to ReportRecord and to the INSERT INTO reports mock branch (null-init).
    // The fields are already present on every MockD1.reports entry.
    db.reports.set('rep-1', {
      report_id: 'rep-1',
      install_id: 'inst-1',
      client_upload_id: 'up-1',
      token_hash: 'tok',
      packet_key: 'reports/rep-1/packet.json',
      report_key: 'reports/rep-1/report.json',
      screenshot_key: null,
      schema_version: 1,
      screenshot_content_type: null,
      screenshot_byte_length: null,
      project_name: null,
      environment: null,
      page_url: null,
      status: 'active',
      created_at: 1000,
      expires_at: 9999999999000,
      revoked_at: null,
      payload_hash: 'ph',
      screenshot_hash: null,
      deleted_at: null,
      cleanup_claimed_at: null,
      cleanup_claim_id: null,
      pinned_at: null,
    });

    const result = await checkClaimGuard(db as never, {
      reportId: 'rep-1',
      claimTtlSeconds: 300,
    });

    expect(result.gone).toBe(false);
  });

  it('gone=true when report has a non-stale active claim', async () => {
    const nowSeconds = Math.floor(Date.now() / 1000);

    db.reports.set('rep-2', {
      report_id: 'rep-2',
      install_id: 'inst-1',
      client_upload_id: 'up-2',
      token_hash: 'tok',
      packet_key: 'reports/rep-2/packet.json',
      report_key: 'reports/rep-2/report.json',
      screenshot_key: null,
      schema_version: 1,
      screenshot_content_type: null,
      screenshot_byte_length: null,
      project_name: null,
      environment: null,
      page_url: null,
      status: 'active',
      created_at: 1000,
      expires_at: 9999999999000,
      revoked_at: null,
      payload_hash: 'ph',
      screenshot_hash: null,
      deleted_at: null,
      cleanup_claimed_at: nowSeconds, // claimed right now — non-stale
      cleanup_claim_id: 'claim-uuid',
      pinned_at: null,
    });

    const result = await checkClaimGuard(db as never, {
      reportId: 'rep-2',
      claimTtlSeconds: 300,
    });

    expect(result.gone).toBe(true);
  });

  it('gone=true when report is soft-deleted', async () => {
    const nowSeconds = Math.floor(Date.now() / 1000);

    db.reports.set('rep-3', {
      report_id: 'rep-3',
      install_id: 'inst-1',
      client_upload_id: 'up-3',
      token_hash: 'tok',
      packet_key: 'reports/rep-3/packet.json',
      report_key: 'reports/rep-3/report.json',
      screenshot_key: null,
      schema_version: 1,
      screenshot_content_type: null,
      screenshot_byte_length: null,
      project_name: null,
      environment: null,
      page_url: null,
      status: 'active',
      created_at: 1000,
      expires_at: 9999999999000,
      revoked_at: null,
      payload_hash: 'ph',
      screenshot_hash: null,
      deleted_at: nowSeconds, // soft-deleted
      cleanup_claimed_at: null,
      cleanup_claim_id: null,
      pinned_at: null,
    });

    const result = await checkClaimGuard(db as never, {
      reportId: 'rep-3',
      claimTtlSeconds: 300,
    });

    expect(result.gone).toBe(true);
  });

  it('gone=false when claim exists but is stale (past TTL)', async () => {
    const nowSeconds = Math.floor(Date.now() / 1000);

    db.reports.set('rep-4', {
      report_id: 'rep-4',
      install_id: 'inst-1',
      client_upload_id: 'up-4',
      token_hash: 'tok',
      packet_key: 'reports/rep-4/packet.json',
      report_key: 'reports/rep-4/report.json',
      screenshot_key: null,
      schema_version: 1,
      screenshot_content_type: null,
      screenshot_byte_length: null,
      project_name: null,
      environment: null,
      page_url: null,
      status: 'active',
      created_at: 1000,
      expires_at: 9999999999000,
      revoked_at: null,
      payload_hash: 'ph',
      screenshot_hash: null,
      deleted_at: null,
      cleanup_claimed_at: nowSeconds - 400, // 400s ago, TTL = 300s → stale
      cleanup_claim_id: 'old-claim',
      pinned_at: null,
    });

    const result = await checkClaimGuard(db as never, {
      reportId: 'rep-4',
      claimTtlSeconds: 300,
    });

    expect(result.gone).toBe(false);
  });
});

// ---------------------------------------------------------------------------
// classBNeededForRead
// ---------------------------------------------------------------------------

describe('classBNeededForRead', () => {
  it('report read (no screenshot) needs 2 gets: packet + report', () => {
    expect(classBNeededForRead(false, 'report')).toBe(2);
  });

  it('report read (has screenshot) needs 2 gets: packet + report (screenshot fetched separately)', () => {
    // The screenshot is a separate endpoint; report read always fetches packet + report
    expect(classBNeededForRead(true, 'report')).toBe(2);
  });

  it('screenshot read needs 1 get', () => {
    expect(classBNeededForRead(true, 'screenshot')).toBe(1);
  });
});

// ---------------------------------------------------------------------------
// refundCount
// ---------------------------------------------------------------------------

describe('refundCount', () => {
  it('failure on get #1 of 3 refunds 2 (never-attempted: gets #2 and #3)', () => {
    // completedGets=0, failed is get #1 (attempted but failed), refund #2+#3
    expect(refundCount(3, 0)).toBe(2);
  });

  it('failure on get #2 of 3 refunds 1 (never-attempted: get #3)', () => {
    expect(refundCount(3, 1)).toBe(1);
  });

  it('failure on get #3 of 3 refunds 0 (all gets attempted)', () => {
    expect(refundCount(3, 2)).toBe(0);
  });

  it('returns 0 when result would be negative (clamped)', () => {
    expect(refundCount(1, 5)).toBe(0);
  });
});
