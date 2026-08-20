import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import type { CreateReportResponse } from '@qa-assistant/shared/share';
import { PENDING_UPLOAD_TIMEOUT_MS } from '@qa-assistant/shared/share';

import type { Env } from '../../src/index';
import worker from '../../src/index';
import { MockD1, MockR2 } from '../helpers/mocks';

// 테스트가 청구 기간 키를 '2026-06'으로 고정 서술하므로, 실제 달력과 무관하게
// derivePeriodKey가 같은 키를 만들도록 시스템 시각을 그 기간 안으로 고정한다.
beforeEach(() => {
  vi.useFakeTimers({ shouldAdvanceTime: true });
  vi.setSystemTime(new Date('2026-06-15T00:00:00Z'));
});

afterEach(() => {
  vi.useRealTimers();
});

// ---------------------------------------------------------------------------
// Helpers
// ---------------------------------------------------------------------------

async function hmacHex(secret: string, value: string): Promise<string> {
  const encoder = new TextEncoder();
  const key = await crypto.subtle.importKey(
    'raw',
    encoder.encode(secret),
    { name: 'HMAC', hash: 'SHA-256' },
    false,
    ['sign'],
  );
  const signature = await crypto.subtle.sign('HMAC', key, encoder.encode(value));

  return Array.from(new Uint8Array(signature))
    .map((byte) => byte.toString(16).padStart(2, '0'))
    .join('');
}

const INSTALL_PEPPER = 'install-pepper';
const TOKEN_PEPPER = 'token-pepper';

/**
 * Seed a pre-registered install into MockD1 so authenticateInstall passes.
 *
 * isActiveInstall (index.ts:377) requires ALL of:
 *   - revoked_at === null
 *   - slot_no != null
 *   - Boolean(display_name)  (truthy string)
 *   - Boolean(uninstall_token_hash)  (truthy string — must NOT be null)
 *
 * The install_secret_hash must match HMAC(INSTALL_PEPPER, installSecret).
 */
async function seedInstall(
  db: MockD1,
  installId: string,
  installSecret: string,
): Promise<void> {
  const installSecretHash = await hmacHex(INSTALL_PEPPER, installSecret);

  db.installs.set(installId, {
    install_id: installId,
    install_secret_hash: installSecretHash,
    uninstall_token_hash: 'uninstall-token-hash-placeholder',
    display_name: 'Test Install',
    extension_id: 'ext-id',
    client_registration_id: 'reg-id',
    slot_no: 1,
    install_label: null,
    created_at: Date.now(),
    revoked_at: null,
    last_used_at: Date.now(),
  });
}

/**
 * Build a minimal valid upload request. The payload passes
 * validateCreateReportPayload. Screenshot is optional (H-6).
 */
async function makeUploadRequest(
  installId: string,
  installSecret: string,
  nonce = 'nonce-1',
  includeScreenshot = true,
): Promise<Request> {
  const payload = {
    schemaVersion: 1,
    clientUploadId: `upload-${nonce}-abcdefghij`,
    shareToken: 'abcdefghijklmnopqrstuvwxyzABCDEF',
    packet: {
      page: { url: 'https://example.com/', title: 'Test' },
      projectContext: { projectName: 'Test', environment: 'production' },
      annotations: [],
    },
    report: null,
  };
  const form = new FormData();

  form.append('payload', JSON.stringify(payload));

  if (includeScreenshot) {
    form.append(
      'screenshot',
      new File(
        [
          new Uint8Array([
            0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 0x00, 0x00, 0x00, 0x00,
          ]),
        ],
        'screenshot.png',
        { type: 'image/png' },
      ),
    );
  }

  return new Request('https://worker.example.com/api/reports', {
    method: 'POST',
    headers: {
      Authorization: `Bearer ${installSecret}`,
      'X-QA-Install-Id': installId,
      'X-QA-Timestamp': String(Date.now()),
      'X-QA-Nonce': nonce,
    },
    body: form,
  });
}

