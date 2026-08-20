import { beforeEach, describe, expect, it } from 'vitest';

import type {
  CreateInstallRequest,
  CreateInstallResponse,
  CreateReportResponse,
  RevokeInstallResponse,
} from '@qa-assistant/shared/share';
import { CAPACITY_FULL_MESSAGE } from '@qa-assistant/shared/share';

import worker from '../src/index';
import type { Env } from '../src/index';
import { derivePeriodKey } from '../src/r2-cost/period';

import { MockD1, MockR2 } from './helpers/mocks';

type CreatedInstall = CreateInstallResponse & {
  installSecret: string;
  uninstallToken: string;
  clientRegistrationId: string;
};

const INSTALL_PEPPER = 'install-pepper';
const TOKEN_PEPPER = 'token-pepper';
const SHARE_TOKEN = 'abcdefghijklmnopqrstuvwxyzABCDEF';
const CLIENT_UPLOAD_ID = 'abcdefghijklmnop';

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

function pngFile(): File {
  return new File(
    [
      new Uint8Array([
        0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 0x00, 0x00, 0x00, 0x00,
      ]),
    ],
    'screenshot.png',
    { type: 'image/png' },
  );
}

function token(prefix: string, index: number, length = 32): string {
  return `${prefix}${String(index).padStart(2, '0')}abcdefghijklmnopqrstuvwxyz0123456789`
    .replace(/[^A-Za-z0-9_-]/g, '')
    .slice(0, length);
}

function installId(index: number): string {
  return `00000000-0000-4000-8000-${String(index).padStart(12, '0')}`;
}

async function testEnv(): Promise<{ db: MockD1; bucket: MockR2; env: Env }> {
  const db = new MockD1();
  const bucket = new MockR2();

  // R2 cost-controls require the storage-usage singleton row and a period row.
  db.seedStorageUsage('qa-assistant-reports', 0, 0);
  db.operationUsage.set(new Date().toISOString().slice(0, 7), {
    period_key: new Date().toISOString().slice(0, 7),
    class_a_used: 0,
    class_b_used: 0,
    updated_at: 0,
  });

  return {
    db,
    bucket,
    env: {
      DB: db as unknown as D1Database,
      REPORTS_BUCKET: bucket as unknown as R2Bucket,
      REPORT_WEB_BASE_URL: 'https://qa-report.example.com',
      TOKEN_PEPPER,
      INSTALL_PEPPER,
      REGISTRATION_RATE_LIMIT_PER_HOUR: '100',
    } as Env,
  };
}

function installRequestBody(index: number): CreateInstallRequest {
  return {
    displayName: `Reviewer ${index}`,
    extensionId: 'extension-id',
    installId: installId(index),
    installSecret: token('secret', index),
    uninstallToken: token('uninstall', index),
    clientRegistrationId: token('client', index, 16),
    installLabel: 'vitest',
  };
}

async function requestInstall(env: Env, index: number): Promise<Response> {
  return worker.fetch(
    new Request('https://worker.example.com/api/installs', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(installRequestBody(index)),
    }),
    env,
  );
}

async function createInstall(env: Env, index = 1): Promise<CreatedInstall> {
  const body = installRequestBody(index);
  const response = await requestInstall(env, index);
  const result = await response.json<CreateInstallResponse>();

  expect(response.status).toBe(200);

  return {
    ...result,
    installSecret: body.installSecret,
    uninstallToken: body.uninstallToken,
    clientRegistrationId: body.clientRegistrationId,
  };
}

async function uploadReport(
  env: Env,
  install: CreatedInstall,
  nonce = 'nonce-1',
): Promise<Response> {
  const payload = {
    schemaVersion: 1,
    clientUploadId: CLIENT_UPLOAD_ID,
    shareToken: SHARE_TOKEN,
    packet: {
      page: {
        url: 'https://example.com/',
        title: 'Toggle',
      },
      projectContext: {
        projectName: 'B2C',
        environment: 'production',
      },
      annotations: [
        {
          index: 1,
          memo: '버튼 색상 확인',
          element: {
            selector: 'button.cta',
            tag: 'button',
            rect: {
              x: 1,
              y: 2,
              width: 3,
              height: 4,
            },
          },
        },
      ],
    },
    report: null,
  };
  const form = new FormData();

  form.append('payload', JSON.stringify(payload));
  form.append('screenshot', pngFile());

  return worker.fetch(
    new Request('https://worker.example.com/api/reports', {
      method: 'POST',
      headers: {
        Authorization: `Bearer ${install.installSecret}`,
        'X-QA-Install-Id': install.installId,
        'X-QA-Timestamp': String(Date.now()),
        'X-QA-Nonce': nonce,
      },
      body: form,
    }),
    env,
  );
}

