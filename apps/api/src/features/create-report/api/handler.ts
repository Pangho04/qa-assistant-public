import type {
  CreateReportRequestPayload,
  CreateReportResponse,
} from '@qa-assistant/shared/share';
import {
  MAX_REPORT_JSON_BYTES,
  PENDING_UPLOAD_TIMEOUT_MS,
  REPORT_SHARE_SCHEMA_VERSION,
  buildReportWebUrl,
  reportExpiresAt,
  timingSafeEqual,
  validateCreateReportPayload,
} from '@qa-assistant/shared/share';

import { isBackfillInProgress } from '../../../r2-cost/backfill';
import { runCleanup } from '../../../r2-cost/cleanup';
import { loadR2Config } from '../../../r2-cost/config';
import { enqueueCompensationJob } from '../../../r2-cost/compensation';
import { classifyD1Error, retryAfterHeaders } from '../../../r2-cost/errors';
import { derivePeriodKey } from '../../../r2-cost/period';
import { reserveStorage, reserveClassA } from '../../../r2-cost/reservations';
import { releaseStorageReservation } from '../../../r2-cost/releases';
import { stateErrorPreflight } from '../../../r2-cost/state';
import {
  buildFinalizeBatch,
  computeClassANeeded,
  computeIncomingBytes,
} from '../../../r2-cost/upload-gate';
import { hmacHex, sha256Hex } from '../../../shared/crypto';
import { requireBucket, requireDb, requireSecret } from '../../../shared/env';
import type { Env } from '../../../shared/env';
import { errorJson, json } from '../../../shared/http/responses';
import { authenticateInstall } from '../../register-install';
import { isAllowedScreenshot, normalizeScreenshot } from '../model/screenshot';

