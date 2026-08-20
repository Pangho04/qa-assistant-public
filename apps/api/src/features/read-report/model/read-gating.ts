import type { ReportSharePayload } from '@qa-assistant/shared/share';
import {
  REPORT_SHARE_SCHEMA_VERSION,
  isReportExpired,
  parseBearerToken,
  timingSafeEqual,
} from '@qa-assistant/shared/share';
import type { QaCapturePacket, QaReport } from '@qa-assistant/shared/types';

import type { ReportRow } from '../../../entities/report/model';
import { isBackfillInProgress } from '../../../r2-cost/backfill';
import { loadR2Config } from '../../../r2-cost/config';
import { derivePeriodKey } from '../../../r2-cost/period';
import {
  checkClaimGuard,
  classBNeededForRead,
  refundCount,
} from '../../../r2-cost/read-gate';
import { reserveClassB } from '../../../r2-cost/reservations';
import { releaseClassBOperation } from '../../../r2-cost/releases';
import { stateErrorPreflight } from '../../../r2-cost/state';
import { hmacHex } from '../../../shared/crypto';
import { requireDb, requireSecret } from '../../../shared/env';
import type { Env } from '../../../shared/env';
import { errorJson, json } from '../../../shared/http/responses';
import { SECURITY_HEADERS } from '../../../app/middleware/security-headers';

export async function reportRowForRead(
  request: Request,
  env: Env,
  reportId: string,
): Promise<{ row: ReportRow; shareToken: string } | null | 'expired'> {
  const db = requireDb(env);
  const shareToken = parseBearerToken(request.headers.get('Authorization'));

  if (!shareToken) return null;

  const row = await db
    .prepare('SELECT * FROM reports WHERE report_id = ? AND status = ?')
    .bind(reportId, 'active')
    .first<ReportRow>();

  if (!row) return null;

  const tokenHash = await hmacHex(
    requireSecret(env.TOKEN_PEPPER, 'TOKEN_PEPPER'),
    shareToken,
  );

  if (!timingSafeEqual(row.token_hash, tokenHash)) return null;
  if (row.revoked_at || isReportExpired(row.expires_at)) return 'expired';

  return { row, shareToken };
}

export async function readJsonObject<T>(bucket: R2Bucket, key: string): Promise<T> {
  const object = await bucket.get(key);

  if (!object) throw new Error('R2 object not found.');

  return object.json<T>();
}

/**
 * Shared read-gating pipeline for report and screenshot read handlers.
 *
 * Runs the full pre-amble (row fetch, validity guards, maintenance toggle,
 * binding guard, timestamp pinning, state-error preflight, claim guard,
 * usage seed, Class B reservation) then delegates the actual R2 read to
 * `execute`. On throw, refunds never-attempted Class B gets and re-throws.
 *
 * @param execute   Handler-specific callback. Receives the pinned row result
 *                  plus the resolved db/bucket/context values, returns the
 *                  success Response. May return an error Response directly
 *                  (e.g. null-object 404) without triggering a refund.
 * @param classBNeeded  Number of Class B gets to reserve upfront (2 for
 *                      report, 1 for screenshot).
 */
export async function withReadGating(
  request: Request,
  env: Env,
  headers: Record<string, string>,
  reportId: string,
  classBNeeded: number,
  execute: (ctx: {
    rowResult: { row: ReportRow; shareToken: string };
    db: D1Database;
    bucket: R2Bucket;
    periodKey: string;
    nowSeconds: number;
  }) => Promise<Response>,
): Promise<Response> {
  // Step 1: H-4 — existing validity checks run first (expired-wins).
  const rowResult = await reportRowForRead(request, env, reportId);

  if (!rowResult) return errorJson('not_found', 404, headers);
  if (rowResult === 'expired') return errorJson('expired', 410, headers);

  // Maintenance toggle: placed after auth so unauthenticated callers see not_found/expired.
  const dbForToggle = requireDb(env);

  if (await isBackfillInProgress(dbForToggle)) {
    return errorJson('r2_backfill_in_progress', 503, headers);
  }

  // Step 2: X-4 binding guard (fail closed).
  if (!env.DB || !env.REPORTS_BUCKET) {
    return errorJson('server_error', 500, headers);
  }

  const db = env.DB;
  const bucket = env.REPORTS_BUCKET;
  const cfg = loadR2Config(env);

  // Step 3: Pin timestamps once at request start (X-2).
  const nowSeconds = Math.floor(Date.now() / 1000);
  const periodKey = derivePeriodKey(Date.now(), cfg.billingPeriodStartDay);

  // Step 4: State-error preflight (spec Read Flow step 2).
  const preflight = await stateErrorPreflight(db, cfg.bucketName);

  if (!preflight.ok) {
    // eslint-disable-next-line no-console
    console.log(
      JSON.stringify({
        event: 'r2_storage_state_error',
        cause: 'missing_row',
        reportId,
        observedAt: nowSeconds,
      }),
    );

    return errorJson('r2_storage_state_error', 503, headers);
  }

  // Step 5: Cleanup-claim guard — runs AFTER existing validity checks (H-4).
  const claimGuard = await checkClaimGuard(db, {
    reportId,
    claimTtlSeconds: cfg.claimTtlSeconds,
  });

  if (claimGuard.gone) {
    return errorJson('r2_report_gone', 404, headers);
  }

  // Step 6: Reserve Class B gets upfront.
  await db
    .prepare(
      `INSERT INTO r2_operation_usage (period_key, class_a_used, class_b_used, updated_at)
       VALUES (?, 0, 0, ?) ON CONFLICT (period_key) DO NOTHING`,
    )
    .bind(periodKey, nowSeconds)
    .run();

  const reserved = await reserveClassB(db, {
    periodKey,
    count: classBNeeded,
    limit: cfg.classBMonthlyLimit,
    nowSeconds,
  });

  if (!reserved) {
    // eslint-disable-next-line no-console
    console.log(
      JSON.stringify({
        event: 'r2_reserve_reject',
        reason: 'class_b',
        classBNeeded,
        periodKey,
        reportId,
      }),
    );

    return errorJson('r2_read_limit', 429, headers);
  }

  // Step 7: Delegate to handler-specific execute callback.
  // Each execute callback owns its own try/catch for per-get refund tracking
  // (consumed-on-attempt convention) and re-throws on failure.
  return execute({ rowResult, db, bucket, periodKey, nowSeconds });
}