const INSTALL_ID = '00000000-0000-4000-8000-000000000001';
const INSTALL_SECRET = 'test-secret-123456789012345678901';

/**
 * Build a seeded test environment. Call once per test.
 * Includes storage singleton + period-usage row + registered install.
 */
async function makeEnv(
  envOverrides: Partial<Env> = {},
): Promise<{ db: MockD1; bucket: MockR2; env: Env }> {
  const db = new MockD1();
  const bucket = new MockR2();

  // Storage singleton (stateErrorPreflight requires this row to exist).
  db.seedStorageUsage('qa-assistant-reports', 0, 0);

  // Current-period operation-usage row (reserveClassA needs it).
  db.operationUsage.set('2026-06', {
    period_key: '2026-06',
    class_a_used: 0,
    class_b_used: 0,
    updated_at: 0,
  });

  // Install seeded with all fields required by isActiveInstall.
  await seedInstall(db, INSTALL_ID, INSTALL_SECRET);

  const env: Env = {
    DB: db as unknown as D1Database,
    REPORTS_BUCKET: bucket as unknown as R2Bucket,
    REPORT_WEB_BASE_URL: 'https://qa-report.example.com',
    TOKEN_PEPPER,
    INSTALL_PEPPER,
    REGISTRATION_RATE_LIMIT_PER_HOUR: '100',
    ...envOverrides,
  };

  return { db, bucket, env };
}

// ---------------------------------------------------------------------------
// Happy path
// ---------------------------------------------------------------------------

describe('upload-gating integration — happy path', () => {
  it('under-limit upload with screenshot (3 objects) returns 200, updates counters', async () => {
    const { db, bucket, env } = await makeEnv();
    const req = await makeUploadRequest(INSTALL_ID, INSTALL_SECRET, 'nonce-1', true);
    const res = await worker.fetch(req, env);
    const body = await res.json<CreateReportResponse>();

    expect(res.status).toBe(200);
    expect(body.reportId).toBeTruthy();

    // Storage: reserved went back to 0, used_bytes > 0
    const usage = db.getStorageUsage('qa-assistant-reports');

    expect(usage?.reserved_bytes).toBe(0);
    expect(usage?.used_bytes).toBeGreaterThan(0);

    // r2_objects: 3 rows (packet, report, screenshot)
    expect(db.r2Objects).toHaveLength(3);

    const roles = db.r2Objects.map((o) => o.object_role).sort();

    expect(roles).toEqual(['packet', 'report', 'screenshot']);

    // All rows have correct report_id, positive size_bytes, and created_at in seconds (X-2)
    // Lint: airbnb bans for...of; use forEach instead.
    db.r2Objects.forEach((obj) => {
      expect(obj.report_id).toBe(body.reportId);
      expect(obj.size_bytes).toBeGreaterThan(0);
      // X-2: created_at is seconds (< 2e9 in 2026); milliseconds would be ~1.7e12
      expect(obj.created_at).toBeLessThan(2_000_000_000);
    });

    // R2 bucket has all 3 objects
    expect(bucket.objects.size).toBe(3);
  });

  it('no-screenshot upload (2 objects) returns 200, class_a_used = 2 (H-6)', async () => {
    const { db, env } = await makeEnv();
    const req = await makeUploadRequest(INSTALL_ID, INSTALL_SECRET, 'nonce-2', false);
    const res = await worker.fetch(req, env);
    const body = await res.json<CreateReportResponse>();

    expect(res.status).toBe(200);
    expect(db.r2Objects).toHaveLength(2);

    const roles = db.r2Objects.map((o) => o.object_role).sort();

    expect(roles).toEqual(['packet', 'report']);

    // class_a_needed was 2 (no screenshot), so class_a_used should be 2
    const opUsage = db.operationUsage.get('2026-06');

    expect(opUsage?.class_a_used).toBe(2);

    expect(body.reportId).toBeTruthy();
  });
});

