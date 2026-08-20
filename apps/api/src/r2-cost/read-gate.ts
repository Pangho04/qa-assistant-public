/**
 * read-gate.ts — Pure helper functions for Plan C read gating.
 *
 * None of these functions have side effects. All D1/R2 calls are isolated in
 * index.ts so these functions are trivially unit-testable.
 *
 * MockD1 support: Plan A Task 5b added the claim-guard first() branch to
 * MockD1 (matches `FROM reports`, `deleted_at IS NULL`, `cleanup_claimed_at`).
 * No mock extensions needed here.
 */

import type { D1Like } from './d1-types';

/**
 * Claim-guard query (spec Read Flow step 4, split per H-4).
 *
 * Runs AFTER existing JS validity checks (expired/revoked/status) so an
 * expired-AND-soft-deleted report returns the expired response, not r2_report_gone.
 *
 * Uses report_id column (X-8: the real PK is TEXT UUID, not id).
 * Timestamps from D1 unixepoch() are seconds (X-2).
 */
export async function checkClaimGuard(
  db: D1Like,
  args: { reportId: string; claimTtlSeconds: number },
): Promise<{ gone: boolean }> {
  const row = await db
    .prepare(
      `SELECT report_id FROM reports
       WHERE report_id = ?
         AND deleted_at IS NULL
         AND (cleanup_claimed_at IS NULL OR cleanup_claimed_at < unixepoch() - ?)`,
    )
    .bind(args.reportId, args.claimTtlSeconds)
    .first<{ report_id: string }>();

  return { gone: row == null };
}

/**
 * Number of Class B R2 gets required for a read request.
 *
 * Report read: fetches packet JSON + report JSON = 2 gets.
 * Screenshot read: fetches the screenshot object = 1 get.
 *
 * The `hasScreenshot` parameter is accepted for signature completeness but does
 * not affect the count — the screenshot is fetched on its own endpoint.
 */
export function classBNeededForRead(
  _hasScreenshot: boolean,
  readType: 'report' | 'screenshot',
): number {
  return readType === 'report' ? 2 : 1;
}

/**
 * Number of Class B gets to refund after a mid-read abort.
 *
 * Operation Consumption Convention: a get is consumed on attempt, not on
 * success. A failed get was attempted — it stays consumed. Only never-
 * attempted gets (those after the failed one) are refunded.
 *
 * refundCount = classBNeeded - completedGets - 1
 * Floored at 0 to prevent negative refunds.
 *
 * Example — 3 gets reserved, failure on get #2 (completedGets = 1):
 *   refundCount(3, 1) = 3 - 1 - 1 = 1  (get #3 is never-attempted)
 */
export function refundCount(classBNeeded: number, completedGets: number): number {
  return Math.max(0, classBNeeded - completedGets - 1);
}
