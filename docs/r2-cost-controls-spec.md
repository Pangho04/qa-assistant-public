# R2 Cost Controls Spec

## Purpose

This spec defines app-level controls that keep Cloudflare R2 usage below free-tier risk thresholds for the QA Assistant.

The current Cloudflare R2 free tier is based on Standard storage `GB-month`, Class A operations, and Class B operations. The `8 GiB` storage limit in this spec is not a Cloudflare hard cap. It is an application soft limit enforced by the Worker and D1.

Cloudflare publishes `10 GB-month` (decimal GB ≈ `9.31 GiB`) as the free-tier storage allowance. The `8 GiB` soft limit therefore leaves roughly `1.31 GiB` of safety margin between the application gate and the published billing threshold.

This spec assumes a **single-tenant deployment**: one bucket, one logical owner of all reports. Per-tenant fairness is out of scope; see Open Decisions.

## Goals

- Keep current tracked R2 storage below `8 GiB`.
- When storage would exceed the soft limit, delete oldest reports first until usage falls near `7.5 GiB`. A single request's cleanup is bounded by the batch limit; the goal may require several requests under heavy contention.
- Reject uploads before R2 `put` if cleanup cannot free enough space.
- Reject reads/writes before R2 `get`/`put` if monthly operation limits would be exceeded.
- Keep R2 and D1 bookkeeping recoverable when one side succeeds and the other fails.

## Non-Goals

- Do not rely on R2 lifecycle rules for size-based cleanup.
- Do not expose public R2 bucket access.
- Do not make Cloudflare billing guarantees. Billing is still Cloudflare-account-level usage-based billing.
- Do not provide per-tenant quotas.

## Cloudflare Constraints

> Numbers below reflect Cloudflare documentation as of `2026-06`. Before sign-off, re-verify against the live docs linked at the end of this section. Treat any deviation as a Critical finding.

- R2 Standard free tier includes `10 GB-month/month`, `1M Class A operations/month`, and `10M Class B operations/month`.
- R2 `put` and `delete` are Class A operations. R2 `get`, `head`, and `list` are Class B operations.
- Multipart upload billing: `CreateMultipartUpload`, each `UploadPart`, and `CompleteMultipartUpload` are each one Class A operation. For an N-part upload, `class_a_needed = 1 + N + 1`.
- R2 lifecycle rules can delete by age/date/prefix, but cannot delete oldest objects only when storage reaches a byte threshold.
- R2 and D1 operations are Worker subrequests. Workers Free has a subrequest cap of `50` per request; Workers Paid has a default cap of `1000` (configurable up to `10M`). Cleanup batch sizing must respect the active plan's cap (see Cleanup Flow).
- Workers Free CPU time is `10ms` per request; Workers Paid defaults to `30s` CPU and is configurable up to `5min`. Cleanup batches of more than a few reports, the compensation consumer Cron Trigger, and any reconcile run all require Workers Paid.
- D1 transactions do not include R2. R2 writes/deletes and D1 bookkeeping need compensation paths.
- D1 `db.batch([...])` runs the provided statements as a single atomic SQL transaction at the primary; statements commit together or not at all. Per-statement `meta.changes` is observable only after the batch returns and **cannot be branched on inside the batch**.
- D1 isolation: writes serialize at the database's primary. Single-statement conditional `UPDATE`s are atomic. The reservation flows in this spec rely on that single-statement atomicity and explicitly do not split a read and write across two D1 calls. See "Concurrency & Isolation".
- D1 has its own write throughput limits. Under burst load the binding can return a transient error. The Worker classifies transient D1 errors (see "D1 Error Classification") and returns `503 r2_busy` with `Retry-After`.

References:

- https://developers.cloudflare.com/r2/pricing/
- https://developers.cloudflare.com/r2/buckets/object-lifecycles/
- https://developers.cloudflare.com/workers/platform/limits/
- https://developers.cloudflare.com/d1/worker-api/d1-database/
- https://developers.cloudflare.com/d1/worker-api/return-object/
- https://developers.cloudflare.com/d1/sql-api/sql-statements/
- https://developers.cloudflare.com/r2/api/workers/workers-api-reference/

## Configuration

Use Worker vars for policy values:

| Name                              | Recommended Value | Meaning                                                            |
| --------------------------------- | ----------------- | ------------------------------------------------------------------ |
| `R2_BUCKET_NAME`                  | account-specific  | Bind value used in every `WHERE bucket_name = ?` predicate.        |
| `R2_STORAGE_SOFT_LIMIT_BYTES`     | `8589934592`      | `8 GiB` upload gate.                                               |
| `R2_STORAGE_CLEAN_TARGET_BYTES`   | `8053063680`      | `7.5 GiB` cleanup target.                                          |
| `R2_CLASS_A_MONTHLY_LIMIT`        | `900000`          | Safety cap below R2 free Class A limit.                            |
| `R2_CLASS_B_MONTHLY_LIMIT`        | `9000000`         | Safety cap below R2 free Class B limit.                            |
| `R2_CLEANUP_BATCH_REPORTS_FREE`   | `3`               | Cleanup batch on Workers Free (50-subrequest cap).                 |
| `R2_CLEANUP_BATCH_REPORTS_PAID`   | `10`              | Cleanup batch on Workers Paid (1000-subrequest cap).               |
| `R2_RESERVATION_RETRY_MAX`        | `1`               | Max cleanup→retry loops per upload before rejecting.               |
| `R2_CLAIM_TTL_SECONDS`            | `300`             | Cleanup claim TTL. Stale claims are reclaimable after this window. |
| `R2_COMPENSATION_RUNNING_TTL_SEC` | `300`             | Stale `running` compensation rows reclaimable after this window.   |
| `R2_COMPENSATION_MAX_ATTEMPTS`    | `10`              | Compensation attempt cap before `status = 'failed'`.               |
| `R2_TOMBSTONE_RETENTION_DAYS`     | `30`              | Hard-purge soft-deleted rows older than this.                      |
| `BILLING_PERIOD_START_DAY`        | `1`               | Day-of-month anchor for the operation counter period.              |

If the Cloudflare billing cycle differs from the calendar month, set `BILLING_PERIOD_START_DAY` to the cycle's start day and document the mismatch.

### Period Key Derivation

The Worker computes `period_key` from UTC server time and `BILLING_PERIOD_START_DAY` as follows:

- If `BILLING_PERIOD_START_DAY === 1`, `period_key = YYYY-MM` (e.g., `2026-06`).
- Otherwise, iterate from the current UTC month backward:
  1. Let `start_day = BILLING_PERIOD_START_DAY`.
  2. For candidate month `M` starting at the current month, compute `effective_day = min(start_day, daysInMonth(M))`. Let `candidate = Date(M.year, M.month, effective_day)` in UTC.
  3. If `candidate <= today` (UTC), the period started on `candidate`. Return `period_key = YYYY-MM-DD` of `candidate`. **Stop.**
  4. Otherwise advance `M` one month earlier and repeat from step 2.
- The loop terminates in at most two iterations because going one month back always yields a `candidate` strictly earlier than the current month's `candidate`. If the second iteration also has `candidate > today`, the implementation must log this condition as a configuration bug and fall back to the most recent valid candidate; this case should not occur with a correct `BILLING_PERIOD_START_DAY` and a non-future system clock.

Rules:

- The `period_key` for a single request is computed once at request start and held for the lifetime of the request. Reservation and finalize within the same request must use the same `period_key`. A request that straddles a period boundary writes its operation counter increment to the **old** period; subsequent requests observe the new period and start fresh. Acceptable skew window: requests in flight when the boundary crosses (max one request duration; on Workers Paid this is up to `5min` CPU). Operators monitor the rollover via the `r2_period_rollover` observability event.
- D1 server time (`unixepoch()`) is the source of truth for any time-based predicate that compares stored timestamps (e.g., claim TTL). Wall clock from the Worker is used only to derive `period_key` and `updated_at` writes.
- At first access of a new `period_key`, insert a row using `INSERT INTO r2_operation_usage (period_key, class_a_used, class_b_used, updated_at) VALUES (?, 0, 0, ?) ON CONFLICT (period_key) DO NOTHING` before issuing the conditional `UPDATE`. Bind order: `[period_key, updated_at]`.

## Data Model

Add D1 bookkeeping tables.

### `r2_objects`

Tracks each R2 object owned by a report.

Suggested columns:

- `id` — auto-increment primary key. **Invariant: `id` is monotonic and MUST NOT be reused.** The pre-commit compensation insurance keys an applied-log row on `subtract_used_bytes:<id>`, so a recycled `id` would let a stale applied-log entry silently no-op a future subtract. Any restore/backup procedure that re-inserts rows MUST either preserve original ids monotonically or purge the matching `r2_compensation_applied` rows (see Rollback Plan).
- `report_id` — **nullable** (backfill inserts `NULL` for orphan objects whose key prefix does not resolve to a report).
- `object_key` — `UNIQUE` constraint required for backfill idempotency and double-insert protection.
- `size_bytes`
- `object_role`: `packet`, `report`, `screenshot`
- `cleanup_run_id` — nullable. Set by the cleanup batch's per-object soft-delete to the cleanup run's unique id. Lets the aggregate-subtract subquery select exactly the rows this run soft-deleted, independent of the whole-second `deleted_at` timestamp (see Cleanup Flow step 6).
- `created_at`
- `deleted_at`