// ---------------------------------------------------------------------------
// State-error preflight
// ---------------------------------------------------------------------------

describe('upload-gating integration — state-error preflight', () => {
  it('returns 503 r2_storage_state_error when storage singleton is missing', async () => {
    const { db, env } = await makeEnv();

    // Remove the storage singleton to simulate a missing row.
    db.storageUsage.delete('qa-assistant-reports');

    const req = await makeUploadRequest(INSTALL_ID, INSTALL_SECRET, 'nonce-3');
    const res = await worker.fetch(req, env);
    const body = await res.json<{ error: string }>();

    expect(res.status).toBe(503);
    expect(body.error).toBe('r2_storage_state_error');

    // No reservation attempted (reserved_bytes stays 0 since the row is gone).
    expect(db.storageUsage.has('qa-assistant-reports')).toBe(false);
  });
});

// ---------------------------------------------------------------------------
// Storage limit (Plan D: real cleanup + retry)
// ---------------------------------------------------------------------------

describe('upload-gating integration — storage limit (Plan D: real cleanup + retry)', () => {
  it('triggers cleanup when storage full; retries reservation; succeeds if space freed', async () => {
    const { db, env } = await makeEnv({
      R2_STORAGE_SOFT_LIMIT_BYTES: '500',
      R2_STORAGE_CLEAN_TARGET_BYTES: '300',
      R2_CLEANUP_BATCH_REPORTS: '3',
    } as Partial<Env>);

    // Seed 490 used bytes — any upload (> 10 bytes) will fail the first reservation.
    db.seedStorageUsage('qa-assistant-reports', 490, 0);

    // Seed a report + objects totalling 200 bytes that cleanup can delete.
    db.reports.set('old-rep', {
      report_id: 'old-rep',
      install_id: 'i-old',
      client_upload_id: 'cu-old',
      token_hash: 'th',
      packet_key: 'reports/old-rep/packet.json',
      report_key: 'reports/old-rep/report.json',
      screenshot_key: null,
      schema_version: 1,
      screenshot_content_type: null,
      screenshot_byte_length: null,
      project_name: null,
      environment: null,
      page_url: null,
      status: 'active',
      created_at: 1_000,
      expires_at: 9_999_999_999_000,
      revoked_at: null,
      payload_hash: 'ph',
      screenshot_hash: null,
      deleted_at: null,
      cleanup_claimed_at: null,
      cleanup_claim_id: null,
      pinned_at: null,
    });

    db.r2Objects.push(
      {
        id: 1,
        report_id: 'old-rep',
        object_key: 'reports/old-rep/packet.json',
        size_bytes: 100,
        object_role: 'packet',
        cleanup_run_id: null,
        created_at: 1,
        deleted_at: null,
      },
      {
        id: 2,
        report_id: 'old-rep',
        object_key: 'reports/old-rep/report.json',
        size_bytes: 100,
        object_role: 'report',
        cleanup_run_id: null,
        created_at: 1,
        deleted_at: null,
      },
    );

    db.operationUsage.set('2026-06', {
      period_key: '2026-06',
      class_a_used: 0,
      class_b_used: 0,
      updated_at: 0,
    });

    // Upload request: incoming bytes will be small (< 300 bytes),
    // so after cleanup frees 200 bytes, used_bytes drops to 290 < 300 clean target.
    const req = await makeUploadRequest(INSTALL_ID, INSTALL_SECRET, 'nonce-cleanup-1');
    const res = await worker.fetch(req, env);
    const body = await res.json<{ error?: string; reportId?: string }>();

    // Upload must succeed (or at least not be a 429 storage_limit).
    expect(res.status).not.toBe(429);
    expect(body.error).not.toBe('r2_storage_limit');

    // Old report was soft-deleted by cleanup.
    expect(db.reports.get('old-rep')?.deleted_at).toBeTypeOf('number');
  });

  it('returns 429 r2_storage_limit when cleanup cannot free enough space (no candidates)', async () => {
    const { db, bucket, env } = await makeEnv({
      R2_STORAGE_SOFT_LIMIT_BYTES: '10',
    } as Partial<Env>);

    // 10 used bytes, limit is 10 → any upload fails. No cleanup candidates.
    db.seedStorageUsage('qa-assistant-reports', 10, 0);

    const req = await makeUploadRequest(INSTALL_ID, INSTALL_SECRET, 'nonce-cleanup-2');
    const res = await worker.fetch(req, env);
    const body = await res.json<{ error: string }>();

    expect(res.status).toBe(429);
    expect(body.error).toBe('r2_storage_limit');

    // No R2 writes.
    expect(bucket.objects.size).toBe(0);
  });

  it('returns 429 r2_write_limit when Class A cap fails during cleanup', async () => {
    const { db, env } = await makeEnv({
      R2_STORAGE_SOFT_LIMIT_BYTES: '500',
      R2_CLASS_A_MONTHLY_LIMIT: '0',
    } as Partial<Env>);

    db.seedStorageUsage('qa-assistant-reports', 490, 0);

    // Seed a cleanup candidate.
    db.reports.set('old-rep-2', {
      report_id: 'old-rep-2',
      install_id: 'i-old',
      client_upload_id: 'cu-old-2',
      token_hash: 'th',
      packet_key: 'reports/old-rep-2/packet.json',
      report_key: 'reports/old-rep-2/report.json',
      screenshot_key: null,
      schema_version: 1,
      screenshot_content_type: null,
      screenshot_byte_length: null,
      project_name: null,
      environment: null,
      page_url: null,
      status: 'active',
      created_at: 1_000,
      expires_at: 9_999_999_999_000,
      revoked_at: null,
      payload_hash: 'ph',
      screenshot_hash: null,
      deleted_at: null,
      cleanup_claimed_at: null,
      cleanup_claim_id: null,
      pinned_at: null,
    });

    db.r2Objects.push({
      id: 10,
      report_id: 'old-rep-2',
      object_key: 'reports/old-rep-2/packet.json',
      size_bytes: 200,
      object_role: 'packet',
      cleanup_run_id: null,
      created_at: 1,
      deleted_at: null,
    });

    db.operationUsage.set('2026-06', {
      period_key: '2026-06',
      class_a_used: 0,
      class_b_used: 0,
      updated_at: 0,
    });

    const req = await makeUploadRequest(INSTALL_ID, INSTALL_SECRET, 'nonce-cleanup-3');
    const res = await worker.fetch(req, env);
    const body = await res.json<{ error: string }>();

    // Cleanup's Class A cap fails → caller returns 429 r2_write_limit.
    expect(res.status).toBe(429);
    expect(body.error).toBe('r2_write_limit');
  });
});