export async function handleReadReport(
  request: Request,
  env: Env,
  headers: Record<string, string>,
  reportId: string,
): Promise<Response> {
  const classBNeeded = classBNeededForRead(false, 'report');

  return withReadGating(request, env, headers, reportId, classBNeeded, async (ctx) => {
    const { rowResult, db, bucket, periodKey, nowSeconds } = ctx;

    // Execute R2 gets. Abort policy: consumed-on-attempt — refund only
    // never-attempted gets on failure.
    let completedGets = 0;

    try {
      const packet = await readJsonObject<QaCapturePacket>(
        bucket,
        rowResult.row.packet_key,
      );

      completedGets += 1;

      const report = await readJsonObject<QaReport | string | null>(
        bucket,
        rowResult.row.report_key,
      );

      completedGets += 1;

      const payload: ReportSharePayload = {
        metadata: {
          reportId: rowResult.row.report_id,
          schemaVersion: REPORT_SHARE_SCHEMA_VERSION,
          projectName: rowResult.row.project_name,
          environment: rowResult.row.environment,
          pageUrl: rowResult.row.page_url,
          hasScreenshot: Boolean(rowResult.row.screenshot_key),
          createdAt: rowResult.row.created_at,
          expiresAt: rowResult.row.expires_at,
        },
        packet,
        report,
      };

      return json(payload, 200, headers);
    } catch (err) {
      // Abort: refund never-attempted gets (consumed-on-attempt convention).
      const toRefund = refundCount(classBNeeded, completedGets);

      if (toRefund > 0) {
        const releaseKey = `release_class_b:${reportId}:abort_after_gets:${completedGets}`;

        try {
          await releaseClassBOperation(db, {
            periodKey,
            count: toRefund,
            idempotencyKey: releaseKey,
            nowSeconds,
          });
        } catch (releaseErr) {
          // Inline refund failed — log for compensation consumer (Plan E1).
          // eslint-disable-next-line no-console
          console.log(
            JSON.stringify({
              event: 'r2_compensation_enqueued',
              job_type: 'release_class_b_operation',
              idempotency_key: releaseKey,
              release_count: toRefund,
              period_key: periodKey,
              error:
                releaseErr instanceof Error ? releaseErr.message : String(releaseErr),
            }),
          );
        }
      }

      throw err;
    }
  });
}

export async function handleReadScreenshot(
  request: Request,
  env: Env,
  headers: Record<string, string>,
  reportId: string,
): Promise<Response> {
  // screenshot_key null check must run before gating (intentional: no R2 ops
  // attempted, consistent with consumption convention; documented in plan rules §9).
  // We need the row to check screenshot_key, so do a lightweight pre-check first.
  const rowResultPre = await reportRowForRead(request, env, reportId);

  if (!rowResultPre) return errorJson('not_found', 404, headers);
  if (rowResultPre === 'expired') return errorJson('expired', 410, headers);

  if (!rowResultPre.row.screenshot_key) return errorJson('not_found', 404, headers);

  const classBNeeded = classBNeededForRead(true, 'screenshot');

  // Re-use the already-fetched row by reconstructing the same request path.
  // withReadGating re-fetches the row for its own guards — this is safe because
  // reportRowForRead is idempotent and the row is active at this point.
  return withReadGating(request, env, headers, reportId, classBNeeded, async (ctx) => {
    const { rowResult, db, bucket, periodKey, nowSeconds } = ctx;

    // Execute R2 get. Abort policy: 1 get total; failure → refund(1, 0) = 0
    // (the failed get is the only get — already consumed, nothing to refund).
    let completedGets = 0;

    try {
      // screenshot_key is guaranteed non-null: checked above before gating.
      const object = await bucket.get(rowResult.row.screenshot_key!);

      completedGets += 1;

      // object null → 404 not_found (intentional: consumed by convention; get was attempted).
      if (!object) return errorJson('not_found', 404, headers);

      return new Response(object.body, {
        status: 200,
        headers: {
          ...SECURITY_HEADERS,
          ...headers,
          'Content-Type': rowResult.row.screenshot_content_type || 'image/jpeg',
          'Cache-Control': 'private, no-store',
        },
      });
    } catch (err) {
      const toRefund = refundCount(classBNeeded, completedGets);

      if (toRefund > 0) {
        const releaseKey = `release_class_b:${reportId}:abort_after_gets:${completedGets}`;

        try {
          await releaseClassBOperation(db, {
            periodKey,
            count: toRefund,
            idempotencyKey: releaseKey,
            nowSeconds,
          });
        } catch (releaseErr) {
          // eslint-disable-next-line no-console
          console.log(
            JSON.stringify({
              event: 'r2_compensation_enqueued',
              job_type: 'release_class_b_operation',
              idempotency_key: releaseKey,
              release_count: toRefund,
              period_key: periodKey,
              error:
                releaseErr instanceof Error ? releaseErr.message : String(releaseErr),
            }),
          );
        }
      }

      throw err;
    }
  });
}