Indexes:

- `report_id`
- `(deleted_at, report_id)` — covers cleanup join scan over live objects only.
- `(deleted_at, id)` — used by the tombstone purge guard (see Retention).

### `r2_storage_usage`

Tracks aggregate storage for the bucket.

Suggested columns:

- `bucket_name` (primary key)
- `used_bytes`
- `reserved_bytes`
- `updated_at`

One row per bucket. Seed at migration or via `INSERT INTO r2_storage_usage (bucket_name, used_bytes, reserved_bytes, updated_at) VALUES (?, 0, 0, ?) ON CONFLICT (bucket_name) DO NOTHING`. Bind order: `[bucket_name, updated_at]`.

If the row is unexpectedly missing at upload time (e.g., manual deletion outside the Worker), the upload must be rejected with `r2_storage_state_error` (see "State Error Detection") and a `reconcile_usage` compensation job queued.

Hotspot caveat: every upload reservation, every finalize, every cleanup soft-delete writes to this row. D1 serializes writes per database, so the conditional `UPDATE` is correct under contention. If write throughput becomes a problem, route reservation through a Durable Object that owns the counter. See "Concurrency & Isolation".

### `r2_operation_usage`

Tracks monthly operation usage.

Suggested columns:

- `period_key` (primary key)
- `class_a_used`
- `class_b_used`
- `updated_at`

Seed via the `ON CONFLICT DO NOTHING` pattern documented in "Period Key Derivation". Caps are enforced only in the conditional `UPDATE`; seed `INSERT` writes zeros.

### `r2_compensation_jobs`

Tracks recovery work when R2 and D1 diverge.

Suggested columns:

- `id`
- `idempotency_key` — `UNIQUE`. Producer-side dedupe (e.g., `subtract_used_bytes:<object_id>`).
- `job_type` (enum):
  - `delete_objects`
  - `release_storage_reservation`
  - `subtract_used_bytes`
  - `add_used_bytes` — restores `used_bytes` over-subtracted by a rare double-apply (see Compensation Job Consumer step 3 corrective).
  - `release_class_a_operation`
  - `release_class_b_operation`
  - `reconcile_usage`
  - `rebuild_from_r2` — used only during rollback (see Rollback Plan).