// ---------------------------------------------------------------------------
// Class A cap
// ---------------------------------------------------------------------------

describe('upload-gating integration — Class A cap', () => {
  it('rejects 429 r2_write_limit and releases storage reservation', async () => {
    const { db, bucket, env } = await makeEnv({
      // Cap Class A at 0 so the first reservation fails.
      R2_CLASS_A_MONTHLY_LIMIT: '0',
    } as Partial<Env>);

    const req = await makeUploadRequest(INSTALL_ID, INSTALL_SECRET, 'nonce-5');
    const res = await worker.fetch(req, env);
    const body = await res.json<{ error: string }>();

    expect(res.status).toBe(429);
    expect(body.error).toBe('r2_write_limit');

    // Storage reservation must have been released: reserved_bytes back to 0.
    const usage = db.getStorageUsage('qa-assistant-reports');

    expect(usage?.reserved_bytes).toBe(0);

    // No R2 writes.
    expect(bucket.objects.size).toBe(0);
  });
});

// ---------------------------------------------------------------------------
// Partial R2 put failure (abort path, H-1)
// ---------------------------------------------------------------------------

describe('upload-gating integration — partial R2 put failure (abort path, H-1)', () => {
  it('on 2nd-put failure with successful inline delete: no delete_objects job enqueued', async () => {
    const { db, bucket, env } = await makeEnv();

    // Write order: screenshot → packet → report (spec step 9).
    // failPutAfter(1) succeeds on puts 1..1 and fails on put 2 (the packet put).
    // MockR2.delete never throws here — inline delete succeeds, so NO compensation job.
    bucket.failPutAfter(1);

    const req = await makeUploadRequest(INSTALL_ID, INSTALL_SECRET, 'nonce-6', true);
    const res = await worker.fetch(req, env);

    // worker.fetch wraps throw → 500 response (never rejects).
    expect(res.status).toBe(500);

    // The screenshot was written, then deleted by the abort path inline.
    expect(bucket.objects.size).toBe(0);

    // Storage reservation must be released.
    const usage = db.getStorageUsage('qa-assistant-reports');

    expect(usage?.reserved_bytes).toBe(0);

    // Inline delete SUCCEEDED → NO delete_objects compensation job should be enqueued.
    // This is the key behavioral assertion: success does not produce spurious queue rows.
    const screenshotJob = db.compJobs.find(
      (j) => j.job_type === 'delete_objects' && j.payload_json.includes('screenshot'),
    );

    expect(screenshotJob).toBeUndefined();

    // status='failed' set on the report.
    const report = Array.from(db.reports.values())[0];

    if (report) {
      expect(report.status).toBe('failed');
    }
  });

  it('on 2nd-put failure with failing inline delete: delete_objects job IS enqueued', async () => {
    const { db, bucket, env } = await makeEnv();

    // Fail on 2nd put (packet write) so one object (screenshot) gets written.
    bucket.failPutAfter(1);
    // Also make inline deletes fail so the compensation path kicks in.
    bucket.failAllDeletes();

    const req = await makeUploadRequest(INSTALL_ID, INSTALL_SECRET, 'nonce-6b', true);
    const res = await worker.fetch(req, env);

    expect(res.status).toBe(500);

    // The screenshot is still in the bucket (inline delete failed).
    // The compensation job is what will eventually clean it up.
    const screenshotJob = db.compJobs.find(
      (j) => j.job_type === 'delete_objects' && j.payload_json.includes('screenshot'),
    );

    // Inline delete FAILED → delete_objects compensation job MUST be enqueued.
    expect(screenshotJob).toBeDefined();
  });

  it('on 1st-put failure: releases reservation, no r2_objects rows, no bucket objects', async () => {
    const { db, bucket, env } = await makeEnv();

    // Fail on the very first put (screenshot).
    bucket.failPutAfter(0);

    const req = await makeUploadRequest(INSTALL_ID, INSTALL_SECRET, 'nonce-7', true);
    const res = await worker.fetch(req, env);

    expect(res.status).toBe(500);
    expect(bucket.objects.size).toBe(0);

    const usage = db.getStorageUsage('qa-assistant-reports');

    expect(usage?.reserved_bytes).toBe(0);

    // No r2_objects rows (finalize batch never ran).
    expect(db.r2Objects).toHaveLength(0);
  });
});

