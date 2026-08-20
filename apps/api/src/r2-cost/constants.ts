export const R2_ERROR_CODES = {
  invalidRequest: 'r2_invalid_request',
  reportGone: 'r2_report_gone',
  storageLimit: 'r2_storage_limit',
  writeLimit: 'r2_write_limit',
  readLimit: 'r2_read_limit',
  internalError: 'r2_internal_error',
  storageStateError: 'r2_storage_state_error',
  busy: 'r2_busy',
  backfillInProgress: 'r2_backfill_in_progress',
} as const;

export type R2ErrorCode = (typeof R2_ERROR_CODES)[keyof typeof R2_ERROR_CODES];

// Operation Consumption Convention (spec): an op is consumed on R2 call attempt,
// not on success. Refunds apply ONLY to operations reserved but never attempted.
export const OPERATION_CONSUMED_ON_ATTEMPT = true;
