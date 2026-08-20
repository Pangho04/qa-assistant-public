import { R2_ERROR_CODES } from './constants';
import type { R2ErrorCode } from './constants';

export interface D1ErrorClassification {
  status: 503 | 500;
  code: R2ErrorCode;
  retryable: boolean;
}

const TRANSIENT_PATTERNS = [/busy/i, /timeout/i, /locked/i, /connection/i, /network/i];

/**
 * Classify a thrown D1 error. Transient signals (busy/timeout/locked/network) →
 * 503 r2_busy (client may retry). Everything else, including constraint
 * violations and unknown errors, → 500 r2_internal_error. Unknown is NEVER
 * treated as transient (spec: that would mask real bugs).
 */
export function classifyD1Error(err: unknown): D1ErrorClassification {
  const message = err instanceof Error ? err.message : String(err);

  if (TRANSIENT_PATTERNS.some((re) => re.test(message))) {
    return { status: 503, code: R2_ERROR_CODES.busy, retryable: true };
  }

  return { status: 500, code: R2_ERROR_CODES.internalError, retryable: false };
}

/**
 * Returns { 'Retry-After': '1' } when status is 503 (r2_busy transient),
 * empty object otherwise. Merge into errorJson headers at r2_busy sites.
 * Spec requires Retry-After: 1 on every 503 r2_busy response.
 */
export function retryAfterHeaders(status: number): Record<string, string> {
  return status === 503 ? { 'Retry-After': '1' } : {};
}