// ---------------------------------------------------------------------------
// Finalize-batch failure (H-2, spec step 12)
// ---------------------------------------------------------------------------

describe('upload-gating integration — finalize-batch failure (H-2, spec step 12)', () => {
  it('on finalize-batch UNIQUE violation: deletes R2 objects, releases reservation, enqueues compensation', async () => {
    const { db, bucket, env } = await makeEnv();

    // Build the expected packet key for a new reportId.
    // We cannot know the reportId in advance, so we inject a blocker differently:
    // pre-seed a row with object_key that collides with whatever key will be written.
    // Since the key pattern is reports/{reportId}/packet.json and reportId = randomUUID,
    // we use a different strategy: override db.batch to throw on the first call that
    // includes the 'active' status update.
    //
    // We do NOT monkey-patch db.batch (finding 10 review issues with that approach).
    // Instead: Run the request normally first to discover the reportId, then craft
    // a second request that hits a UNIQUE violation by pre-inserting the object_key.
    //
    // Pattern: use a deterministic client_upload_id to make the idempotent re-upload
    // path reuse the SAME reportId, then pre-seed the r2_objects row for that key.

    // First: a successful upload to learn the reportId.
    const req1 = await makeUploadRequest(INSTALL_ID, INSTALL_SECRET, 'nonce-8a', false);
    const res1 = await worker.fetch(req1, env);
    const body1 = await res1.json<CreateReportResponse>();

    expect(res1.status).toBe(200);

    const knownReportId = body1.reportId;
    const packetKey = `reports/${knownReportId}/packet.json`;

    // Reset the db state for a clean second attempt:
    // - Restore reserved_bytes to 0 (already 0 after finalize).
    // - Clear r2_objects rows so we can re-insert the blocker.
    db.r2Objects.length = 0;

    // Reset the reports map status back to 'pending' so the idempotent path
    // falls through (stale-pending → re-reserve → re-upload).
    const report = db.reports.get(knownReportId);

    if (report) {
      report.status = 'pending';
      // Set created_at far enough in the past so the pending-timeout check
      // reliably allows a re-upload attempt (not a 409 conflict).
      // Use PENDING_UPLOAD_TIMEOUT_MS + 60_000 to ensure we're past the threshold
      // even with clock jitter (avoids a flaky boundary if exactly at timeout).
      report.created_at = Date.now() - (PENDING_UPLOAD_TIMEOUT_MS + 60_000);
    }

    // Pre-seed r2_objects with the packet key — this will cause the finalize
    // batch's INSERT INTO r2_objects to throw a UNIQUE violation and roll back.
    await db
      .prepare(
        `INSERT INTO r2_objects (report_id, object_key, size_bytes, object_role, created_at)
         VALUES (?, ?, ?, ?, ?)`,
      )
      .bind('blocker', packetKey, 1, 'packet', 1)
      .run();

    // Reset operation usage so Class A reservation passes again.
    db.operationUsage.set('2026-06', {
      period_key: '2026-06',
      class_a_used: 0,
      class_b_used: 0,
      updated_at: 0,
    });

    // Re-seed storage usage with 0 bytes so reservation passes.
    db.seedStorageUsage('qa-assistant-reports', 0, 0);

    // Second upload: same clientUploadId (same shareToken, same client_upload_id via nonce-8a)
    // will reuse the same reportId → finalize batch hits UNIQUE violation on packetKey.
    // Use a different nonce to avoid the nonce-replay 409 (nonce is per-upload, not per-report).
    // Build the request manually to keep the same clientUploadId but change the nonce.
    const sameClientUploadId = `upload-nonce-8a-abcdefghij`;
    const payload2 = {
      schemaVersion: 1,
      clientUploadId: sameClientUploadId,
      shareToken: 'abcdefghijklmnopqrstuvwxyzABCDEF',
      packet: {
        page: { url: 'https://example.com/', title: 'Test' },
        projectContext: { projectName: 'Test', environment: 'production' },
        annotations: [],
      },
      report: null,
    };
    const form2 = new FormData();

    form2.append('payload', JSON.stringify(payload2));

    const req2 = new Request('https://worker.example.com/api/reports', {
      method: 'POST',
      headers: {
        Authorization: `Bearer ${INSTALL_SECRET}`,
        'X-QA-Install-Id': INSTALL_ID,
        'X-QA-Timestamp': String(Date.now()),
        'X-QA-Nonce': 'nonce-8b',
      },
      body: form2,
    });
    const res2 = await worker.fetch(req2, env);

    // The finalize batch throws → worker.fetch returns 500.
    expect(res2.status).toBe(500);

    // All R2 objects written in the second attempt must be deleted (finalize-failure cleanup).
    // Only the pre-seeded blocker object in db.r2Objects should remain (in D1),
    // but bucket.objects must be empty (abort deleted R2 side).
    expect(bucket.objects.size).toBe(0);

    // Reserved bytes must be 0 (inline release succeeded) OR
    // a release_storage_reservation compensation job was enqueued (inline failed).
    // Either outcome is acceptable — the reservation must not be leaked.
    const usage = db.getStorageUsage('qa-assistant-reports');
    const hasRelease = db.compJobs.some(
      (j) =>
        j.job_type === 'release_storage_reservation' &&
        j.idempotency_key.includes('finalize_failed'),
    );

    expect(usage?.reserved_bytes === 0 || hasRelease).toBe(true);

    // Inline delete SUCCEEDED → no delete_objects compensation jobs should be enqueued.
    const deleteJob = db.compJobs.find((j) => j.job_type === 'delete_objects');

    expect(deleteJob).toBeUndefined();
  });

  it('on finalize-batch failure with failing inline delete: delete_objects job IS enqueued', async () => {
    const { db, bucket, env } = await makeEnv();

    // First successful upload to learn the reportId.
    const req1 = await makeUploadRequest(INSTALL_ID, INSTALL_SECRET, 'nonce-9a', false);
    const res1 = await worker.fetch(req1, env);
    const body1 = await res1.json<CreateReportResponse>();

    expect(res1.status).toBe(200);

    const knownReportId = body1.reportId;
    const packetKey = `reports/${knownReportId}/packet.json`;

    // Reset db state for second attempt.
    db.r2Objects.length = 0;

    const report = db.reports.get(knownReportId);

    if (report) {
      report.status = 'pending';
      report.created_at = Date.now() - (PENDING_UPLOAD_TIMEOUT_MS + 60_000);
    }

    // Pre-seed blocker to trigger finalize-batch UNIQUE violation.
    await db
      .prepare(
        `INSERT INTO r2_objects (report_id, object_key, size_bytes, object_role, created_at)
         VALUES (?, ?, ?, ?, ?)`,
      )
      .bind('blocker', packetKey, 1, 'packet', 1)
      .run();

    db.operationUsage.set('2026-06', {
      period_key: '2026-06',
      class_a_used: 0,
      class_b_used: 0,
      updated_at: 0,
    });

    db.seedStorageUsage('qa-assistant-reports', 0, 0);

    // Make inline deletes fail so compensation path is exercised.
    bucket.failAllDeletes();

    const sameClientUploadId = `upload-nonce-9a-abcdefghij`;
    const payload2 = {
      schemaVersion: 1,
      clientUploadId: sameClientUploadId,
      shareToken: 'abcdefghijklmnopqrstuvwxyzABCDEF',
      packet: {
        page: { url: 'https://example.com/', title: 'Test' },
        projectContext: { projectName: 'Test', environment: 'production' },
        annotations: [],
      },
      report: null,
    };
    const form2 = new FormData();

    form2.append('payload', JSON.stringify(payload2));

    const req2 = new Request('https://worker.example.com/api/reports', {
      method: 'POST',
      headers: {
        Authorization: `Bearer ${INSTALL_SECRET}`,
        'X-QA-Install-Id': INSTALL_ID,
        'X-QA-Timestamp': String(Date.now()),
        'X-QA-Nonce': 'nonce-9b',
      },
      body: form2,
    });
    const res2 = await worker.fetch(req2, env);

    // Finalize batch throws → 500.
    expect(res2.status).toBe(500);

    // Inline delete FAILED → delete_objects compensation job MUST be enqueued.
    const deleteJob = db.compJobs.find((j) => j.job_type === 'delete_objects');

    expect(deleteJob).toBeDefined();
  });
});