export async function handleCreateReport(
  request: Request,
  env: Env,
  headers: Record<string, string>,
): Promise<Response> {
  const db = requireDb(env);
  const bucket = requireBucket(env);
  const auth = await authenticateInstall(request, env);

  if (!auth.ok) {
    return errorJson(
      auth.error || 'unauthorized',
      auth.responseCode,
      headers,
      auth.message || '업로드 인증 실패',
    );
  }

  const form = await request.formData();
  const rawPayload = form.get('payload');
  const screenshot = normalizeScreenshot(form.get('screenshot'));

  if (typeof rawPayload !== 'string') {
    return errorJson('invalid_schema', 400, headers, 'payload가 필요합니다.');
  }

  if (rawPayload.length > MAX_REPORT_JSON_BYTES) {
    return errorJson('payload_too_large', 413, headers, 'payload가 너무 큽니다.');
  }

  let payload: CreateReportRequestPayload;

  try {
    payload = JSON.parse(rawPayload) as CreateReportRequestPayload;
  } catch {
    return errorJson('invalid_json', 400, headers, 'JSON 형식이 올바르지 않습니다.');
  }

  if (!validateCreateReportPayload(payload)) {
    return errorJson(
      'invalid_schema',
      400,
      headers,
      'payload 스키마가 올바르지 않습니다.',
    );
  }

  if (screenshot && !(await isAllowedScreenshot(screenshot))) {
    return errorJson(
      'invalid_image',
      415,
      headers,
      '스크린샷 형식 또는 크기가 올바르지 않습니다.',
    );
  }

  // Maintenance toggle (H-8): placed after auth + validation so unauthenticated or
  // schema-invalid requests are rejected before the D1 query.
  if (await isBackfillInProgress(db)) {
    return errorJson('r2_backfill_in_progress', 503, headers);
  }

  const now = Date.now();
  const tokenHash = await hmacHex(
    requireSecret(env.TOKEN_PEPPER, 'TOKEN_PEPPER'),
    payload.shareToken,
  );
  const payloadHash = await sha256Hex(rawPayload);
  const screenshotBytes = screenshot ? await screenshot.arrayBuffer() : null;
  const screenshotHash = screenshotBytes ? await sha256Hex(screenshotBytes) : null;
  const existing = await db
    .prepare(
      `SELECT report_id, token_hash, payload_hash, screenshot_hash, status, created_at, expires_at
       FROM reports
       WHERE install_id = ? AND client_upload_id = ?`,
    )
    .bind(auth.installId, payload.clientUploadId)
    .first<{
      report_id: string;
      token_hash: string;
      payload_hash: string;
      screenshot_hash: string | null;
      status: 'pending' | 'active' | 'failed';
      created_at: number;
      expires_at: number;
    }>();

  if (existing) {
    const matches =
      timingSafeEqual(existing.token_hash, tokenHash) &&
      timingSafeEqual(existing.payload_hash, payloadHash) &&
      (existing.screenshot_hash || '') === (screenshotHash || '');

    if (!matches) {
      return errorJson('conflict', 409, headers, '같은 업로드 ID의 내용이 다릅니다.');
    }

    if (existing.status === 'active') {
      return json(
        {
          reportId: existing.report_id,
          webUrl: buildReportWebUrl(
            requireSecret(env.REPORT_WEB_BASE_URL, 'REPORT_WEB_BASE_URL'),
            existing.report_id,
            payload.shareToken,
          ),
          expiresAt: existing.expires_at,
          schemaVersion: REPORT_SHARE_SCHEMA_VERSION,
        } satisfies CreateReportResponse,
        200,
        headers,
      );
    }

    if (
      existing.status === 'pending' &&
      now - existing.created_at < PENDING_UPLOAD_TIMEOUT_MS
    ) {
      return errorJson('conflict', 409, headers, '업로드가 처리 중입니다.');
    }
  }

  const reportId = existing?.report_id || crypto.randomUUID();
  const expiresAt = reportExpiresAt(now);
  const packetKey = `reports/${reportId}/packet.json`;
  const reportKey = `reports/${reportId}/report.json`;
  const screenshotKey = screenshot ? `reports/${reportId}/screenshot` : null;
  const projectContext = payload.packet.projectContext || {};
  const pageUrl = payload.packet.page?.url || null;

  // ── R2 COST CONTROLS ────────────────────────────────────────────────────────
  // Ordering: H-8 — preflight runs AFTER auth+validation (unauthenticated traffic
  // burns no D1 op). H-3 — reservation runs AFTER idempotent short-circuit (the
  // already-active branch returned at :833; stale-pending falls through here and
  // re-reserves correctly).

  const cfg = loadR2Config(env);
  // X-2: nowSeconds is seconds; existing reports.created_at (= now) stays in ms.
  const nowSeconds = Math.floor(Date.now() / 1000);
  const periodKey = derivePeriodKey(Date.now(), cfg.billingPeriodStartDay);

  // 1. State-error preflight (spec Upload Flow step 2).
  let preflight: { ok: boolean };

  try {
    preflight = await stateErrorPreflight(db, cfg.bucketName);
  } catch (preflightErr) {
    const cls = classifyD1Error(preflightErr);

    return errorJson(cls.code as Parameters<typeof errorJson>[0], cls.status, {
      ...headers,
      ...retryAfterHeaders(cls.status),
    });
  }

  if (!preflight.ok) {
    // eslint-disable-next-line no-console
    console.log(
      JSON.stringify({
        event: 'r2_storage_state_error',
        cause: 'missing_row',
        observed_at: nowSeconds,
        bucket_name: cfg.bucketName,
      }),
    );

    return errorJson('r2_storage_state_error', 503, headers);
  }

  // 2. Compute incoming_bytes (spec Upload Flow step 3).
  const packetJson = JSON.stringify(payload.packet);
  const reportJson = JSON.stringify(payload.report);
  const screenshotByteLen = screenshotBytes ? screenshotBytes.byteLength : null;
  const incomingBytes = computeIncomingBytes(packetJson, reportJson, screenshotByteLen);

  // Spec step 3: reject zero-byte payloads (nothing to store).
  if (incomingBytes === 0) {
    return errorJson('r2_invalid_request', 400, headers);
  }

  // 3. Compute class_a_needed (spec Upload Flow step 4; H-6: 2 or 3).
  const classANeeded = computeClassANeeded(screenshotKey !== null);

  // 4. Seed operation-usage row for this period (spec Period Key Derivation).
  try {
    await db
      .prepare(
        `INSERT INTO r2_operation_usage (period_key, class_a_used, class_b_used, updated_at)
         VALUES (?, 0, 0, ?) ON CONFLICT (period_key) DO NOTHING`,
      )
      .bind(periodKey, nowSeconds)
      .run();
  } catch (seedErr) {
    const cls = classifyD1Error(seedErr);

    return errorJson(cls.code as Parameters<typeof errorJson>[0], cls.status, {
      ...headers,
      ...retryAfterHeaders(cls.status),
    });
  }

  // 5. Reserve storage (spec Upload Flow step 5).
  let storageOk: boolean;

  try {
    storageOk = await reserveStorage(db, {
      bucketName: cfg.bucketName,
      incomingBytes,
      softLimitBytes: cfg.storageSoftLimitBytes,
      nowSeconds,
    });
  } catch (storageErr) {
    const cls = classifyD1Error(storageErr);

    return errorJson(cls.code as Parameters<typeof errorJson>[0], cls.status, {
      ...headers,
      ...retryAfterHeaders(cls.status),
    });
  }

  if (!storageOk) {
    // Spec Upload Flow step 6: run cleanup then retry reservation once.
    let cleanupResult: Awaited<ReturnType<typeof runCleanup>> | null = null;

    try {
      cleanupResult = await runCleanup(db, bucket, cfg, periodKey, nowSeconds);
    } catch (cleanupErr) {
      // Cleanup itself threw (D1 transient etc.): fall through to reject.
      const cls = classifyD1Error(cleanupErr);

      return errorJson(cls.code as Parameters<typeof errorJson>[0], cls.status, {
        ...headers,
        ...retryAfterHeaders(cls.status),
      });
    }

    if (cleanupResult.classACapFail) {
      // Cleanup's Class A cap failed — surface to caller as 429 r2_write_limit.
      // eslint-disable-next-line no-console
      console.log(
        JSON.stringify({
          event: 'r2_reserve_reject',
          reason: 'class_a_cleanup_cap',
          bucket_name: cfg.bucketName,
          report_id: reportId,
        }),
      );

      return errorJson('r2_write_limit', 429, headers);
    }

    // Retry storage reservation once (cfg.reservationRetryMax = 1).
    let retryOk = false;

    try {
      retryOk = await reserveStorage(db, {
        bucketName: cfg.bucketName,
        incomingBytes,
        softLimitBytes: cfg.storageSoftLimitBytes,
        nowSeconds,
      });
    } catch (retryErr) {
      const cls = classifyD1Error(retryErr);

      return errorJson(cls.code as Parameters<typeof errorJson>[0], cls.status, {
        ...headers,
        ...retryAfterHeaders(cls.status),
      });
    }

    if (!retryOk) {
      // Cleanup freed some space but still not enough.
      // eslint-disable-next-line no-console
      console.log(
        JSON.stringify({
          event: 'r2_reserve_reject',
          reason: 'storage',
          bytes_freed_by_cleanup: cleanupResult.bytesFreed,
          bucket_name: cfg.bucketName,
          report_id: reportId,
        }),
      );

      return errorJson('r2_storage_limit', 429, headers);
    }

    // Reservation succeeded after cleanup — continue.
  }

  // 6. Reserve Class A operations (spec Upload Flow step 7).
  let classAOk: boolean;

  try {
    classAOk = await reserveClassA(db, {
      periodKey,
      count: classANeeded,
      limit: cfg.classAMonthlyLimit,
      nowSeconds,
    });
  } catch (classAErr) {
    // D1 error during Class A reservation: release storage first, then surface.
    await releaseStorageReservation(db, {
      bucketName: cfg.bucketName,
      bytes: incomingBytes,
      idempotencyKey: `release_storage:${reportId}:class_a_d1_error`,
      nowSeconds,
    }).catch(() => undefined);

    const cls = classifyD1Error(classAErr);

    return errorJson(cls.code as Parameters<typeof errorJson>[0], cls.status, {
      ...headers,
      ...retryAfterHeaders(cls.status),
    });
  }

  if (!classAOk) {
    // Spec Upload Flow step 8: release storage reservation before rejecting.
    await releaseStorageReservation(db, {
      bucketName: cfg.bucketName,
      bytes: incomingBytes,
      idempotencyKey: `release_storage:${reportId}:after_class_a_reject`,
      nowSeconds,
    }).catch(() => undefined);

    // eslint-disable-next-line no-console
    console.log(
      JSON.stringify({
        event: 'r2_reserve_reject',
        reason: 'class_a',
        headroom_ops: 0,
        bucket_name: cfg.bucketName,
        report_id: reportId,
      }),
    );

    return errorJson('r2_write_limit', 429, headers);
  }

  // ── END R2 COST CONTROLS (reservation) ──────────────────────────────────────

  // 7. Pending-insert (kept exactly as-was; only moves here from its pre-reservation location).
  if (existing) {
    await db
      .prepare(
        `UPDATE reports
         SET status = 'pending', created_at = ?, expires_at = ?, revoked_at = NULL
         WHERE report_id = ?`,
      )
      .bind(now, expiresAt, reportId)
      .run();
  } else {
    await db
      .prepare(
        `INSERT INTO reports
          (report_id, install_id, client_upload_id, token_hash, packet_key, report_key,
           screenshot_key, schema_version, screenshot_content_type, screenshot_byte_length,
           project_name, environment, page_url, status, created_at, expires_at, revoked_at,
           payload_hash, screenshot_hash)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 'pending', ?, ?, NULL, ?, ?)`,
      )
      .bind(
        reportId,
        auth.installId,
        payload.clientUploadId,
        tokenHash,
        packetKey,
        reportKey,
        screenshotKey,
        REPORT_SHARE_SCHEMA_VERSION,
        screenshot?.type || null,
        screenshot?.size || null,
        projectContext.projectName || null,
        projectContext.environment || null,
        pageUrl,
        now,
        expiresAt,
        payloadHash,
        screenshotHash,
      )
      .run();
  }

  // 8. R2 writes — reordered: screenshot → packet → report (spec Upload Flow step 9).
  // report-last is the reader-consistency invariant: the report references the
  // other objects and must not become visible before them.
  const writtenKeys: string[] = [];

  try {
    if (screenshotKey && screenshot && screenshotBytes) {
      await bucket.put(screenshotKey, screenshotBytes, {
        httpMetadata: { contentType: screenshot.type },
      });
      writtenKeys.push(screenshotKey);
    }

    await bucket.put(packetKey, packetJson, {
      httpMetadata: { contentType: 'application/json' },
    });
    writtenKeys.push(packetKey);

    await bucket.put(reportKey, reportJson, {
      httpMetadata: { contentType: 'application/json' },
    });
    writtenKeys.push(reportKey);
  } catch (putError) {
    // ── Abort path (spec Upload Flow step 10, H-1) ──────────────────────────
    // Delete each already-written object inline (idempotent on missing key).
    // Enqueue a delete_objects compensation job ONLY if the inline delete fails
    // (spec step 10: compensation is for inline actions that themselves fail).
    // Lint: airbnb bans for...of; use indexed loop. Each await needs eslint-disable.
    for (let i = 0; i < writtenKeys.length; i += 1) {
      // eslint-disable-next-line no-await-in-loop
      await bucket.delete(writtenKeys[i] as string).catch(async () => {
        // Inline delete failed — enqueue compensation job so the consumer retries.
        await enqueueCompensationJob(db, {
          idempotencyKey: `delete_objects:${writtenKeys[i] as string}`,
          jobType: 'delete_objects',
          reportId,
          objectId: null,
          payloadJson: JSON.stringify({ object_key: writtenKeys[i] }),
          nowSeconds,
        }).catch(() => undefined);
      });
    }

    // Inline storage-reservation release; enqueue compensation ONLY if inline fails.
    const releaseKey = `release_storage:${reportId}:put_failed`;

    await releaseStorageReservation(db, {
      bucketName: cfg.bucketName,
      bytes: incomingBytes,
      idempotencyKey: releaseKey,
      nowSeconds,
    }).catch(async () => {
      await enqueueCompensationJob(db, {
        idempotencyKey: releaseKey,
        jobType: 'release_storage_reservation',
        reportId,
        objectId: null,
        payloadJson: JSON.stringify({ bytes_to_release: incomingBytes }),
        nowSeconds,
      }).catch(() => undefined);
    });

    // H-1 parity: set status='failed' (abort path preserves this behavior).
    await db
      .prepare("UPDATE reports SET status = 'failed' WHERE report_id = ?")
      .bind(reportId)
      .run()
      .catch(() => undefined);

    throw putError;
  }

  // 9. Finalize db.batch (spec Upload Flow step 11, H-2).
  // One atomic batch: reservation→used + r2_objects inserts + status='active'.
  const writtenObjects = [
    ...(screenshotKey && screenshotByteLen !== null
      ? [
          {
            key: screenshotKey,
            sizeBytes: screenshotByteLen,
            role: 'screenshot' as const,
          },
        ]
      : []),
    {
      key: packetKey,
      sizeBytes: new TextEncoder().encode(packetJson).byteLength,
      role: 'packet' as const,
    },
    {
      key: reportKey,
      sizeBytes: new TextEncoder().encode(reportJson).byteLength,
      role: 'report' as const,
    },
  ];

  const finalizeStatements = buildFinalizeBatch(db, {
    bucketName: cfg.bucketName,
    reportId,
    incomingBytes,
    objects: writtenObjects,
    nowSeconds,
  });

  try {
    await db.batch(finalizeStatements as Parameters<typeof db.batch>[0]);
  } catch (finalizeError) {
    // ── Finalize-batch failure path (spec Upload Flow step 12, H-2) ──────────
    // R2 writes succeeded but D1 batch failed. Delete written R2 objects and
    // release the storage reservation. Enqueue compensation ONLY for inline
    // actions that themselves fail (spec step 10 / step 12 same policy).
    for (let i = 0; i < writtenKeys.length; i += 1) {
      // eslint-disable-next-line no-await-in-loop
      await bucket.delete(writtenKeys[i] as string).catch(async () => {
        // Inline delete failed — enqueue compensation so the consumer retries.
        await enqueueCompensationJob(db, {
          idempotencyKey: `delete_objects:${writtenKeys[i] as string}`,
          jobType: 'delete_objects',
          reportId,
          objectId: null,
          payloadJson: JSON.stringify({ object_key: writtenKeys[i] }),
          nowSeconds,
        }).catch(() => undefined);
      });
    }

    const finalizeReleaseKey = `release_storage:${reportId}:finalize_failed`;

    await releaseStorageReservation(db, {
      bucketName: cfg.bucketName,
      bytes: incomingBytes,
      idempotencyKey: finalizeReleaseKey,
      nowSeconds,
    }).catch(async () => {
      await enqueueCompensationJob(db, {
        idempotencyKey: finalizeReleaseKey,
        jobType: 'release_storage_reservation',
        reportId,
        objectId: null,
        payloadJson: JSON.stringify({ bytes_to_release: incomingBytes }),
        nowSeconds,
      }).catch(() => undefined);
    });

    // H-1 parity: set status='failed' on finalize failure too.
    await db
      .prepare("UPDATE reports SET status = 'failed' WHERE report_id = ?")
      .bind(reportId)
      .run()
      .catch(() => undefined);

    throw finalizeError;
  }

  return json(
    {
      reportId,
      webUrl: buildReportWebUrl(
        requireSecret(env.REPORT_WEB_BASE_URL, 'REPORT_WEB_BASE_URL'),
        reportId,
        payload.shareToken,
      ),
      expiresAt,
      schemaVersion: REPORT_SHARE_SCHEMA_VERSION,
    } satisfies CreateReportResponse,
    200,
    headers,
  );
}