async function revokeInstall(
  env: Env,
  install: CreatedInstall,
  uninstallToken = install.uninstallToken,
): Promise<Response> {
  return worker.fetch(
    new Request('https://worker.example.com/api/installs/revoke', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        installId: install.installId,
        uninstallToken,
      }),
    }),
    env,
  );
}

describe('hosted report sharing API', () => {
  let db: MockD1;
  let bucket: MockR2;
  let env: Env;

  beforeEach(async () => {
    const setup = await testEnv();

    db = setup.db;
    bucket = setup.bucket;
    env = setup.env;
  });

  it('registers a named install into the first active slot', async () => {
    const install = await createInstall(env);
    const stored = db.installs.get(install.installId);

    expect(install.slotNo).toBe(1);
    expect(install.reportWebBaseUrl).toBe('https://qa-report.example.com');
    expect(stored?.display_name).toBe('Reviewer 1');
    expect(stored?.slot_no).toBe(1);
    expect(stored?.uninstall_token_hash).toBeTruthy();
    expect(stored?.last_used_at).toBeTruthy();
  });

  it('returns the same active install for idempotent registration retry', async () => {
    const first = await createInstall(env);
    const secondResponse = await requestInstall(env, 1);
    const second = await secondResponse.json<CreateInstallResponse>();

    expect(secondResponse.status).toBe(200);
    expect(second.installId).toBe(first.installId);
    expect(second.slotNo).toBe(1);
    expect(db.installs.size).toBe(1);
  });

  it('does not spend registration rate limit on idempotent retries', async () => {
    env.REGISTRATION_RATE_LIMIT_PER_HOUR = '1';

    const first = await createInstall(env);
    const secondResponse = await requestInstall(env, 1);
    const thirdResponse = await requestInstall(env, 2);
    const second = await secondResponse.json<CreateInstallResponse>();
    const third = await thirdResponse.json<{ error: string }>();

    expect(secondResponse.status).toBe(200);
    expect(second.installId).toBe(first.installId);
    expect(thirdResponse.status).toBe(429);
    expect(third.error).toBe('rate_limited');
  });

  it('rejects registration when all 15 slots are active', async () => {
    for (let index = 1; index <= 15; index += 1) {
      // Registrations intentionally run sequentially to exercise slot reuse order.
      // eslint-disable-next-line no-await-in-loop
      await createInstall(env, index);
    }

    const overflowResponse = await requestInstall(env, 16);
    const overflow = await overflowResponse.json<{
      error: string;
      message: string;
    }>();

    expect(overflowResponse.status).toBe(409);
    expect(overflow.error).toBe('capacity_full');
    expect(overflow.message).toBe(CAPACITY_FULL_MESSAGE);
    expect(db.installs.size).toBe(15);
  });

  it('uploads report payload and serves authenticated report plus screenshot', async () => {
    const install = await createInstall(env);
    const uploadResponse = await uploadReport(env, install);
    const uploadBody = await uploadResponse.json<CreateReportResponse>();
    const reportUrl = new URL(uploadBody.webUrl);
    const reportResponse = await worker.fetch(
      new Request(`https://worker.example.com/api/reports/${uploadBody.reportId}`, {
        headers: {
          Authorization: `Bearer ${SHARE_TOKEN}`,
        },
      }),
      env,
    );
    const screenshotResponse = await worker.fetch(
      new Request(
        `https://worker.example.com/api/reports/${uploadBody.reportId}/screenshot`,
        {
          headers: {
            Authorization: `Bearer ${SHARE_TOKEN}`,
          },
        },
      ),
      env,
    );
    const wrongTokenResponse = await worker.fetch(
      new Request(`https://worker.example.com/api/reports/${uploadBody.reportId}`, {
        headers: {
          Authorization: 'Bearer wrong-token',
        },
      }),
      env,
    );

    expect(uploadResponse.status).toBe(200);
    expect(reportUrl.pathname).toBe(`/reports/${uploadBody.reportId}`);
    expect(reportUrl.hash).toContain('token=');
    expect(reportResponse.status).toBe(200);
    expect(await reportResponse.json()).toMatchObject({
      metadata: {
        projectName: 'B2C',
        environment: 'production',
        hasScreenshot: true,
      },
      packet: {
        page: {
          url: 'https://example.com/',
        },
      },
      report: null,
    });
    expect(screenshotResponse.status).toBe(200);
    expect(screenshotResponse.headers.get('Content-Type')).toBe('image/png');
    expect((await screenshotResponse.arrayBuffer()).byteLength).toBeGreaterThan(0);
    expect(wrongTokenResponse.status).toBe(404);
  });

  it('returns expired for reports past ttl', async () => {
    const install = await createInstall(env);
    const uploadResponse = await uploadReport(env, install);
    const uploadBody = await uploadResponse.json<CreateReportResponse>();
    const report = db.reports.get(uploadBody.reportId);

    if (!report) throw new Error('report was not stored');

    report.expires_at = Date.now() - 1;

    const expiredResponse = await worker.fetch(
      new Request(`https://worker.example.com/api/reports/${uploadBody.reportId}`, {
        headers: {
          Authorization: `Bearer ${SHARE_TOKEN}`,
        },
      }),
      env,
    );

    expect(expiredResponse.status).toBe(410);
  });

  it('read under Class B limit succeeds and increments class_b_used', async () => {
    const install = await createInstall(env);
    const uploadResponse = await uploadReport(env, install);
    const uploadBody = await uploadResponse.json<CreateReportResponse>();
    const periodKey = derivePeriodKey(Date.now(), 1);
    const classBBefore = db.operationUsage.get(periodKey)?.class_b_used ?? 0;

    const reportResponse = await worker.fetch(
      new Request(`https://worker.example.com/api/reports/${uploadBody.reportId}`, {
        headers: { Authorization: `Bearer ${SHARE_TOKEN}` },
      }),
      env,
    );

    expect(reportResponse.status).toBe(200);

    const classBAfter = db.operationUsage.get(periodKey)?.class_b_used ?? 0;

    // handleReadReport fetches packet + report = 2 Class B gets
    expect(classBAfter - classBBefore).toBe(2);
  });

  it('Class B cap rejects before any R2 get (429 r2_read_limit)', async () => {
    const install = await createInstall(env);
    const uploadResponse = await uploadReport(env, install);
    const uploadBody = await uploadResponse.json<CreateReportResponse>();

    // Exhaust the Class B cap
    const periodKey = derivePeriodKey(Date.now(), 1);

    db.operationUsage.set(periodKey, {
      period_key: periodKey,
      class_a_used: 0,
      class_b_used: 9_000_000, // at the limit
      updated_at: 0,
    });

    const response = await worker.fetch(
      new Request(`https://worker.example.com/api/reports/${uploadBody.reportId}`, {
        headers: { Authorization: `Bearer ${SHARE_TOKEN}` },
      }),
      env,
    );
    const body = await response.json<{ error: string }>();

    expect(response.status).toBe(429);
    expect(body.error).toBe('r2_read_limit');
  });

  it('read of a cleanup-claimed report returns 404 r2_report_gone', async () => {
    const install = await createInstall(env);
    const uploadResponse = await uploadReport(env, install);
    const uploadBody = await uploadResponse.json<CreateReportResponse>();

    // Simulate a non-stale active cleanup claim
    const report = db.reports.get(uploadBody.reportId);

    if (!report) throw new Error('report not found in mock');

    const nowSeconds = Math.floor(Date.now() / 1000);

    report.cleanup_claimed_at = nowSeconds; // active claim — within TTL
    report.cleanup_claim_id = 'active-claim-uuid';

    const response = await worker.fetch(
      new Request(`https://worker.example.com/api/reports/${uploadBody.reportId}`, {
        headers: { Authorization: `Bearer ${SHARE_TOKEN}` },
      }),
      env,
    );
    const body = await response.json<{ error: string }>();

    expect(response.status).toBe(404);
    expect(body.error).toBe('r2_report_gone');
  });

  it('read of a soft-deleted report returns 404 r2_report_gone', async () => {
    const install = await createInstall(env);
    const uploadResponse = await uploadReport(env, install);
    const uploadBody = await uploadResponse.json<CreateReportResponse>();

    const report = db.reports.get(uploadBody.reportId);

    if (!report) throw new Error('report not found in mock');

    report.deleted_at = Math.floor(Date.now() / 1000) - 10; // soft-deleted 10s ago

    const response = await worker.fetch(
      new Request(`https://worker.example.com/api/reports/${uploadBody.reportId}`, {
        headers: { Authorization: `Bearer ${SHARE_TOKEN}` },
      }),
      env,
    );
    const body = await response.json<{ error: string }>();

    expect(response.status).toBe(404);
    expect(body.error).toBe('r2_report_gone');
  });

  it('H-4: expired-AND-soft-deleted report returns 410 expired (not r2_report_gone)', async () => {
    const install = await createInstall(env);
    const uploadResponse = await uploadReport(env, install);
    const uploadBody = await uploadResponse.json<CreateReportResponse>();

    const report = db.reports.get(uploadBody.reportId);

    if (!report) throw new Error('report not found in mock');

    // Set both: expired AND soft-deleted
    report.expires_at = Date.now() - 1; // expired (ms — existing field)
    report.deleted_at = Math.floor(Date.now() / 1000) - 10; // soft-deleted (seconds — Plan A column)

    const response = await worker.fetch(
      new Request(`https://worker.example.com/api/reports/${uploadBody.reportId}`, {
        headers: { Authorization: `Bearer ${SHARE_TOKEN}` },
      }),
      env,
    );

    // reportRowForRead checks expires_at FIRST (H-4: expired-wins)
    expect(response.status).toBe(410);
  });

  it('mid-read abort refunds only un-attempted gets (failure on get #2 of 2 refunds 0)', async () => {
    const install = await createInstall(env);
    const uploadResponse = await uploadReport(env, install);
    const uploadBody = await uploadResponse.json<CreateReportResponse>();

    const report = db.reports.get(uploadBody.reportId);

    if (!report) throw new Error('report not found in mock');

    // Make the report_key object absent so the second get throws (readJsonObject
    // throws new Error('R2 object not found.') on null bucket.get result).
    (bucket as unknown as { objects: Map<string, unknown> }).objects.delete(
      report.report_key,
    );

    const periodKey = derivePeriodKey(Date.now(), 1);
    const classBBefore = db.operationUsage.get(periodKey)?.class_b_used ?? 0;

    const response = await worker.fetch(
      new Request(`https://worker.example.com/api/reports/${uploadBody.reportId}`, {
        headers: { Authorization: `Bearer ${SHARE_TOKEN}` },
      }),
      env,
    );

    // routeRequest's outer catch returns 500 server_error on unhandled throws
    expect(response.status).toBe(500);

    // 2 gets reserved upfront; completedGets=1 when report_key get throws;
    // refundCount(2, 1) = 0 → no release → class_b_used stays at +2
    const classBAfter = db.operationUsage.get(periodKey)?.class_b_used ?? 0;

    expect(classBAfter - classBBefore).toBe(2);
  });

  it('rejects nonce replay before accepting duplicate uploads', async () => {
    const install = await createInstall(env);
    const first = await uploadReport(env, install, 'same-nonce');
    const replay = await uploadReport(env, install, 'same-nonce');

    expect(first.status).toBe(200);
    expect(replay.status).toBe(409);
  });

  it('revokes an install and reuses its slot for the next registration', async () => {
    const install = await createInstall(env, 1);
    const revokeResponse = await revokeInstall(env, install);
    const revokeBody = await revokeResponse.json<RevokeInstallResponse>();
    const next = await createInstall(env, 2);
    const revoked = db.installs.get(install.installId);

    expect(revokeResponse.status).toBe(200);
    expect(revokeBody.ok).toBe(true);
    expect(revoked?.revoked_at).toBeTruthy();
    expect(revoked?.slot_no).toBeNull();
    expect(next.slotNo).toBe(1);
  });

  it('rejects revoke requests with a wrong uninstall token', async () => {
    const install = await createInstall(env);
    const response = await revokeInstall(env, install, token('wrong', 1));

    expect(response.status).toBe(401);
    expect(db.installs.get(install.installId)?.revoked_at).toBeNull();
  });

  it('requires re-registration for legacy installs missing name and uninstall token', async () => {
    const installSecret = token('legacy', 1);
    const legacyId = installId(99);

    db.installs.set(legacyId, {
      install_id: legacyId,
      install_secret_hash: await hmacHex(INSTALL_PEPPER, installSecret),
      uninstall_token_hash: null,
      display_name: null,
      extension_id: 'extension-id',
      client_registration_id: null,
      slot_no: null,
      install_label: null,
      created_at: Date.now(),
      revoked_at: null,
      last_used_at: null,
    });

    const response = await uploadReport(env, {
      installId: legacyId,
      installSecret,
      uninstallToken: token('legacy-uninstall', 1),
      clientRegistrationId: token('legacy-client', 1, 16),
      createdAt: Date.now(),
      slotNo: 0,
    });
    const body = await response.json<{ error: string }>();

    expect(response.status).toBe(409);
    expect(body.error).toBe('registration_required');
  });
});