- `report_id` — nullable, indexed. Set whenever the job references a specific report (e.g., `delete_objects` for a cleanup run, `subtract_used_bytes` for a specific object's report). Used by the tombstone purge guard so retention does not need to parse `payload_json`.
- `object_id` — nullable, indexed. Set whenever the job references a specific `r2_objects.id` (e.g., `subtract_used_bytes:<object_id>`). Used by the tombstone purge guard.
- `payload_json` — ≤ `8 KiB`. Self-contained: any data the consumer needs must be embedded so the consumer can complete the job even after the related row is hard-purged. Required fields per `job_type`:
  - `subtract_used_bytes` / `add_used_bytes`: `{size_bytes}`.
  - `delete_objects`: `{object_key}` (single key — see step-8 / consumer playbook).
  - `release_storage_reservation`: `{bytes_to_release}`.
  - `release_class_a_operation` / `release_class_b_operation`: `{release_count, period_key}`. **`period_key` is pinned at producer time** (the request's period, not the consumer's), so a release queued just before a period rollover decrements the correct period's counter.
  - `reconcile_usage`: `{kind, ...}` (e.g., `{kind: "orphan_object", object_key}`).
- `status`: `pending`, `running`, `done`, `failed`
- `attempts`
- `next_attempt_at` — Unix epoch seconds; consumer skips rows where `next_attempt_at > unixepoch()`.
- `running_since` — Unix epoch seconds set when status moves to `running`. Used to reclaim stale `running` rows after `R2_COMPENSATION_RUNNING_TTL_SEC`.
- `created_at`
- `updated_at`

Indexes:

- `(status, next_attempt_at)` — consumer scan.
- `idempotency_key` UNIQUE — producer dedupe.
- `(status, report_id)` — tombstone purge guard for reports.
- `(status, object_id)` — tombstone purge guard for objects.

### `r2_compensation_applied`

Append-only log of applied compensation operations. **Mandatory** idempotency mechanism.

Suggested columns:

- `idempotency_key` (primary key)
- `applied_at`

Every counter-mutating compensation job AND every inline release-helper call writes a row here in the same `db.batch` as the mutation. Inline helpers must supply an `idempotency_key` of the form `release_storage:<request_id>:<purpose>` or `release_class_a:<request_id>:<purpose>` so a request-level retry cannot double-release. See "Helper Operations" and "Compensation Job Consumer".

### `backfill_state`

Single-row checkpoint for the backfill walk.

Suggested columns:

- `id` (primary key, fixed = `1`)
- `cursor` — opaque R2 list cursor from the last successful page.
- `last_key` — last object key processed (debug aid).
- `walk_sum_bytes` — running sum across the walk, persisted per page so resume restores it.
- `walk_object_count` — running count of inserts where `meta.changes === 1`.
- `status`: `pending`, `running`, `done`
- `updated_at`

### `reports` Additions

Add cleanup fields to existing report metadata:

- `deleted_at`
- `cleanup_claimed_at`
- `cleanup_claim_id` — **globally unique per cleanup request**, generated as a fresh `crypto.randomUUID()` at the start of each cleanup run. It doubles as the run's `cleanup_run_id` (stamped on `r2_objects` in cleanup step 6) and as the scope of the cap-failure claim-release and the `release_class_a:<claim_id>` idempotency key. Uniqueness is mandatory: two concurrent runs must never share this value, or step-6 subquery isolation, cap-failure release, and release-key dedupe all break.
- `pinned_at` — reserved column, nullable. MVP cleanup ignores this.

Indexes:

- `(deleted_at, created_at)` — covers oldest-first cleanup scan.
- `(deleted_at, cleanup_claimed_at, created_at)` — claim-aware variant for higher contention; optional.

## D1 API Usage Notes

- Always use `stmt.run()` (or `db.batch([...])`) for `UPDATE`/`INSERT` statements that need the `meta.changes` field. `.first()` and `.all()` are not guaranteed to populate `meta.changes` for non-select statements.
- A successful conditional reservation must check `result.meta.changes === 1`. A value of `0` means the predicate excluded the row and no mutation was applied.
- Conditional `UPDATE` statements use positional `?` placeholders. Where a value appears in both `SET` and `WHERE`, the caller must bind the same value twice. The binding order is documented at each statement below.
- A rejected reservation performs zero row mutations. There is no half-applied state to roll back; no pre-increment optimization is permitted.
- All conditional reservations follow the same parameterized `WHERE <counter> + ? <= ?` pattern. No hard-coded literal counters.
- **`db.batch` is atomic and cannot be branched on inside the batch.** Per-statement `changes` are only observable after the batch returns. Any "if A returned 0, skip B" logic must run BEFORE the batch via a separate `SELECT`, producing one of two pre-assembled batch shapes.

## D1 Error Classification

The Worker's D1 binding can raise errors. Classify and return:

| D1 error signal                                                  | HTTP status                  | Error code           | Behavior                                |
| ---------------------------------------------------------------- | ---------------------------- | -------------------- | --------------------------------------- |
| Network or connection error (no response)                        | `503`                        | `r2_busy`            | Set `Retry-After: 1`. Client may retry. |
| `D1_ERROR` whose message indicates `busy` / `timeout` / `locked` | `503`                        | `r2_busy`            | Set `Retry-After: 1`. Client may retry. |
| Constraint violation (UNIQUE, NOT NULL, etc.)                    | `500`                        | `r2_internal_error`  | Bug; log and alert.                     |
| Any other `D1_ERROR`                                             | `500`                        | `r2_internal_error`  | Bug; log and alert.                     |
| `result.meta.changes === 0` on a conditional `UPDATE`            | depends on flow              | flow-specific        | Normal cap rejection or state error.    |

The default policy for **unknown** error names is `500 r2_internal_error`. Implementers must extend the table when new D1 error signals are documented; treating an unknown error as transient (`r2_busy`) would mask real bugs and is forbidden.

## State Error Detection

Two paths detect divergence between aggregate counters and per-object rows:

1. **Singleton row absent at upload time**: at request start, the Worker runs `SELECT 1 FROM r2_storage_usage WHERE bucket_name = ?` BEFORE the reservation `UPDATE`. If the result is empty, the request is rejected with `503 r2_storage_state_error` and a `reconcile_usage` job is queued. This avoids a TOCTOU race between the conditional `UPDATE` and a follow-up `SELECT`. Cap rejections (where the row exists but the predicate excludes) keep their existing `changes === 0` path.
2. **Reconcile detects drift**: the periodic `reconcile_usage` consumer (see Compensation Job Consumer) lists the bucket, sums sizes, and compares against `SUM(r2_objects.size_bytes WHERE deleted_at IS NULL)` and `r2_storage_usage.used_bytes`. Any mismatch beyond a small tolerance emits `r2_storage_drift_detected`. MVP behavior is **alert only**; the `rebuild_from_r2` job-type (used during rollback) is the only writer that auto-corrects.

## Operation Consumption Convention

Spec-wide rule: **a Class A or Class B operation is consumed on the R2 call attempt, not on success.** Cloudflare bills the operation when the request reaches R2 regardless of the response status, so the counter must match that.

Consequences:
- Cleanup reserves Class A by `delete_count` (attempts) and refunds only the difference between reserved and **attempted** calls (`delete_count - actual_delete_calls`), never per-failure.
- Read flow refunds only **un-attempted** `get`s on abort; a failed `get` was attempted and stays consumed.
- Upload keeps Class A consumed on R2 `put` failure (the MVP conservative policy; a future opt-in release path may revisit this — see Open Decisions).

The only refunds that ever occur are for operations reserved but **never attempted** (e.g., the upfront read reservation covered three gets but the request aborted after one).

## Helper Operations

Each helper requires an `idempotency_key` and writes `r2_compensation_applied` in the same `db.batch` as the mutation. Callers must construct the key uniquely per call site (e.g., `release_storage:<request_id>:abort_after_put_fail`).

### Release Storage Reservation

```sql
-- Batch shape (always 2 statements):
INSERT INTO r2_compensation_applied (idempotency_key, applied_at) VALUES (?, ?) ON CONFLICT DO NOTHING;
UPDATE r2_storage_usage
SET reserved_bytes = reserved_bytes - ?, updated_at = ?
WHERE bucket_name = ?
  AND reserved_bytes >= ?;
```

Bind order:
- Statement 1: `[idempotency_key, applied_at]`.
- Statement 2: `[bytes_to_release, updated_at, bucket_name, bytes_to_release]`.

Post-batch check: if statement 1's `meta.changes === 0`, the key was already applied previously and statement 2 must be treated as having no effect — the implementer MUST construct two batch shapes (with and without statement 2) and pick the right one based on a pre-batch `SELECT 1 FROM r2_compensation_applied WHERE idempotency_key = ?`. The in-batch `INSERT` is only the durable fence; the runtime decision happens before the batch.

In practice the inline call sequence is:

```text
let already = await db.prepare("SELECT 1 FROM r2_compensation_applied WHERE idempotency_key = ?").bind(key).first();
if (already) return;  // no-op
await db.batch([insertApplied, releaseUpdate]);
```

The pre-batch `SELECT` is the runtime decision: when it returns a row, the helper short-circuits to a no-op and never constructs the second batch shape, so statement 2 cannot double-apply on a retry of the same key. The in-batch `INSERT` is only the durable fence written alongside the mutation.

There is exactly one residual race: two callers both pass the pre-batch `SELECT` (both see "not applied"), then both submit their batches. The first commits the mutation + fence; the second's `INSERT ... ON CONFLICT DO NOTHING` returns `changes === 0` while its statement 2 has already run — a double-apply. The caller MUST inspect statement 1's post-commit `changes`: on `0` it enqueues a corrective job that undoes its own duplicate effect (`add_used_bytes` for an over-released storage reservation, or the inverse-direction operation helper for an over-released op counter) under a fresh `idempotency_key`. **Why this is effectively unreachable in MVP**: every call site uses a request-scoped or cleanup-run-scoped `idempotency_key` (`release_storage:<request_id>:<purpose>`), and no two concurrent executions ever share a request_id or cleanup_run_id — upload aborts are single-request, and cleanup storage release is never used (cleanup mutates `used_bytes` via `subtract_used_bytes`, not the reservation helper). The corrective path exists as belt-and-suspenders, validated by the `r2_compensation_double_apply` test.

### Release Class A / Class B Operation

```sql
INSERT INTO r2_compensation_applied (idempotency_key, applied_at) VALUES (?, ?) ON CONFLICT DO NOTHING;
UPDATE r2_operation_usage
SET class_a_used = class_a_used - ?, updated_at = ?
WHERE period_key = ?
  AND class_a_used >= ?;
```

Bind order:
- Statement 1: `[idempotency_key, applied_at]`.
- Statement 2: `[release_count, updated_at, period_key, release_count]`.

Substitute `class_b_used` for the Class B release. Same pre-batch check as the storage helper.

## Upload Flow

`actual_bytes_total` is **defined as exactly equal to `incoming_bytes`** for MVP. The Worker measures bytes for each object before R2 `put` (including any client-side compression) and writes the same byte count it reserved. Server-side transformations that change the byte count between reservation and finalize are forbidden. The finalize statement below uses two distinct parameter slots so a future revision can introduce a measured delta; the invariant equality is enforced in code today and is the source of truth.

Enforcement point: the finalize helper (the function that assembles the step-11 `db.batch`) asserts `actual_bytes_total === incoming_bytes` before constructing the batch and throws `r2_internal_error` otherwise. This single boundary is the only place the two values are bound, so no other call site can violate the invariant.

1. Pin `period_key` at request start. All operation-counter writes in this request use this `period_key`.
2. State-error preflight: `SELECT 1 FROM r2_storage_usage WHERE bucket_name = ?` once at request start. If empty, return `503 r2_storage_state_error` and enqueue `reconcile_usage`.
3. Calculate `incoming_bytes` from packet JSON, report JSON, and screenshot bytes. Reject with `400 r2_invalid_request` if `incoming_bytes === 0`.
4. Calculate `class_a_needed`:
   - Direct `bucket.put` flow: one object write equals one Class A operation. Total equals the number of objects.
   - Multipart upload contributes `1 + N + 1` operations per multipart object.
5. Reserve storage:

```sql
UPDATE r2_storage_usage
SET reserved_bytes = reserved_bytes + ?, updated_at = ?
WHERE bucket_name = ?
  AND used_bytes + reserved_bytes + ? <= ?
```

Bind order: `[incoming_bytes, updated_at, bucket_name, incoming_bytes, R2_STORAGE_SOFT_LIMIT_BYTES]`.

Reservation success requires `result.meta.changes === 1`. Step 2 already ruled out the missing-row case, so `changes === 0` here means cap rejection.

6. On reservation cap failure, run cleanup and retry once (`R2_RESERVATION_RETRY_MAX`). After retry exhaustion, reject with `429 r2_storage_limit`.
7. Reserve Class A operations:

```sql
UPDATE r2_operation_usage
SET class_a_used = class_a_used + ?, updated_at = ?
WHERE period_key = ?
  AND class_a_used + ? <= ?
```

Bind order: `[class_a_needed, updated_at, period_key, class_a_needed, R2_CLASS_A_MONTHLY_LIMIT]`.

Success requires `result.meta.changes === 1`.

8. On Class A cap failure, invoke the Release Storage Reservation helper with `idempotency_key = release_storage:<request_id>:after_class_a_reject` to refund `incoming_bytes`, then reject with `429 r2_write_limit`.
9. Write objects to R2 in this order so a partial state is consistent for any reader:
   1. Screenshots first.
   2. Packet JSON next.
   3. Report JSON last — the report references the others and must not become visible before them.

10. R2 partial failure recovery:
    - Delete any objects already written in this request (idempotent on missing).
    - Invoke Release Storage Reservation (`idempotency_key = release_storage:<request_id>:put_failed`).
    - Class A operations stay consumed (MVP conservative policy).
    - For each inline action that itself fails, enqueue a `r2_compensation_jobs` row with a per-failure `idempotency_key`.

11. Finalize via a single `db.batch`. Each batch statement is an independently prepared statement with its own bind array; execution order matches array order.

Statement 1 — convert reservation to used bytes (underflow-guarded for symmetry with the release helper):

```sql
UPDATE r2_storage_usage
SET reserved_bytes = reserved_bytes - ?,
    used_bytes = used_bytes + ?,
    updated_at = ?
WHERE bucket_name = ?
  AND reserved_bytes >= ?
```

Bind order: `[incoming_bytes, actual_bytes_total, updated_at, bucket_name, incoming_bytes]`. Per the invariant, `actual_bytes_total === incoming_bytes`; the second parameter slot is reserved for a future revision that may introduce a measured delta and is bound to the same value today.

Statements 2..N+1 — one row per written object:

```sql
INSERT INTO r2_objects (report_id, object_key, size_bytes, object_role, created_at)
VALUES (?, ?, ?, ?, ?)
```

Bind order per statement: `[report_id, object_key, size_bytes, object_role, created_at]`.

Statement N+2 — report metadata insert/update (existing schema; bind order outside this spec).

Invariant: the abort path (step 10) never touches `used_bytes`; only the helper decrements `reserved_bytes`.

12. If the finalize batch itself fails after R2 writes succeed:
    - Delete written R2 objects.
    - Invoke Release Storage Reservation.
    - For any inline failure, enqueue compensation jobs.

## Cleanup Flow

Cleanup runs only when an upload reservation fails or when storage is above the cleanup target. Pick the batch size as `R2_CLEANUP_BATCH_REPORTS_FREE` on Workers Free or `R2_CLEANUP_BATCH_REPORTS_PAID` on Workers Paid.

1. Select oldest active report candidates:

```sql
SELECT id FROM reports
WHERE deleted_at IS NULL
  AND (cleanup_claimed_at IS NULL OR cleanup_claimed_at < unixepoch() - ?)
ORDER BY created_at ASC
LIMIT ?
```

Bind order: `[R2_CLAIM_TTL_SECONDS, batch_limit]`.

2. Generate `claim_id = crypto.randomUUID()` once for this cleanup request (globally unique; also the `cleanup_run_id`). Claim each report:

```sql
UPDATE reports
SET cleanup_claimed_at = unixepoch(), cleanup_claim_id = ?
WHERE id = ?
  AND deleted_at IS NULL
  AND (cleanup_claimed_at IS NULL OR cleanup_claimed_at < unixepoch() - ?)
```

Bind order: `[claim_id, report_id, R2_CLAIM_TTL_SECONDS]`. Only reports with `result.meta.changes === 1` are owned by this request.

3. Load active objects for claimed reports:

```sql
SELECT id, object_key, size_bytes
FROM r2_objects
WHERE report_id = ?
  AND deleted_at IS NULL
```

Bind order: `[report_id]`.

4. Reserve Class A for the planned R2 `delete` calls. `delete_count` equals the total number of R2 objects across **all claimed reports in this batch**.

```sql
UPDATE r2_operation_usage
SET class_a_used = class_a_used + ?, updated_at = ?
WHERE period_key = ?
  AND class_a_used + ? <= ?
```

Bind order: `[delete_count, updated_at, period_key, delete_count, R2_CLASS_A_MONTHLY_LIMIT]`.

`cleanup_run_id`: this cleanup request uses a single unique `claim_id` (bound in step 2) for every report it claims; that same value is the `cleanup_run_id` used by step 6's per-object soft-delete and subquery filter.

On cap failure (`changes === 0`): **release every claim this request already took in step 2 before surfacing the error**, so reads do not see a false `404 r2_report_gone` for up to `R2_CLAIM_TTL_SECONDS`:

```sql
UPDATE reports
SET cleanup_claimed_at = NULL, cleanup_claim_id = NULL
WHERE cleanup_claim_id = ?
  AND deleted_at IS NULL
```

Bind order: `[claim_id]`. Then surface to the caller; the triggering upload returns `429 r2_write_limit`. No retry inside the same request.

5. Issue R2 `delete` calls. Per the R2 Workers binding docs, `bucket.delete()` does not throw on missing keys; treat the operation as idempotent. Track `actual_delete_calls` (the number of `delete()` calls **attempted**; Class A is consumed on attempt, not on success — see "Operation Consumption Convention").

6. Per-report cleanup commit (one `db.batch` per claimed report). The batch atomically (a) writes one applied-log fence per object, (b) soft-deletes every live object this runner observes, tagging it with `cleanup_run_id = claim_id`, (c) decrements `used_bytes` by the sum of those objects' sizes via a subquery filtered on `cleanup_run_id` (so a whole-second `deleted_at` collision between two runners cannot cross-count), (d) soft-deletes the report, releasing the claim. Bind `now = unixepoch()` once outside the batch and reuse it for all timestamp slots (`deleted_at`, `updated_at`).

Let `object_ids = [id_1, ..., id_n]` from step 3 for this report. The batch statements in order:

```sql
-- Statements 1..n: per-object applied-log fence (one per object).
-- idempotency_key = 'subtract_used_bytes:<object_id>'.
INSERT INTO r2_compensation_applied (idempotency_key, applied_at)
VALUES (?, ?) ON CONFLICT DO NOTHING;

-- Statements n+1..2n: per-object soft-delete tagged with this run's id.
UPDATE r2_objects
SET deleted_at = ?, cleanup_run_id = ?
WHERE id = ?
  AND deleted_at IS NULL;

-- Statement 2n+1: aggregate subtract, summing only rows THIS run just tagged.
UPDATE r2_storage_usage
SET used_bytes = used_bytes - (
      SELECT COALESCE(SUM(size_bytes), 0)
      FROM r2_objects
      WHERE cleanup_run_id = ?
        AND id IN (?, ?, ..., ?)
    ),
    updated_at = ?
WHERE bucket_name = ?
  AND used_bytes >= (
      SELECT COALESCE(SUM(size_bytes), 0)
      FROM r2_objects
      WHERE cleanup_run_id = ?
        AND id IN (?, ?, ..., ?)
    );

-- Statement 2n+2: soft-delete report + release claim.
UPDATE reports
SET deleted_at = ?, cleanup_claimed_at = NULL, cleanup_claim_id = NULL
WHERE id = ?
  AND deleted_at IS NULL
  AND cleanup_claim_id = ?;
```

Bind order:
- Statement i (applied-log, `1..n`): `['subtract_used_bytes:<object_id_i>', now]`.
- Statement n+i (per-object soft-delete, `1..n`): `[now, claim_id, object_id_i]`.
- Statement 2n+1 (aggregate): `[claim_id, id_1, ..., id_n, now, bucket_name, claim_id, id_1, ..., id_n]`. (Bind count: SET-subquery `1 + n`, `updated_at` `1`, `bucket_name` `1`, guard-subquery `1 + n` = `2n + 4`.)
- Statement 2n+2 (report): `[now, report_id, claim_id]`.

Why the subquery is race-safe: a row contributes only if `cleanup_run_id = claim_id` (this run's unique value). A racing runner's per-object UPDATE returns `meta.changes === 0` (the row is no longer `deleted_at IS NULL`) and never stamps this run's `claim_id`, so its subquery sums to zero — no cross-count even if both runners share the same whole-second `now`. The `used_bytes >= ?` guard prevents over-subtract.

D1 read-your-own-writes: `db.batch` runs as one transaction at the primary, so statement `2n+1`'s subquery sees the `cleanup_run_id` writes from statements `n+1..2n` within the same transaction.

If statement `2n+2` returns `changes === 0` (the claim was reaped mid-flight), the batch still committed correctly — the per-object soft-deletes and aggregate subtract only counted this run's rows. The report stays claimed by the reaper, whose own batch finishes it. Cost note: both this run and the reaper may issue R2 `delete` for the same objects, each consuming Class A on attempt. No counter divergence results (delete is idempotent; Class A is consumed-on-attempt by convention), but the duplicated Class A is wasted — acceptable for MVP and bounded by the rarity of TTL-window reaping.

7. **Pre-commit compensation insurance** (enqueued BEFORE the step-5 R2 `delete` calls for this report): enqueue one `subtract_used_bytes` job per object, with `idempotency_key = subtract_used_bytes:<object_id>`, `report_id`, `object_id`, payload `{size_bytes}`. Because step 6's batch writes the same applied-log key, a consumer that later picks up this job sees its own applied-log INSERT return `changes === 0` and skips the mutation — so the inline subtract and the queued subtract never both apply. If step 5 or step 6 fails before commit, the queued job is the recovery path.

   **If the pre-enqueue itself fails** (D1 transient on the insurance INSERT): abort cleanup of this report — release its claim (`UPDATE reports SET cleanup_claimed_at = NULL, cleanup_claim_id = NULL WHERE id = ? AND cleanup_claim_id = ?`) and skip its R2 deletes — and surface a retryable error. Never issue R2 deletes without the insurance row in place, or a crash before step 6 commit would leave `r2_objects` and `used_bytes` permanently diverged.

   **Consumer/cleanup race bound**: only the holder of a non-stale `cleanup_claimed_at` runs the inline subtract for a report's objects. The compensation consumer MUST skip a `subtract_used_bytes` job whose `report_id` still has a non-stale `cleanup_claimed_at` (deferring to the next tick), so the consumer and the claim-holder cannot both apply within the claim window. See Compensation Job Consumer step 3.

8. Compensation enqueue for inline failures:
   - `delete_objects` — **one job per remaining object key**, `idempotency_key = delete_objects:<object_key>`, `report_id` set (for the tombstone purge guard), payload `{object_key}`. Multi-key payloads are forbidden (the consumer playbook enforces single-key).
   - `subtract_used_bytes` — already pre-enqueued in step 7; the consumer treats it as idempotent.
   - `release_class_a_operation` — `idempotency_key = release_class_a:<claim_id>:over_reservation`, payload `{release_count: unused_class_a, period_key}` where `unused_class_a = delete_count - actual_delete_calls` (calls **attempted**). If the inline refund itself fails (D1 transient), the compensation queue handles it.
   - `release_storage_reservation` is not emitted by cleanup (cleanup holds no storage reservation).

9. Subrequest budget: each object cleanup costs ≥ 1 R2 subrequest (delete) and contributes ≥ 2 D1 batch statements (applied-log fence + per-object UPDATE), plus the pre-commit `r2_compensation_jobs` insurance rows. On Workers Free, `R2_CLEANUP_BATCH_REPORTS_FREE = 3` keeps the total under `50` with headroom. On Workers Paid, `R2_CLEANUP_BATCH_REPORTS_PAID = 10` is safe; chain to a Queue or Durable Object for larger batches.

10. Stop cleanup when tracked usage is below `R2_STORAGE_CLEAN_TARGET_BYTES` or the batch limit is reached. A single request may not reach the target under heavy load; subsequent requests continue cleanup until convergence.

11. If contention becomes common, introduce a Durable Object lock or a single scheduled cleanup job.

## Read Flow

1. Pin `period_key` at request start.
2. State-error preflight (same as Upload step 2). On empty result return `503 r2_storage_state_error`.
3. Determine `class_b_needed`. Report JSON, packet JSON, and each screenshot fetch each require one R2 `get`. Range and partial `get` calls each count as one Class B. Any `bucket.head()` and `bucket.list()` calls also count as Class B and must be added.
4. Verify the report is readable:

```sql
SELECT id FROM reports
WHERE id = ?
  AND deleted_at IS NULL
  AND (cleanup_claimed_at IS NULL OR cleanup_claimed_at < unixepoch() - ?)
```

Bind order: `[report_id, R2_CLAIM_TTL_SECONDS]`. Zero rows → return `404 r2_report_gone` (or serve from Cache API if available).

5. Reserve Class B for all required `get`s upfront:

```sql
UPDATE r2_operation_usage
SET class_b_used = class_b_used + ?, updated_at = ?
WHERE period_key = ?
  AND class_b_used + ? <= ?
```

Bind order: `[class_b_needed, updated_at, period_key, class_b_needed, R2_CLASS_B_MONTHLY_LIMIT]`.

If `result.meta.changes !== 1`, return `429 r2_read_limit` before any R2 `get`.

6. Execute the R2 `get` calls in sequence. Read-flow abort policy (per the "Operation Consumption Convention": Class B is consumed on **attempt**, so a failed `get` stays consumed and is NOT refunded — only never-attempted `get`s are refunded):
   - If any `get` fails, the request aborts. No further `get` is attempted.
   - The Worker refunds only the **un-attempted** Class B count `(class_b_needed - attempted_gets)` where `attempted_gets = completed_gets + 1` (the `+1` is the failed call, which counts as attempted). Equivalently, refund `(class_b_needed - completed_gets - 1)`. Use the Release Class B Operation helper with `idempotency_key = release_class_b:<request_id>:abort_after_gets:<completed_gets>` and payload `{release_count, period_key}` (the request's pinned `period_key`).
   - If the inline refund batch fails, enqueue a `release_class_b_operation` compensation job carrying the same `idempotency_key`.
7. UX softener: Cache API (`cache.match()` keyed by object key + etag) may serve stale objects when the upfront reservation rejects. Optional and bounded to reads.

## Backfill / Migration

The bucket may already contain objects predating this spec. Backfill reconciles R2 and the new D1 tables before the upload gate is wrapped.

Backfill design:

- **Live traffic isolation**: the maintenance toggle returns `503 r2_backfill_in_progress` for **both upload and read routes** during backfill. Reads must wait because `r2_objects` rows are still being populated and the read flow would otherwise treat unpopulated reports as `r2_report_gone`.
- **Resumability**: the walk is resumable via `backfill_state`. The Worker persists `cursor`, `last_key`, `walk_sum_bytes`, and `walk_object_count` after each page. `r2_objects.object_key` carries `UNIQUE` and inserts use `ON CONFLICT(object_key) DO NOTHING`. **Walk-sum and walk-count are incremented only when the INSERT returned `meta.changes === 1`**, so resumed walks do not double-count objects already inserted by a previous run.
- **Independent verification**: the verify step compares the persisted `walk_sum_bytes` against `SELECT SUM(size_bytes) FROM r2_objects WHERE deleted_at IS NULL`. The two sources are independent (walk-sum is observed during the walk; D1 SUM aggregates persisted rows). Equality means the inserts captured everything the walk observed.

Backfill steps:

1. Apply the schema migration (all tables including `r2_compensation_applied`, `backfill_state`, the `report_id`/`object_id` columns on `r2_compensation_jobs`, and `UNIQUE(object_key)` on `r2_objects`).
2. Seed singleton aggregate rows via `ON CONFLICT DO NOTHING`.
3. Enable the maintenance toggle (upload AND read routes return `503 r2_backfill_in_progress`).
4. Insert `backfill_state` if absent: `INSERT INTO backfill_state (id, cursor, last_key, walk_sum_bytes, walk_object_count, status, updated_at) VALUES (1, NULL, NULL, 0, 0, 'pending', ?) ON CONFLICT DO NOTHING`.
5. Walk the bucket via `bucket.list({ cursor })`. For each object:
   - Insert `r2_objects` with `ON CONFLICT(object_key) DO NOTHING`. If `meta.changes === 1`, add `size_bytes` to the in-memory walk-sum and increment the in-memory count.
   - Resolve `report_id` from the object key prefix using the existing key scheme. If no mapping exists, insert with `report_id = NULL` and queue a `reconcile_usage` job with payload `{kind: "orphan_object", object_key}`.
   - After each page, persist `cursor`, `last_key`, `walk_sum_bytes`, `walk_object_count` to `backfill_state`.
6. Verify: compute `d1_sum = SELECT SUM(size_bytes) FROM r2_objects WHERE deleted_at IS NULL`. Compare against `backfill_state.walk_sum_bytes`. Emit `r2_backfill_mismatch{walk_sum, d1_sum}` and abort rollout on mismatch.
7. **Only after verification passes**, commit walk-sum to the aggregate row: `UPDATE r2_storage_usage SET used_bytes = ?, updated_at = ? WHERE bucket_name = ?`. Bind order: `[walk_sum_bytes, updated_at, bucket_name]`. If this write fails, the rollout aborts cleanly because no half-state has been written.

Concurrency note: initial backfill runs at rollout step 3, **before** the compensation consumer Cron is deployed (rollout step 8), so no counter-mutating compensation job can race the verify-then-write. This is what distinguishes backfill from the rollback-time `rebuild_from_r2`, which runs against a live consumer and therefore needs the explicit single-flight guard.
8. Set `backfill_state.status = 'done'` and disable the maintenance toggle.

Backfill recovery on mismatch: the operator inspects `r2_backfill_mismatch` event details, identifies the missing/extra rows, applies corrections, and re-runs verification. Persistent mismatch points to a bug in the key-resolution step or to a concurrent writer outside the maintenance toggle; investigate before proceeding.

## Compensation Job Consumer

The producer paths above write to `r2_compensation_jobs`. The consumer is a Cron Trigger (Workers Paid, e.g., every minute).

Per-job control flow:

1. Select claimable jobs (pending or stale running):

```sql
SELECT id, job_type, idempotency_key, payload_json, attempts
FROM r2_compensation_jobs
WHERE (status = 'pending' AND next_attempt_at <= unixepoch())
   OR (status = 'running' AND running_since < unixepoch() - ?)
ORDER BY created_at ASC
LIMIT ?
```

Bind order: `[R2_COMPENSATION_RUNNING_TTL_SEC, batch_size]`.

2. Claim:

```sql
UPDATE r2_compensation_jobs
SET status = 'running',
    running_since = unixepoch(),
    attempts = attempts + 1,
    updated_at = unixepoch()
WHERE id = ?
  AND (
    (status = 'pending' AND next_attempt_at <= unixepoch())
    OR (status = 'running' AND running_since < unixepoch() - ?)
  )
```

Bind order: `[job_id, R2_COMPENSATION_RUNNING_TTL_SEC]`. Owned when `meta.changes === 1`.

3. **Pre-batch idempotency check** (mandatory):

```sql
SELECT 1 FROM r2_compensation_applied WHERE idempotency_key = ?
```

Bind: `[idempotency_key]`.

- If a row exists, construct the **"already applied" batch** (mark-done only):
  - Statement 1: `UPDATE r2_compensation_jobs SET status = 'done', updated_at = unixepoch() WHERE id = ?`.
  - Bind: `[job_id]`.

- If no row exists, construct the **"first apply" batch** (effect + applied-log fence + mark-done):
  - Statement 1: the side-effect SQL (counter mutation or D1 row update, depending on `job_type` — see playbook below).
  - Statement 2: `INSERT INTO r2_compensation_applied (idempotency_key, applied_at) VALUES (?, unixepoch()) ON CONFLICT DO NOTHING`. Bind: `[idempotency_key]`.
  - Statement 3: `UPDATE r2_compensation_jobs SET status = 'done', updated_at = unixepoch() WHERE id = ?`. Bind: `[job_id]`.

**Claim-window skip (mandatory)**: before applying a `subtract_used_bytes` job, the consumer checks whether the job's `report_id` still has a non-stale claim:

```sql
SELECT 1 FROM reports
WHERE id = ?
  AND cleanup_claimed_at IS NOT NULL
  AND cleanup_claimed_at >= unixepoch() - ?
```

Bind: `[report_id, R2_CLAIM_TTL_SECONDS]`. If a row is returned, the claim-holder's inline batch (Cleanup step 6) is still authoritative for this object's subtract; the consumer leaves the job `pending` (set `next_attempt_at = unixepoch() + R2_CLAIM_TTL_SECONDS`, `running_since = NULL`) and moves on. This makes the consumer and the claim-holder mutually exclusive on `subtract_used_bytes`, so the in-batch applied-log fence the claim-holder wrote will already be present by the time the consumer is allowed to run.

After commit, verify statement 2's `meta.changes`:
- `1` (expected): we are the first to apply.
- `0` (rare race): another writer raced between our pre-batch SELECT and the batch and applied first; **our statement 1 is now a duplicate that already committed**. Emit `r2_compensation_double_apply{idempotency_key}` and enqueue a corrective job that undoes our duplicate effect **in the same dimension**, under a fresh `idempotency_key = corrective:<original_idempotency_key>`:
  - `subtract_used_bytes` (we over-subtracted `used_bytes`) → enqueue `add_used_bytes` with the same `size_bytes` to add it back.
  - `release_storage_reservation` (we over-released `reserved_bytes`) → enqueue a storage reservation restore, i.e. an `add`-direction job against `reserved_bytes` (covered by `reconcile_usage` rebuild if no dedicated job exists).
  - `release_class_a_operation` / `release_class_b_operation` (we over-released an op counter) → enqueue the inverse `add` against the same `period_key` (carried in payload).
  - `delete_objects` is naturally idempotent (R2 delete on a missing key is a no-op, the row UPDATE is `deleted_at IS NULL`-guarded) → no correction needed.
  Never correct a `used_bytes` over-subtract by touching `reserved_bytes`; the two counters are independent.

Job-type playbook (statement 1 in the "first apply" batch):

- `subtract_used_bytes`: the "first apply" batch's statement 1 is **two statements** that move the counter and the row together (so a crash-after-R2-delete-before-step-6-commit path, where the `r2_objects` row is still live but its R2 object is gone, cannot leave `used_bytes < SUM(live)` plus an orphan live row):

  ```sql
  -- 1a: soft-delete the row if still live (idempotent).
  UPDATE r2_objects SET deleted_at = unixepoch()
  WHERE id = ? AND deleted_at IS NULL;
  -- 1b: subtract used_bytes ONLY if 1a actually transitioned the row.
  UPDATE r2_storage_usage SET used_bytes = used_bytes - ?, updated_at = unixepoch()
  WHERE bucket_name = ? AND used_bytes >= ?;
  ```

  Bind: 1a `[object_id]`; 1b `[size_bytes, bucket_name, size_bytes]`. `object_id`/`size_bytes` come from `payload_json` (self-contained).

  Why no double-subtract on the normal path: the step-6 inline batch writes the applied-log fence `subtract_used_bytes:<object_id>` and soft-deletes the row in the **same atomic batch**, so fence-present ⟺ row-already-soft-deleted. The consumer's step-3 pre-batch idempotency `SELECT` therefore routes the normal (committed) case to the **mark-done-only** batch — statements 1a/1b never run. 1a/1b run only when the fence is absent, which (by the same-batch invariant) means the row is still live — exactly the crash-before-commit recovery case, where 1a transitions the row and 1b subtracts. The `deleted_at IS NULL` guard on 1a is the final backstop. Also skipped entirely while the report's claim is non-stale (see Claim-window skip above).
- `add_used_bytes`: `UPDATE r2_storage_usage SET used_bytes = used_bytes + ?, updated_at = unixepoch() WHERE bucket_name = ?`. Bind: `[size_bytes, bucket_name]`. Used only as the corrective for a `subtract_used_bytes` double-apply. No upper guard is needed because adding back cannot underflow; the soft-limit gate still protects future uploads.
- `delete_objects`: payload contains one `object_key` per job. **Multi-key payloads are forbidden**; producers MUST enqueue one job per object key with `idempotency_key = delete_objects:<object_key>`. Statement 1 (after the out-of-batch R2 `bucket.delete()` call): `UPDATE r2_objects SET deleted_at = unixepoch() WHERE object_key = ? AND deleted_at IS NULL`. Bind: `[object_key]`. The R2 `delete()` runs BEFORE the batch and is idempotent on missing keys per the R2 binding docs.
- `release_storage_reservation`: same SQL as the Release Storage Reservation helper, less the applied-log INSERT (the batch supplies it as statement 2).
- `release_class_a_operation` / `release_class_b_operation`: same SQL as the corresponding helper.
- `reconcile_usage`: walks the bucket and compares `bucket.list()` results against `r2_objects`. **MVP behavior is alert-only**: emit `r2_storage_drift_detected{walk_sum, d1_used_bytes, delta}` and surface orphan keys via separate observability events. No counter mutation. Class B operations consumed by `bucket.list()` are reserved upfront via the standard Release/Reserve flow before walking: estimate page count from current bucket size and reserve via the conditional `UPDATE` against `r2_operation_usage.class_b_used`. If the reservation rejects, defer the reconcile run to the next Cron tick.
- `rebuild_from_r2`: used only during rollback (see Rollback Plan), and only while the maintenance toggle gates upload+read routes (so no inflight reservation races the rebuild). **The maintenance toggle does NOT gate the Cron compensation consumer**, so the rebuild must additionally single-flight against every other counter-mutating job: before recomputing, it verifies `SELECT COUNT(*) FROM r2_compensation_jobs WHERE status IN ('pending','running') AND job_type IN ('subtract_used_bytes','add_used_bytes','delete_objects','release_storage_reservation','release_class_a_operation','release_class_b_operation') AND id <> <self>` is `0`; if non-zero it defers to the next tick (lets the queue drain) rather than recomputing against a moving counter. While `rebuild_from_r2` is `running`, the consumer must not claim any other counter-mutating job (gate the claim query on the absence of a running `rebuild_from_r2`/`reconcile_usage`). To close the COUNT-then-recompute window against overlapping Cron ticks (a bucket walk can exceed the 1-minute interval, so Cloudflare may start a second tick before the first returns), the rebuild MUST acquire an exclusive single-flight lock atomically before the COUNT — claim the one-shot job row itself via `UPDATE ... SET status='running' WHERE id=? AND status='pending'` (`changes === 1` wins) and treat that claimed row as the lock; any concurrent tick that fails to claim it defers. The `r2_rebuild_delta_exceeded` safety abort remains the large-delta backstop. Walks the bucket via `bucket.list()` (Class B reserved upfront like `reconcile_usage`; defer to next tick on reservation reject) and reconciles:
  - For each R2 object: UPSERT `r2_objects` by `object_key` (`INSERT ... ON CONFLICT(object_key) DO UPDATE SET deleted_at = NULL, size_bytes = excluded.size_bytes`). Resolve `report_id` from the key prefix; if unresolvable, set `report_id = NULL` **and** enqueue a `reconcile_usage` job `{kind: "orphan_object", object_key}` — same orphan path as Backfill, so a rollback never silently swallows orphans.
  - For each live `r2_objects` row whose `object_key` is absent from R2: soft-delete it (`SET deleted_at = unixepoch()`), since R2 is the source of truth during rebuild.
  - Recompute and set `r2_storage_usage.used_bytes` to `SUM(size_bytes) WHERE deleted_at IS NULL` after the walk.
  - `reserved_bytes` handling: because the maintenance toggle has quiesced inflight uploads (the rollback procedure waits one max request duration before running this job — see Rollback Plan), `reserved_bytes` is reset to `0`. Running this job without quiescence is forbidden (an inflight finalize's `reserved_bytes >= ?` guard would then fail).
  - Safety abort: if the delta between the recomputed `used_bytes` and the prior value exceeds a configured threshold (e.g., 50% of `R2_STORAGE_SOFT_LIMIT_BYTES`), the job aborts without writing and emits `r2_rebuild_delta_exceeded{old, new}` for operator review — guards against a mis-scoped bucket list wiping the counter.

4. Transient failure (statement 1 or 3 failed at D1 / R2 layer):

```sql
UPDATE r2_compensation_jobs
SET status = 'pending',
    next_attempt_at = unixepoch() + ?,
    running_since = NULL,
    updated_at = unixepoch()
WHERE id = ?
```

Bind: `[backoff_seconds, job_id]`. Backoff: `min(60 * 2^attempts, 3600)`.

5. Permanent failure after `R2_COMPENSATION_MAX_ATTEMPTS`:

```sql
UPDATE r2_compensation_jobs
SET status = 'failed', updated_at = unixepoch()
WHERE id = ?
```

Bind: `[job_id]`. Emit `r2_compensation_failed{job_type, idempotency_key, attempts}`.

## Concurrency & Isolation

- D1 writes serialize at the database's primary replica. `db.batch` commits its statements as a single atomic SQL transaction. The reservation flows rely exclusively on **single-statement conditional `UPDATE`s** with the predicate (`used_bytes + reserved_bytes + ? <= ?` or `class_*_used + ? <= ?`) evaluated by D1 within the same statement that performs the write. We do not split this into a `SELECT` followed by an `UPDATE`.
- We rely on D1's primary-write serialization for the single-statement guarantee and on `db.batch` atomicity for multi-statement transactions. Implementations must not assume read-replica consistency.
- `r2_storage_usage` and `r2_operation_usage` singletons are global write hotspots. D1 serialization makes the conditional `UPDATE` correct; throughput is bounded by D1's write rate. If contention becomes measurable, route reservation through a Durable Object.
- The claim mechanism on `reports.cleanup_claimed_at` is the only mutual exclusion between concurrent cleanup runs. TTL of `R2_CLAIM_TTL_SECONDS` makes a crashed claim reclaimable. Successful and aborted cleanups must `NULL` the claim columns immediately; step 6's batch does so via the final statement (`2n+2`) guarded by `cleanup_claim_id = ?`.
- The read flow check (`cleanup_claimed_at IS NULL OR cleanup_claimed_at < now - TTL`) is the only mutual exclusion between concurrent read and cleanup. An entering read during an active claim returns `404 r2_report_gone`. Cache API may soften the UX.

## Retention & Purge

Soft-deleted rows accumulate over time. A scheduled Worker (the compensation-consumer Cron is fine) hard-deletes rows older than `R2_TOMBSTONE_RETENTION_DAYS`, **but skips any row that still has a pending or running compensation job that references it**. The guard joins on the new `report_id` and `object_id` columns on `r2_compensation_jobs` (added in Data Model), so no `payload_json LIKE` parsing is required and no numeric-prefix false positives exist.

```sql
DELETE FROM r2_objects
WHERE deleted_at IS NOT NULL
  AND deleted_at < unixepoch() - (? * 86400)
  AND NOT EXISTS (
    SELECT 1 FROM r2_compensation_jobs
    WHERE status IN ('pending', 'running')
      AND object_id = r2_objects.id
  );

DELETE FROM reports
WHERE deleted_at IS NOT NULL
  AND deleted_at < unixepoch() - (? * 86400)
  AND NOT EXISTS (
    SELECT 1 FROM r2_compensation_jobs
    WHERE status IN ('pending', 'running')
      AND report_id = reports.id
  );
```

Bind order for each statement: `[R2_TOMBSTONE_RETENTION_DAYS]`.

Because compensation jobs embed `object_key`/`size_bytes` in `payload_json`, the consumer does not require the related row to exist after purge. The `NOT EXISTS` guard is defense-in-depth so the operator can rely on "purged rows have no outstanding work".

Timing note: a normally-cleaned object carries a now-redundant pre-enqueued `subtract_used_bytes` job (status `pending`) until the consumer next runs, finds the applied-log fence present, and marks it `done`. The `object_id` guard keeps that row un-purged in the meantime, so purge of a cleanly-deleted row is deferred by up to one claim-TTL + Cron interval. Harmless.

This keeps `(deleted_at, created_at)` index hot and prevents unbounded D1 growth. D1 has its own free-tier quotas; the per-upload cost of bookkeeping (≥ 3 D1 writes per upload, plus reads) must be budgeted alongside the R2 budget. A back-of-envelope check is in the rollout plan.

## Observability

Emit structured events at:

- `r2_reserve_reject{reason: storage|class_a|class_b, headroom_bytes_or_ops}`
- `r2_cleanup_run{reports_deleted, bytes_freed, duration_ms}`
- `r2_compensation_enqueued{job_type, idempotency_key}`
- `r2_compensation_double_apply{idempotency_key}` — emitted on the rare consumer race described in step 3.
- `r2_compensation_failed{job_type, idempotency_key, attempts}`
- `r2_period_rollover{old_period_key, new_period_key, observed_at}`
- `r2_storage_state_error{cause: missing_row|drift, observed_at}`
- `r2_backfill_mismatch{walk_sum, d1_sum}` — backfill verification only.
- `r2_storage_drift_detected{walk_sum, d1_used_bytes, delta}` — `reconcile_usage` consumer.
- `r2_rebuild_delta_exceeded{old, new}` — `rebuild_from_r2` safety abort.
- Periodic snapshot: `r2_state{used_bytes, reserved_bytes, class_a_used, class_b_used, soft_limit_pct}`.

Recommended alert: `soft_limit_pct >= 0.95`.

## Error Responses

| HTTP Status | Error Code                  | Meaning                                                                            |
| ----------- | --------------------------- | ---------------------------------------------------------------------------------- |
| `400`       | `r2_invalid_request`        | `incoming_bytes === 0` or other client-side validation failure.                    |
| `404`       | `r2_report_gone`            | Read against a cleanup-claimed or soft-deleted report.                             |
| `429`       | `r2_storage_limit`          | Storage soft limit after cleanup.                                                  |
| `429`       | `r2_write_limit`            | Class A monthly cap; also returned when cleanup itself cannot reserve Class A.     |
| `429`       | `r2_read_limit`             | Class B monthly cap.                                                               |
| `500`       | `r2_internal_error`         | Non-transient D1 error or unknown error type.                                      |
| `503`       | `r2_storage_state_error`    | Singleton row missing or drift detected; reconcile pending.                        |
| `503`       | `r2_busy`                   | Transient D1 error (busy/timeout/locked) or network error. Set `Retry-After: 1`.   |
| `503`       | `r2_backfill_in_progress`   | Upload AND read routes return this while the maintenance toggle is on.             |

## Access Control Requirement

All R2 access must go through the Worker.

Do not enable public bucket access for these report objects. Do not run S3/admin scripts that upload, delete, or read objects without updating D1 bookkeeping. Any bypass can make D1 counters diverge from actual R2 billing.

Note on screenshot deduplication: MVP assumes no deduplication. If a future feature shares screenshot objects across reports, introduce a refcount on `r2_objects` (or a separate join table) before enabling that sharing — otherwise cleanup of one report will delete a still-referenced object.

## Rollback Plan

If a bug is detected after the gate is wrapped in steps 5–7 of the rollout plan:

1. Disable the gate via a feature flag (uploads/reads proceed without bookkeeping).
2. Once a fix is ready, re-enable the maintenance toggle (upload AND read routes return `503 r2_backfill_in_progress`).
3. **Quiesce**: wait one maximum request duration (Workers Paid CPU ceiling, up to `5min`) after the toggle flips so any inflight upload finalize commits or fails. Only then is it safe to reset `reserved_bytes`.
4. Enqueue a one-shot `rebuild_from_r2` compensation job (semantics defined in the Compensation Job Consumer playbook): it UPSERTs `r2_objects` from R2 reality, soft-deletes D1 rows absent from R2, queues `reconcile_usage` for unresolved orphans, resets `used_bytes` to the live sum, resets `reserved_bytes` to `0`, and aborts on a delta exceeding the safety threshold. Distinct from `reconcile_usage` (alert-only in MVP).
5. After verify-equality between `r2_storage_usage.used_bytes` and `SUM(r2_objects.size_bytes WHERE deleted_at IS NULL)` passes (and `r2_rebuild_delta_exceeded` was not emitted), disable the maintenance toggle and re-enable the gate.

If the rollback can wait for the next scheduled deployment, prefer that path — the maintenance toggle is identical to the backfill path and reuses the same mechanisms.

Schema migration rollback: the migration only adds tables and columns; reverting is performed by `DROP TABLE` for the new tables and `ALTER TABLE` to remove the new `reports` columns. Reverting is documented as a manual operator step gated behind explicit approval.

## Testing Plan

Add unit tests with mock D1 and mock R2:

- Storage reservation succeeds when under `8 GiB`.
- Storage reservation fails when over `8 GiB`.
- Cleanup deletes oldest reports first and then reservation succeeds.
- Cleanup stops at batch limit.
- Cleanup does not double-subtract when two requests claim the same old report.
- Upload is rejected before R2 `put` when cleanup cannot free enough space.
- Class A limit rejects before R2 `put`.
- Class B limit rejects before R2 `get`.
- R2 partial upload failure deletes already-written objects and releases storage reservation.
- D1 finalize failure after R2 upload creates compensation jobs.
- D1 finalize batch atomicity: a forced failure mid-N statements rolls back the entire batch.
- Missing `r2_storage_usage` row at upload time returns `503 r2_storage_state_error` (via the preflight SELECT, not via a TOCTOU follow-up).
- Reservation with `incoming_bytes = 0` is rejected with `400 r2_invalid_request`.
- A cleanup that crashes after claim is reclaimable after `R2_CLAIM_TTL_SECONDS`.
- Cleanup step 6 batch: a racing runner's per-object UPDATEs return 0; it never stamps its `cleanup_run_id`; its subquery (filtered on `cleanup_run_id`) sums to 0; its aggregate subtract is a no-op — even when both runners share the same whole-second `now`.
- Cleanup step 6 + pre-commit insurance: if the runner crashes after the pre-enqueue but before step 5, the compensation consumer applies the subtract; if the inline batch committed, the consumer's INSERT into `r2_compensation_applied` returns `changes === 0` and no second subtract is applied.
- Cleanup crash AFTER R2 delete (step 5) but BEFORE step-6 commit: the `r2_objects` row is still live and the fence absent; after the claim goes stale, the consumer's `subtract_used_bytes` job runs statements 1a+1b, soft-deleting the row AND subtracting `used_bytes`, restoring `used_bytes == SUM(size_bytes WHERE deleted_at IS NULL)` with no orphan live row.
- `claim_id` uniqueness: two independent concurrent cleanup runs generate distinct `crypto.randomUUID()` `claim_id`s; a run's step-6 subquery (filtered on `cleanup_run_id`) never sums the other run's rows, and the cap-failure release scoped to `cleanup_claim_id = ?` never releases the other run's claims.
- `rebuild_from_r2` single-flight: if a counter-mutating compensation job is `pending`/`running`, the rebuild defers instead of recomputing against a moving `used_bytes`.
- Cleanup step n+2 guard: a runner that lost its claim sees `cleanup_claim_id = ?` predicate fail; per-object and aggregate statements still committed correctly.
- Read flow returns `404 r2_report_gone` when a concurrent cleanup has claimed the report.
- Read flow upfront reservation: if the upfront reservation fails, no R2 `get` is issued.
- Read flow abort (consumed-on-attempt): a failure on `get` #2 of 3 aborts and refunds exactly `1` (for the never-attempted `get` #3); the failed `get` #2 stays consumed and is NOT refunded. Boundary: failure on `get` #1 of 3 refunds `2`; failure on `get` #3 of 3 refunds `0`.
- Period-boundary clock skew: a request that starts at `23:59:59` and finalizes at `00:00:01` uses the same `period_key` for reservation and finalize.
- Period rollover with `BILLING_PERIOD_START_DAY = 31` correctly clamps to the last day of February.
- Period derivation loop: terminates in at most 2 iterations for all start days `1..31` and all valid request dates.
- Compensation pre-batch SELECT: when the applied-log row exists, the consumer constructs the mark-done-only batch and does not re-apply the mutation.
- Compensation race-double-apply: a forced race where two writers both see "not applied" emits `r2_compensation_double_apply`; for `subtract_used_bytes` the corrective is an `add_used_bytes` job (same `size_bytes`), and after the corrective runs, `used_bytes` is restored to the correct value (never `reserved_bytes`).
- Compensation claim-window skip: a `subtract_used_bytes` job whose `report_id` has a non-stale `cleanup_claimed_at` is deferred (left `pending`, `next_attempt_at` bumped) and not applied while the claim-holder is authoritative.
- Cleanup step 7 pre-enqueue failure: if the insurance INSERT fails, the report's claim is released and no R2 `delete` is issued.
- Cleanup step 4 Class A cap failure: every claim taken in step 2 is released before surfacing `429 r2_write_limit`, so a concurrent read does not see a false `404 r2_report_gone`.
- Release op period_key binding: a `release_class_b_operation` queued in period N (payload `period_key = N`) decrements period N's counter even when the consumer runs in period N+1.
- `rebuild_from_r2` end-to-end: UPSERTs `r2_objects` from a populated bucket, soft-deletes D1 rows absent from R2, queues `reconcile_usage` for orphan keys, resets `used_bytes` to the live sum and `reserved_bytes` to `0`; a delta over the safety threshold emits `r2_rebuild_delta_exceeded` and writes nothing.
- `reconcile_usage` Class B reservation reject: when the upfront `bucket.list()` Class B reservation fails, the reconcile run defers to the next Cron tick without walking.
- Compensation `delete_objects` is enqueued one-per-object; multi-key payload validation rejects malformed producers.
- Two consumers claim the same job after stale-running TTL: only one wins the claim UPDATE.
- Cleanup resume: a report whose `r2_objects` are partially soft-deleted by a previous failed cleanup completes correctly on the next run.
- Concurrent reservation: N concurrent uploads requesting `M` bytes against a budget of `K` succeed for exactly `floor(K / M)` of them.
- Backfill: from a populated bucket and empty D1, produces `walk_sum_bytes === d1_sum === r2_storage_usage.used_bytes`.
- Backfill resume: simulate a crash mid-walk; on restart, the walker resumes from `backfill_state.cursor`, `walk_sum_bytes` is restored, and no re-walked object double-counts (INSERT returns `changes === 0`, walk-sum is not incremented).
- Backfill verification: a synthetic mismatch between walk-sum and D1 SUM emits `r2_backfill_mismatch` and aborts; verify ordering — `used_bytes` is NOT written until after verification passes.
- Backfill gates reads: a read during backfill returns `503 r2_backfill_in_progress`.
- Tombstone purge vs pending compensation job: a row with a pending `subtract_used_bytes` job (matched by `object_id` column, not LIKE) is not purged; same for reports matched by `report_id`. After the job moves to `done`, the next purge run hard-deletes the row.
- Tombstone purge with sibling IDs `1` and `10` both with pending jobs: only the matching IDs are protected (no LIKE false positive).
- `r2_busy` path: a simulated D1 transient error (`busy`/`timeout`/`locked` message) surfaces as `503 r2_busy` with `Retry-After`. Non-transient D1 errors surface as `500 r2_internal_error`.
- `actual_bytes_total` invariant: any code path attempting to write a value not equal to `incoming_bytes` is rejected at the helper boundary.
- Inline release helper double-call: a request that attempts to release the same `incoming_bytes` twice with the same `idempotency_key` sees the second call's pre-batch SELECT return present and short-circuits to a no-op (the second batch is not constructed).

## Rollout Plan

1. Apply the D1 schema migration (all new tables + indexes + UNIQUE constraints + `reports` columns).
2. Seed singleton aggregate rows.
3. Enable the maintenance toggle and run Backfill. Verify equality before writing `used_bytes`; abort rollout on mismatch.
4. Add helper functions for period-key derivation, storage reservation, operation reservation, cleanup claim, "Release Storage Reservation", "Release Class A / Class B Operation" (all with mandatory `idempotency_key` parameter), and compensation job creation. Pin `stmt.run()` and document bind order per the SQL statements above.
5. Wrap report upload with storage and Class A preflight (including the state-error preflight SELECT).
6. Add oldest-first cleanup with pre-commit compensation insurance and the single-batch per-report commit.
7. Wrap report fetch and screenshot fetch with the state-error preflight, the cleanup-claim read guard, and Class B preflight.
8. Deploy the compensation consumer Cron Trigger and the tombstone-purge job (both Workers Paid).
9. Add observability events and a dashboard / alert.
10. Add tests for success, limit, cleanup, compensation, concurrency, period rollover, backfill, retention, state-error, error-classification, and abort paths.
11. Document the current D1 op cost per upload/read against the D1 free-tier daily limits as a back-of-envelope budget check. Enumerate the recurring per-request D1 ops explicitly: the state-error preflight `SELECT 1` (every upload and read), the reservation `UPDATE`(s), the finalize `db.batch` (≥ 3 writes), and the 2-round-trip cost (pre-batch `SELECT` + batch) of each inline release-helper call on abort paths.
12. Re-verify the Cloudflare Constraints numbers against live docs as of the deployment date; treat any deviation as a Critical follow-up.

## Decisions

These were open during design and are now decided for the first release. Each records the choice, the rationale, and the revisit trigger.

### D-1: Billing period — calendar month (decided)

Use calendar-month counters (`BILLING_PERIOD_START_DAY = 1`, `period_key = YYYY-MM`). The transition-month risk (counter resets on the 1st while Cloudflare billing may roll mid-month, allowing up to ~1.5× ops that month) is absorbed by the existing safety caps (`R2_CLASS_A_MONTHLY_LIMIT = 900000` / `R2_CLASS_B_MONTHLY_LIMIT = 9000000`, ~10% below the real `1M` / `10M` limits). **Revisit** if production op usage approaches the caps in transition months; then switch `BILLING_PERIOD_START_DAY` to the account's actual billing-cycle start day.

### D-2: Failed R2 writes stay conservative (decided)

Do **not** release operation reservations on R2 `put` failure. Cloudflare bills the operation on attempt, so refunding would drive the counter **below** real billing and let usage exceed the free tier undetected — directly defeating the gate. This is consistent with the "Operation Consumption Convention" (consumed on attempt). Reads still refund only **un-attempted** gets, which is consistent (those operations never reached R2). **Revisit** only if exactness becomes more valuable than the safety margin.

### D-3: Cleanup runs inline for MVP; background cleanup is a fast-follow (decided)

MVP cleanup runs inline during upload when a storage reservation fails. Because the compensation-consumer and tombstone-purge Cron already exist, a background oldest-first cleanup pass can later be folded into that same Cron at low cost to remove the upload-latency hit and to free space even when traffic is idle. Start inline-only, observe upload latency and the cleanup-trigger rate, then add the background pass. **Revisit** after the first usage-pattern data; the escape hatch is already noted in Cleanup Flow step 11.

### D-4: Report pinning deferred to a follow-up; risk documented (decided)

`pinned_at` stays a reserved nullable column; MVP cleanup ignores it. Oldest-first cleanup may therefore evict reports a user considers important — an accepted MVP risk. The follow-up that introduces pinning MUST also cap total pinned capacity (e.g., pinned bytes ≤ 50% of `R2_STORAGE_SOFT_LIMIT_BYTES`) so pinning cannot starve cleanup and deadlock the soft limit. **Revisit** when a user-facing "keep this report" requirement lands.

### D-5: Keep the `r2_storage_usage` single row in D1; no Durable Object yet (decided)

D1's per-database write serialization already makes the conditional `UPDATE` correct. Introducing a Durable Object to own the counter is a speculative optimization without a measured contention problem (avoid over-design). The escape hatch is documented in Data Model and Concurrency & Isolation. **Revisit** when observed D1 write contention on the singleton row is measurable under real load.

### D-6: Single-tenant, single-bucket (decided)

The deployment is single-tenant and single-bucket. No per-tenant quota table, no multi-bucket support. Every `WHERE bucket_name = ?` site and the singleton `r2_storage_usage` row encode this assumption. **Revisit** only if the product adds multi-tenant report storage; that is a separate design (per-tenant fairness, quota tables, and a review of every `bucket_name` site).

### D-7: `reconcile_usage` stays alert-only; `rebuild_from_r2` is the only auto-mutator (decided)

`reconcile_usage` emits `r2_storage_drift_detected` / orphan events and never mutates counters. Auto-overwriting `used_bytes` on every drift detection risks a reconcile bug destroying a correct counter, and drift should be rare. The only auto-mutating reconciliation is `rebuild_from_r2`, restricted to rollback and guarded by single-flight + the `r2_rebuild_delta_exceeded` safety abort. **Revisit** once enough operational data exists to trust a bounded auto-correct path.
