/* eslint-disable max-classes-per-file */
// Concurrency model (X-5d): run() applies each statement to completion before the next; JS await already serializes, so a contended conditional UPDATE has a single deterministic winner — no interleaving primitive needed.

interface InstallRecord {
  install_id: string;
  install_secret_hash: string;
  uninstall_token_hash: string | null;
  display_name: string | null;
  extension_id: string;
  client_registration_id: string | null;
  slot_no: number | null;
  install_label: string | null;
  created_at: number;
  revoked_at: number | null;
  last_used_at: number | null;
}

interface ReportRecord {
  report_id: string;
  install_id: string;
  client_upload_id: string;
  token_hash: string;
  packet_key: string;
  report_key: string;
  screenshot_key: string | null;
  schema_version: number;
  screenshot_content_type: string | null;
  screenshot_byte_length: number | null;
  project_name: string | null;
  environment: string | null;
  page_url: string | null;
  status: 'pending' | 'active' | 'failed';
  created_at: number;
  expires_at: number;
  revoked_at: number | null;
  payload_hash: string;
  screenshot_hash: string | null;
  deleted_at: number | null;
  cleanup_claimed_at: number | null;
  cleanup_claim_id: string | null;
  pinned_at: number | null;
}

interface StoredObject {
  bytes: ArrayBuffer;
  contentType: string;
}

export function d1Result(changes = 0): D1Result<unknown> {
  return {
    success: true,
    meta: {
      changed_db: false,
      changes,
      duration: 0,
      last_row_id: 0,
      rows_read: 0,
      rows_written: changes,
      size_after: 0,
    },
    results: [],
  } as unknown as D1Result<unknown>;
}

function normalizedQuery(query: string): string {
  return query.replace(/\s+/g, ' ');
}

export class MockStatement {
  private values: unknown[] = [];

  constructor(
    private readonly db: MockD1,
    private readonly query: string,
  ) {}

  bind(...values: unknown[]) {
    this.values = values;

    return this;
  }

  async first<T>(): Promise<T | null> {
    return this.db.first<T>(this.query, this.values);
  }

  async run(): Promise<D1Result<unknown>> {
    return this.db.run(this.query, this.values);
  }

  async all<T>(): Promise<{ results: T[] }> {
    // Delegate to the db's all dispatcher so branches live in one place.
    // Uses existing this.query and this.values fields — no constructor change needed.
    return this.db.all<T>(this.query, this.values);
  }
}

export class MockD1 {
  readonly installs = new Map<string, InstallRecord>();

  readonly registrationAttempts = new Map<string, number>();

  readonly nonces = new Set<string>();

  readonly reports = new Map<string, ReportRecord>();

  readonly storageUsage = new Map<
    string,
    {
      bucket_name: string;
      used_bytes: number;
      reserved_bytes: number;
      updated_at: number;
    }
  >();

  readonly operationUsage = new Map<
    string,
    { period_key: string; class_a_used: number; class_b_used: number; updated_at: number }
  >();

  readonly compApplied = new Set<string>();

  readonly r2Objects: Array<{
    id: number;
    report_id: string | null;
    object_key: string;
    size_bytes: number;
    object_role: string;
    cleanup_run_id: string | null;
    created_at: number;
    deleted_at: number | null;
  }> = [];

  readonly compJobs: Array<{
    id: number;
    idempotency_key: string;
    job_type: string;
    report_id: string | null;
    object_id: number | null;
    payload_json: string;
    status: 'pending' | 'running' | 'done' | 'failed';
    attempts: number;
    next_attempt_at: number;
    running_since: number | null;
    created_at: number;
    updated_at: number;
  }> = [];

  // ── backfill_state store (Plan F) ──────────────────────────────────
  backfillState: {
    cursor: string | null;
    last_key: string | null;
    walk_sum_bytes: number;
    walk_object_count: number;
    status: 'pending' | 'running' | 'done';
    updated_at: number;
  } | null = null;

  seedBackfillState(s: {
    cursor: string | null;
    walk_sum_bytes: number;
    walk_object_count: number;
    status: 'pending' | 'running' | 'done';
  }): void {
    this.backfillState = {
      cursor: s.cursor,
      last_key: null,
      walk_sum_bytes: s.walk_sum_bytes,
      walk_object_count: s.walk_object_count,
      status: s.status,
      updated_at: 0,
    };
  }

  private nextObjectId = 1;

  private nextCompJobId = 1;

  seedStorageUsage(bucket: string, used: number, reserved: number): void {
    this.storageUsage.set(bucket, {
      bucket_name: bucket,
      used_bytes: used,
      reserved_bytes: reserved,
      updated_at: 0,
    });
  }

  getStorageUsage(bucket: string) {
    const row = this.storageUsage.get(bucket);

    return row ? { ...row } : null;
  }

  seedObject(o: {
    id: number;
    report_id: string | null;
    deleted_at: number | null;
    object_key?: string;
    size_bytes?: number;
    cleanup_run_id?: string | null;
  }): void {
    this.r2Objects.push({
      id: o.id,
      report_id: o.report_id,
      object_key: o.object_key ?? `key-${o.id}`,
      size_bytes: o.size_bytes ?? 1,
      object_role: 'packet',
      cleanup_run_id: o.cleanup_run_id ?? null,
      created_at: 0,
      deleted_at: o.deleted_at,
    });

    if (o.id >= this.nextObjectId) this.nextObjectId = o.id + 1;
  }

  seedCompJob(j: {
    idempotency_key: string;
    job_type: string;
    report_id?: string | null;
    object_id?: number | null;
    status?: 'pending' | 'running' | 'done' | 'failed';
    next_attempt_at_override?: number;
    running_since_override?: number;
    payload_json_override?: string;
    attempts_override?: number;
  }): void {
    const id = this.nextCompJobId;

    this.nextCompJobId += 1;

    this.compJobs.push({
      id,
      idempotency_key: j.idempotency_key,
      job_type: j.job_type,
      report_id: j.report_id ?? null,
      object_id: j.object_id ?? null,
      payload_json: j.payload_json_override ?? '{}',
      status: j.status ?? 'pending',
      attempts: j.attempts_override ?? 0,
      next_attempt_at: j.next_attempt_at_override ?? 0,
      running_since: j.running_since_override ?? null,
      created_at: 0,
      updated_at: 0,
    });
  }

  seedReport(r: { report_id: string; cleanup_claimed_at: number | null }): void {
    const nowMs = Date.now();

    this.reports.set(r.report_id, {
      report_id: r.report_id,
      install_id: 'test-install',
      client_upload_id: `cuid-${r.report_id}`,
      token_hash: 'hash',
      packet_key: `reports/${r.report_id}/packet.json`,
      report_key: `reports/${r.report_id}/report.json`,
      screenshot_key: null,
      schema_version: 1,
      screenshot_content_type: null,
      screenshot_byte_length: null,
      project_name: null,
      environment: null,
      page_url: null,
      status: 'active',
      created_at: nowMs,
      expires_at: nowMs + 86400000,
      revoked_at: null,
      payload_hash: 'ph',
      screenshot_hash: null,
      deleted_at: null,
      cleanup_claimed_at: r.cleanup_claimed_at,
      cleanup_claim_id: r.cleanup_claimed_at != null ? 'claim-id' : null,
      pinned_at: null,
    });
  }

  private batchShouldFail = false;

  /** Causes the next db.batch() call to throw, simulating a D1 transient error. */
  failNextBatch(): void {
    this.batchShouldFail = true;
  }

  async batch(statements: MockStatement[]): Promise<D1Result<unknown>[]> {
    if (this.batchShouldFail) {
      this.batchShouldFail = false;
      throw new Error('MockD1: simulated batch failure');
    }

    const snap = this.snapshot();

    try {
      const out: D1Result<unknown>[] = [];

      for (let i = 0; i < statements.length; i += 1) {
        // eslint-disable-next-line no-await-in-loop
        out.push(await statements[i].run());
      }

      return out;
    } catch (err) {
      this.restore(snap);

      throw err;
    }
  }

  async all<T>(query: string, values: unknown[]): Promise<{ results: T[] }> {
    // NOTE: normalizedQuery() / query.replace(/\s+/g, ' ').trim() only collapses
    // whitespace — it does NOT lowercase. All includes() checks below must use the
    // EXACT case from the SQL strings in cleanup.ts (uppercase SQL keywords).
    const normalized = query.replace(/\s+/g, ' ').trim();

    // ── Cleanup candidate SELECT ─────────────────────────────────────────────
    // Matches: SELECT report_id FROM reports WHERE deleted_at IS NULL AND
    //   status = 'active' AND
    //   (cleanup_claimed_at IS NULL OR cleanup_claimed_at < unixepoch() - ?)
    //   ORDER BY created_at ASC LIMIT ?
    // Bind order: [claimTtlSeconds, batchLimit]
    if (
      normalized.includes('SELECT report_id FROM reports') &&
      normalized.includes('deleted_at IS NULL') &&
      normalized.includes("status = 'active'") &&
      normalized.includes('cleanup_claimed_at')
    ) {
      const claimTtlSeconds = Number(values[0]);
      const batchLimit = Number(values[1]);
      const nowSec = Math.floor(Date.now() / 1000);
      const candidates: Array<{ report_id: string }> = [];

      // Collect matching active reports only, oldest created_at first.
      const sorted = Array.from(this.reports.values()).sort(
        (a, b) => a.created_at - b.created_at,
      );

      for (let i = 0; i < sorted.length; i += 1) {
        const r = sorted[i];

        if (r.deleted_at == null && r.status === 'active') {
          const claimedRecently =
            r.cleanup_claimed_at != null &&
            r.cleanup_claimed_at >= nowSec - claimTtlSeconds;

          if (!claimedRecently) {
            candidates.push({ report_id: r.report_id });
          }
        }

        if (candidates.length >= batchLimit) break;
      }

      return { results: candidates as T[] };
    }

    // ── Load live objects for a report ──────────────────────────────────────
    // Matches: SELECT id, object_key, size_bytes FROM r2_objects
    //   WHERE report_id = ? AND deleted_at IS NULL
    // Bind order: [reportId]
    if (
      normalized.includes('SELECT') &&
      normalized.includes('FROM r2_objects') &&
      normalized.includes('report_id = ?') &&
      normalized.includes('deleted_at IS NULL')
    ) {
      const reportId = String(values[0]);
      const rows = this.r2Objects
        .filter((o) => o.report_id === reportId && o.deleted_at == null)
        .map((o) => ({ id: o.id, object_key: o.object_key, size_bytes: o.size_bytes }));

      return { results: rows as T[] };
    }

    // ── Claimable-jobs SELECT (E1 consumer) ──────────────────────────────────
    // Matches: SELECT … FROM r2_compensation_jobs
    //   WHERE (status = 'pending' AND next_attempt_at <= unixepoch())
    //      OR (status = 'running' AND running_since < unixepoch() - ?)
    // Bind order: [compensationRunningTtlSec, batchSize]
    if (
      normalized.includes('FROM r2_compensation_jobs') &&
      normalized.includes("status = 'pending' AND next_attempt_at <= unixepoch()") &&
      normalized.includes("status = 'running' AND running_since < unixepoch() - ?")
    ) {
      const ttl = Number(values[0]);
      const limit = Number(values[1]);
      const nowSec = Math.floor(Date.now() / 1000);

      const results = this.compJobs
        .filter((j) => {
          const isPendingDue = j.status === 'pending' && j.next_attempt_at <= nowSec;
          const isStaleRunning =
            j.status === 'running' &&
            j.running_since != null &&
            j.running_since < nowSec - ttl;

          return isPendingDue || isStaleRunning;
        })
        .sort((a, b) => a.created_at - b.created_at)
        .slice(0, limit)
        .map((j) => ({ ...j }));

      // Return shape matches Plan D's all() contract: { results: T[] } only.
      // The consumer reads (await stmt.all<T>()).results — no success/meta wrapper needed.
      return { results } as { results: T[] };
    }

    // ── Plan F: live r2_objects SELECT (rebuild soft-delete scan) ─────
    // Matches: SELECT id, object_key, size_bytes FROM r2_objects WHERE deleted_at IS NULL
    // Guard: must NOT match Plan D's cleanup-load branch which also uses
    //   FROM r2_objects WHERE ... deleted_at IS NULL but includes 'report_id = ?'.
    if (
      normalized.includes('FROM r2_objects') &&
      normalized.includes('deleted_at IS NULL') &&
      normalized.includes('SELECT id, object_key') &&
      !normalized.includes('report_id = ?')
    ) {
      const results = this.r2Objects
        .filter((o) => o.deleted_at == null)
        .map((o) => ({ id: o.id, object_key: o.object_key, size_bytes: o.size_bytes }));

      return {
        results,
        success: true,
        meta: { ...d1Result(0).meta, changes: 0 },
      } as unknown as { results: T[] };
    }

    // Default: unrecognised query — return empty (safe for unexpected calls).
    return { results: [] };
  }

  private snapshot() {
    return {
      storageUsage: new Map(Array.from(this.storageUsage, ([k, v]) => [k, { ...v }])),
      operationUsage: new Map(Array.from(this.operationUsage, ([k, v]) => [k, { ...v }])),
      compApplied: new Set(this.compApplied),
      r2Objects: this.r2Objects.map((o) => ({ ...o })),
      nextObjectId: this.nextObjectId,
      nextCompJobId: this.nextCompJobId,
      compJobs: this.compJobs.map((j) => ({ ...j })),
      reports: new Map(Array.from(this.reports, ([k, v]) => [k, { ...v }])),
      backfillState: this.backfillState ? { ...this.backfillState } : null,
    };
  }

  private restore(snap: ReturnType<MockD1['snapshot']>) {
    this.storageUsage.clear();
    snap.storageUsage.forEach((v, k) => this.storageUsage.set(k, v));
    this.operationUsage.clear();
    snap.operationUsage.forEach((v, k) => this.operationUsage.set(k, v));
    this.compApplied.clear();
    snap.compApplied.forEach((v) => this.compApplied.add(v));
    this.r2Objects.length = 0;
    snap.r2Objects.forEach((o) => this.r2Objects.push(o));
    this.nextObjectId = snap.nextObjectId;
    this.nextCompJobId = snap.nextCompJobId;
    this.batchShouldFail = false;
    this.compJobs.length = 0;
    snap.compJobs.forEach((j) => this.compJobs.push(j));
    this.reports.clear();
    snap.reports.forEach((v, k) => this.reports.set(k, v));
    this.backfillState = snap.backfillState ? { ...snap.backfillState } : null;
  }

  prepare(query: string): MockStatement {
    return new MockStatement(this, query);
  }

  async first<T>(query: string, values: unknown[]): Promise<T | null> {
    const normalized = normalizedQuery(query);

    if (normalized.includes('FROM installs WHERE client_registration_id = ?')) {
      const install = Array.from(this.installs.values()).find(
        (item) => item.client_registration_id === values[0],
      );

      return (install ? { ...install } : null) as T | null;
    }

    if (normalized.includes('FROM installs WHERE install_id = ?')) {
      const install = this.installs.get(String(values[0]));

      return (install ? { ...install } : null) as T | null;
    }

    if (normalized.includes('FROM registration_attempts')) {
      const key = `${values[0]}:${values[1]}`;
      const count = this.registrationAttempts.get(key);

      return (count == null ? null : { count }) as T | null;
    }

    if (
      normalized.includes('FROM reports') &&
      normalized.includes('client_upload_id = ?')
    ) {
      const found = Array.from(this.reports.values()).find(
        (report) =>
          report.install_id === values[0] && report.client_upload_id === values[1],
      );

      return (found ? { ...found } : null) as T | null;
    }

    if (normalized.includes('SELECT * FROM reports WHERE report_id = ? AND status = ?')) {
      const report = this.reports.get(String(values[0]));

      if (!report || report.status !== values[1]) return null;

      return { ...report } as T;
    }

    if (normalized.includes('SELECT 1 FROM r2_storage_usage WHERE bucket_name = ?')) {
      return (this.storageUsage.has(String(values[0])) ? { 1: 1 } : null) as T | null;
    }

    // ── Cleanup: read current used_bytes for stop-when-target logic ──────────
    // SQL: SELECT used_bytes FROM r2_storage_usage WHERE bucket_name = ?
    // Bind order: [bucketName]
    if (
      normalized.includes('SELECT used_bytes FROM r2_storage_usage') &&
      normalized.includes('WHERE bucket_name = ?')
    ) {
      const row = this.storageUsage.get(String(values[0]));

      return (row ? { used_bytes: row.used_bytes } : null) as T | null;
    }

    if (
      normalized.includes('FROM r2_compensation_applied') &&
      normalized.includes('idempotency_key = ?')
    ) {
      return (this.compApplied.has(String(values[0])) ? { 1: 1 } : null) as T | null;
    }

    if (
      normalized.includes('FROM reports') &&
      normalized.includes('deleted_at IS NULL') &&
      normalized.includes('cleanup_claimed_at')
    ) {
      const r = this.reports.get(String(values[0]));
      const ttl = Number(values[1]);
      const nowSec = Math.floor(Date.now() / 1000);

      if (!r || r.deleted_at != null) return null as T | null;

      const claimed =
        r.cleanup_claimed_at != null && r.cleanup_claimed_at >= nowSec - ttl;

      return (claimed ? null : { report_id: r.report_id }) as T | null;
    }

    // Claim-window-skip SELECT (E1): SELECT 1 FROM reports WHERE report_id = ? AND cleanup_claimed_at IS NOT NULL AND cleanup_claimed_at >= unixepoch() - ?
    if (
      normalized.includes('FROM reports') &&
      normalized.includes('cleanup_claimed_at IS NOT NULL') &&
      normalized.includes('cleanup_claimed_at >= unixepoch() - ?')
    ) {
      const reportId = String(values[0]);
      const ttl = Number(values[1]);
      const nowSec = Math.floor(Date.now() / 1000);
      const r = this.reports.get(reportId);

      if (!r) return null as T | null;

      const active = r.cleanup_claimed_at != null && r.cleanup_claimed_at >= nowSec - ttl;

      return (active ? { 1: 1 } : null) as T | null;
    }

    // ── Plan F: backfill_state SELECT ────────────────────────────────
    // Matches: SELECT ... FROM backfill_state WHERE id = 1
    if (normalized.includes('FROM backfill_state') && normalized.includes('id = 1')) {
      if (!this.backfillState) return null as T | null;

      // isBackfillInProgress check: SELECT ... WHERE id = 1 AND status IN ('running', 'pending')
      if (normalized.includes("AND status IN ('running', 'pending')")) {
        const inProgress =
          this.backfillState.status === 'running' ||
          this.backfillState.status === 'pending';

        return (inProgress ? { status: this.backfillState.status } : null) as T | null;
      }

      // Legacy single-status check (kept for backward compatibility)
      if (normalized.includes("AND status = 'running'")) {
        return (
          this.backfillState.status === 'running' ? { status: 'running' } : null
        ) as T | null;
      }

      return { ...this.backfillState } as unknown as T | null;
    }

    // ── Plan F: SUM(size_bytes), COUNT(*) SELECT (resume recompute + verify) ─
    // Matches: SELECT SUM(size_bytes) AS total, COUNT(*) AS cnt FROM r2_objects WHERE deleted_at IS NULL
    // Used by: runBackfill resume (recompute walkSum/walkCount from D1) and verify-then-write check.
    // Guard: must include COUNT(*) to avoid ambiguous overlap with any future SUM-only query.
    if (
      normalized.includes('SUM(size_bytes)') &&
      normalized.includes('COUNT(*)') &&
      normalized.includes('FROM r2_objects') &&
      normalized.includes('deleted_at IS NULL')
    ) {
      const liveObjects = this.r2Objects.filter((o) => o.deleted_at == null);
      const total = liveObjects.reduce((acc, o) => acc + o.size_bytes, 0);
      const cnt = liveObjects.length;

      return { total, cnt } as unknown as T | null;
    }

    // ── Plan F: single-flight COUNT SELECT ───────────────────────────
    // Matches: SELECT COUNT(*) AS cnt FROM r2_compensation_jobs WHERE status IN ('pending','running') AND job_type IN (...) AND id <> ?
    if (
      normalized.includes('SELECT COUNT(*) AS cnt FROM r2_compensation_jobs') &&
      normalized.includes("status IN ('pending','running')") &&
      normalized.includes('id <> ?')
    ) {
      const selfId = Number(values[0]);
      const counterMutatingTypes = new Set([
        'subtract_used_bytes',
        'add_used_bytes',
        'delete_objects',
        'release_storage_reservation',
        'release_class_a_operation',
        'release_class_b_operation',
      ]);

      const cnt = this.compJobs.filter(
        (j) =>
          (j.status === 'pending' || j.status === 'running') &&
          counterMutatingTypes.has(j.job_type) &&
          j.id !== selfId,
      ).length;

      return { cnt } as unknown as T | null;
    }

    return null;
  }

  private hasActiveSlot(slotNo: number): boolean {
    return Array.from(this.installs.values()).some(
      (install) => install.revoked_at == null && install.slot_no === slotNo,
    );
  }

  async run(query: string, values: unknown[]): Promise<D1Result<unknown>> {
    const normalized = normalizedQuery(query);

    if (normalized.includes('INSERT INTO registration_attempts')) {
      const key = `${values[0]}:${values[1]}`;
      const current = this.registrationAttempts.get(key) || 0;

      this.registrationAttempts.set(key, current + 1);

      return d1Result(1);
    }

    if (normalized.includes('DELETE FROM registration_attempts')) {
      const cutoff = Number(values[0]);

      this.registrationAttempts.forEach((_count, key) => {
        const windowStart = Number(key.split(':')[1]);

        if (windowStart < cutoff) this.registrationAttempts.delete(key);
      });

      return d1Result(0);
    }

    if (normalized.includes('INSERT INTO installs')) {
      const [
        storedInstallId,
        installSecretHash,
        uninstallTokenHash,
        displayName,
        extensionId,
        clientRegistrationId,
        slotNo,
        installLabel,
        createdAt,
        lastUsedAt,
      ] = values;

      if (this.installs.has(String(storedInstallId))) {
        throw new Error('UNIQUE constraint failed: installs.install_id');
      }

      if (
        Array.from(this.installs.values()).some(
          (install) => install.client_registration_id === clientRegistrationId,
        )
      ) {
        throw new Error('UNIQUE constraint failed: installs.client_registration_id');
      }

      if (this.hasActiveSlot(Number(slotNo))) {
        throw new Error('UNIQUE constraint failed: installs.slot_no');
      }

      this.installs.set(String(storedInstallId), {
        install_id: String(storedInstallId),
        install_secret_hash: String(installSecretHash),
        uninstall_token_hash: String(uninstallTokenHash),
        display_name: String(displayName),
        extension_id: String(extensionId),
        client_registration_id: String(clientRegistrationId),
        slot_no: Number(slotNo),
        install_label: installLabel ? String(installLabel) : null,
        created_at: Number(createdAt),
        revoked_at: null,
        last_used_at: Number(lastUsedAt),
      });

      return d1Result(1);
    }

    if (normalized.includes('INSERT') && normalized.includes('upload_nonces')) {
      const key = `${values[0]}:${values[1]}`;

      if (this.nonces.has(key)) return d1Result(0);

      this.nonces.add(key);

      return d1Result(1);
    }

    if (normalized.includes('DELETE FROM upload_nonces')) return d1Result(0);

    if (normalized.includes('UPDATE installs SET last_used_at = ?')) {
      const install = this.installs.get(String(values[1]));

      if (install) install.last_used_at = Number(values[0]);

      return d1Result(install ? 1 : 0);
    }

    if (normalized.includes('SET revoked_at = ?, slot_no = NULL')) {
      const install = this.installs.get(String(values[1]));

      if (!install) return d1Result(0);

      install.revoked_at = Number(values[0]);
      install.slot_no = null;

      return d1Result(1);
    }

    if (normalized.includes('INSERT INTO reports')) {
      const [
        reportId,
        reportInstallId,
        clientUploadId,
        tokenHash,
        packetKey,
        reportKey,
        screenshotKey,
        schemaVersion,
        screenshotContentType,
        screenshotByteLength,
        projectName,
        environment,
        pageUrl,
        createdAt,
        expiresAt,
        payloadHash,
        screenshotHash,
      ] = values;

      this.reports.set(String(reportId), {
        report_id: String(reportId),
        install_id: String(reportInstallId),
        client_upload_id: String(clientUploadId),
        token_hash: String(tokenHash),
        packet_key: String(packetKey),
        report_key: String(reportKey),
        screenshot_key: screenshotKey ? String(screenshotKey) : null,
        schema_version: Number(schemaVersion),
        screenshot_content_type: screenshotContentType
          ? String(screenshotContentType)
          : null,
        screenshot_byte_length:
          typeof screenshotByteLength === 'number' ? screenshotByteLength : null,
        project_name: projectName ? String(projectName) : null,
        environment: environment ? String(environment) : null,
        page_url: pageUrl ? String(pageUrl) : null,
        status: 'pending',
        created_at: Number(createdAt),
        expires_at: Number(expiresAt),
        revoked_at: null,
        payload_hash: String(payloadHash),
        screenshot_hash: screenshotHash ? String(screenshotHash) : null,
        deleted_at: null,
        cleanup_claimed_at: null,
        cleanup_claim_id: null,
        pinned_at: null,
      });

      return d1Result(1);
    }

    if (normalized.includes("UPDATE reports SET status = 'active'")) {
      const report = this.reports.get(String(values[0]));

      if (report) report.status = 'active';

      return d1Result(report ? 1 : 0);
    }

    if (normalized.includes("UPDATE reports SET status = 'failed'")) {
      const report = this.reports.get(String(values[0]));

      if (report) report.status = 'failed';

      return d1Result(report ? 1 : 0);
    }

    if (
      normalized.includes('UPDATE reports') &&
      normalized.includes("SET status = 'pending'")
    ) {
      const report = this.reports.get(String(values[2]));

      if (report) {
        report.status = 'pending';
        report.created_at = Number(values[0]);
        report.expires_at = Number(values[1]);
        report.revoked_at = null;
      }

      return d1Result(report ? 1 : 0);
    }

    // FINALIZE reserved→used — place BEFORE the release branch.
    if (
      normalized.includes('UPDATE r2_storage_usage') &&
      normalized.includes('reserved_bytes = reserved_bytes - ?') &&
      normalized.includes('used_bytes = used_bytes + ?')
    ) {
      const row = this.storageUsage.get(String(values[3]));

      if (!row || row.reserved_bytes < Number(values[0])) return d1Result(0);

      row.reserved_bytes -= Number(values[0]);
      row.used_bytes += Number(values[1]);
      row.updated_at = Number(values[2]);

      return d1Result(1);
    }

    // storage reservation: reserved += ? WHERE used + reserved + ? <= ?
    if (
      normalized.includes('UPDATE r2_storage_usage') &&
      normalized.includes('reserved_bytes = reserved_bytes + ?') &&
      normalized.includes('used_bytes + reserved_bytes + ? <= ?')
    ) {
      const row = this.storageUsage.get(String(values[2]));

      if (!row) return d1Result(0);

      if (row.used_bytes + row.reserved_bytes + Number(values[3]) <= Number(values[4])) {
        row.reserved_bytes += Number(values[0]);
        row.updated_at = Number(values[1]);

        return d1Result(1);
      }

      return d1Result(0);
    }

    // storage release: reserved -= ? WHERE bucket = ? AND reserved >= ?
    // Two bind shapes:
    //   Plan A: updated_at = ? → values=[bytes, nowSeconds, bucket, bytes]
    //   E1:     updated_at = unixepoch() → values=[bytes, bucket, bytes]
    if (
      normalized.includes('UPDATE r2_storage_usage') &&
      normalized.includes('reserved_bytes = reserved_bytes - ?')
    ) {
      // Detect E1 shape: values[1] is a string (bucket_name) vs Plan A values[2] is a string.
      const isE1Shape = typeof values[1] === 'string';
      const bucket = isE1Shape ? String(values[1]) : String(values[2]);
      const amount = Number(values[0]);
      const row = this.storageUsage.get(bucket);

      if (!row || row.reserved_bytes < amount) return d1Result(0);

      row.reserved_bytes -= amount;
      row.updated_at = isE1Shape ? Math.floor(Date.now() / 1000) : Number(values[1]);

      return d1Result(1);
    }

    // operation release: class_a_used/class_b_used -= ?
    // Two bind shapes:
    //   Plan A: updated_at = ? → values=[count, nowSeconds, periodKey, count]
    //   E1:     updated_at = unixepoch() → values=[count, periodKey, count]
    if (
      normalized.includes('UPDATE r2_operation_usage') &&
      (normalized.includes('class_a_used = class_a_used - ?') ||
        normalized.includes('class_b_used = class_b_used - ?'))
    ) {
      const isClassA = normalized.includes('class_a_used = class_a_used - ?');
      // Detect E1 shape: values[1] is a string (period_key) vs Plan A values[2].
      const isE1Shape = typeof values[1] === 'string';
      const periodKey = isE1Shape ? String(values[1]) : String(values[2]);
      const amount = Number(values[0]);
      const row = this.operationUsage.get(periodKey);

      if (!row) return d1Result(0);

      const used = isClassA ? row.class_a_used : row.class_b_used;
      const threshold = isE1Shape ? Number(values[2]) : Number(values[3]);

      if (used < threshold) return d1Result(0);

      if (isClassA) row.class_a_used -= amount;
      else row.class_b_used -= amount;
      row.updated_at = isE1Shape ? Math.floor(Date.now() / 1000) : Number(values[1]);

      return d1Result(1);
    }

    // operation reservation: class_X_used += ? WHERE period = ? AND class_X_used + ? <= ?
    if (
      normalized.includes('UPDATE r2_operation_usage') &&
      normalized.includes('+ ? <= ?')
    ) {
      const isClassA = normalized.includes('class_a_used = class_a_used + ?');
      const row = this.operationUsage.get(String(values[2]));

      if (!row) return d1Result(0);

      const used = isClassA ? row.class_a_used : row.class_b_used;

      if (used + Number(values[3]) <= Number(values[4])) {
        if (isClassA) row.class_a_used += Number(values[0]);
        else row.class_b_used += Number(values[0]);
        row.updated_at = Number(values[1]);

        return d1Result(1);
      }

      return d1Result(0);
    }

    // operation usage seed: INSERT ... ON CONFLICT (period_key) DO NOTHING
    if (
      normalized.includes('INSERT INTO r2_operation_usage') &&
      normalized.includes('ON CONFLICT')
    ) {
      const periodKey = String(values[0]);

      if (this.operationUsage.has(periodKey)) return d1Result(0);

      this.operationUsage.set(periodKey, {
        period_key: periodKey,
        class_a_used: 0,
        class_b_used: 0,
        updated_at: Number(values[1]),
      });

      return d1Result(1);
    }

    // applied-log fence: INSERT ... ON CONFLICT DO NOTHING
    if (
      normalized.includes('INSERT INTO r2_compensation_applied') &&
      normalized.includes('ON CONFLICT')
    ) {
      const key = String(values[0]);

      if (this.compApplied.has(key)) return d1Result(0);

      this.compApplied.add(key);

      return d1Result(1);
    }

    // r2_objects insert (autoincrement id + UNIQUE object_key).
    if (normalized.includes('INSERT INTO r2_objects')) {
      const objectKey = String(values[1]);
      const existing = this.r2Objects.find((o) => o.object_key === objectKey);

      if (existing) {
        if (normalized.includes('ON CONFLICT') && normalized.includes('DO UPDATE')) {
          existing.deleted_at = null;
          existing.size_bytes = Number(values[2]);

          return d1Result(1);
        }

        if (normalized.includes('ON CONFLICT') && normalized.includes('DO NOTHING')) {
          return d1Result(0);
        }

        throw new Error('UNIQUE constraint failed: r2_objects.object_key');
      }

      const id = this.nextObjectId;
      this.nextObjectId += 1;

      this.r2Objects.push({
        id,
        report_id: values[0] == null ? null : String(values[0]),
        object_key: objectKey,
        size_bytes: Number(values[2]),
        object_role: String(values[3]),
        cleanup_run_id: null,
        created_at: Number(values[4]),
        deleted_at: null,
      });

      return {
        ...d1Result(1),
        meta: { ...d1Result(1).meta, last_row_id: id },
      } as D1Result<unknown>;
    }

    // compensation job enqueue (canonical 11-column shape from enqueueCompensationJob)
    if (normalized.includes('INSERT INTO r2_compensation_jobs')) {
      const key = String(values[0]);

      if (this.compJobs.some((j) => j.idempotency_key === key)) return d1Result(0);

      const jobId = this.nextCompJobId;

      this.nextCompJobId += 1;

      this.compJobs.push({
        id: jobId,
        idempotency_key: key,
        job_type: String(values[1]),
        report_id: values[2] == null ? null : String(values[2]),
        object_id: values[3] == null ? null : Number(values[3]),
        payload_json: String(values[4]),
        status: 'pending',
        attempts: 0,
        next_attempt_at: 0,
        running_since: null,
        created_at: Number(values[5]),
        updated_at: Number(values[6]),
      });

      return d1Result(1);
    }

    // retention purge: DELETE FROM r2_objects ... NOT EXISTS (... object_id = r2_objects.id)
    if (
      normalized.includes('DELETE FROM r2_objects') &&
      normalized.includes('object_id = r2_objects.id')
    ) {
      const threshold = Number(values[0]) - Number(values[1]) * 86400;
      const before = this.r2Objects.length;

      for (let i = this.r2Objects.length - 1; i >= 0; i -= 1) {
        const o = this.r2Objects[i];
        const guarded = this.compJobs.some(
          (j) =>
            (j.status === 'pending' || j.status === 'running') && j.object_id === o.id,
        );

        if (o.deleted_at != null && o.deleted_at < threshold && !guarded) {
          this.r2Objects.splice(i, 1);
        }
      }

      return d1Result(before - this.r2Objects.length);
    }

    // retention purge: DELETE FROM reports ... NOT EXISTS (... report_id = reports.report_id)
    if (
      normalized.includes('DELETE FROM reports') &&
      normalized.includes('report_id = reports.report_id')
    ) {
      const threshold = Number(values[0]) - Number(values[1]) * 86400;
      const toDelete: string[] = [];

      Array.from(this.reports.entries()).forEach(([id, r]) => {
        const guarded = this.compJobs.some(
          (j) =>
            (j.status === 'pending' || j.status === 'running') &&
            j.report_id === r.report_id,
        );

        if (r.deleted_at != null && r.deleted_at < threshold && !guarded) {
          toDelete.push(id);
        }
      });

      toDelete.forEach((id) => this.reports.delete(id));

      return d1Result(toDelete.length);
    }

    // ── Cleanup: claim a report ──────────────────────────────────────────────────
    // SQL: UPDATE reports SET cleanup_claimed_at = unixepoch(), cleanup_claim_id = ?
    //        WHERE report_id = ? AND deleted_at IS NULL
    //          AND (cleanup_claimed_at IS NULL OR cleanup_claimed_at < unixepoch() - ?)
    // Bind order: [claimId, reportId, claimTtlSeconds]
    if (
      normalized.includes('UPDATE reports') &&
      normalized.includes('cleanup_claimed_at = unixepoch()') &&
      normalized.includes('cleanup_claim_id = ?')
    ) {
      const claimId = String(values[0]);
      const reportId = String(values[1]);
      const claimTtlSeconds = Number(values[2]);
      const r = this.reports.get(reportId);

      if (!r || r.deleted_at != null) return d1Result(0);

      const nowSec = Math.floor(Date.now() / 1000);
      const claimedRecently =
        r.cleanup_claimed_at != null && r.cleanup_claimed_at >= nowSec - claimTtlSeconds;

      if (claimedRecently) return d1Result(0);

      r.cleanup_claimed_at = nowSec;
      r.cleanup_claim_id = claimId;

      return d1Result(1);
    }

    // ── Cleanup: release ALL claims for this runner ───────────────────────────────
    // SQL: UPDATE reports SET cleanup_claimed_at = NULL, cleanup_claim_id = NULL
    //        WHERE cleanup_claim_id = ? AND deleted_at IS NULL
    // Bind order: [claimId]
    // Distinguishing: contains 'SET cleanup_claimed_at = NULL' AND 'WHERE cleanup_claim_id = ?'
    // (no 'WHERE report_id = ?' — that's the single-report release below).
    if (
      normalized.includes('UPDATE reports') &&
      normalized.includes('SET cleanup_claimed_at = NULL') &&
      normalized.includes('WHERE cleanup_claim_id = ?')
    ) {
      const claimId = String(values[0]);
      let count = 0;

      Array.from(this.reports.keys()).forEach((key) => {
        const report = this.reports.get(key);

        if (report && report.cleanup_claim_id === claimId && report.deleted_at == null) {
          report.cleanup_claimed_at = null;
          report.cleanup_claim_id = null;
          count += 1;
        }
      });

      return d1Result(count);
    }

    // ── Cleanup: release a SINGLE report's claim ──────────────────────────────────
    // SQL: UPDATE reports SET cleanup_claimed_at = NULL, cleanup_claim_id = NULL
    //        WHERE report_id = ? AND cleanup_claim_id = ?
    // Bind order: [reportId, claimId]  — used when pre-enqueue fails for one report
    if (
      normalized.includes('UPDATE reports') &&
      normalized.includes('SET cleanup_claimed_at = NULL') &&
      normalized.includes('WHERE report_id = ?') &&
      normalized.includes('AND cleanup_claim_id = ?')
    ) {
      const reportId = String(values[0]);
      const claimId = String(values[1]);
      const r = this.reports.get(reportId);

      if (!r || r.cleanup_claim_id !== claimId) return d1Result(0);

      r.cleanup_claimed_at = null;
      r.cleanup_claim_id = null;

      return d1Result(1);
    }

    // ── Cleanup: per-object soft-delete ──────────────────────────────────────────
    // SQL: UPDATE r2_objects SET deleted_at = ?, cleanup_run_id = ?
    //        WHERE id = ? AND deleted_at IS NULL
    // Bind order: [now, cleanupRunId, objectId]
    if (
      normalized.includes('UPDATE r2_objects') &&
      normalized.includes('SET deleted_at = ?') &&
      normalized.includes('cleanup_run_id = ?') &&
      normalized.includes('WHERE id = ?') &&
      normalized.includes('AND deleted_at IS NULL')
    ) {
      const deletedAt = Number(values[0]);
      const runId = String(values[1]);
      const objectId = Number(values[2]);
      const obj = this.r2Objects.find((o) => o.id === objectId);

      if (!obj || obj.deleted_at != null) return d1Result(0);

      obj.deleted_at = deletedAt;
      obj.cleanup_run_id = runId;

      return d1Result(1);
    }

    // ── Cleanup: aggregate subtract with cleanup_run_id + id IN subquery ──────────
    // SQL: UPDATE r2_storage_usage SET used_bytes = used_bytes - (SELECT ... WHERE cleanup_run_id = ? AND id IN (...))
    //        WHERE bucket_name = ? AND used_bytes >= (SELECT ...)
    // Distinguishing: contains 'UPDATE r2_storage_usage' AND 'cleanup_run_id = ?' AND 'id IN'
    // Bind order for n objects:
    //   [runId, id_1..id_n, updatedAt, bucketName, runId, id_1..id_n]
    //   i.e. values[0]=runId, values[1..n]=objectIds, values[n+1]=updatedAt (large int),
    //        values[n+2]=bucketName (string), values[n+3]=runId again, values[n+4..2n+3]=objectIds again
    if (
      normalized.includes('UPDATE r2_storage_usage') &&
      normalized.includes('cleanup_run_id = ?') &&
      normalized.includes('id IN')
    ) {
      const runId = String(values[0]);

      // Scan from index 1 collecting integers until we hit the first string (bucketName).
      // The last integer before bucketName is updatedAt — remove it from the id list.
      const objectIds: number[] = [];

      for (let vi = 1; vi < values.length; vi += 1) {
        if (typeof values[vi] === 'string') break;

        objectIds.push(Number(values[vi]));
      }

      // Remove updatedAt (last element before bucketName).
      objectIds.pop();

      // Find bucketName (first string after index 0).
      let bucketName = '';

      for (let vi = 1; vi < values.length; vi += 1) {
        if (typeof values[vi] === 'string') {
          bucketName = String(values[vi]);
          break;
        }
      }

      const row = this.storageUsage.get(bucketName);

      if (!row) return d1Result(0);

      // Sum size_bytes of objects tagged with this runId AND in the id list.
      let subtractSum = 0;

      this.r2Objects.forEach((o) => {
        if (o.cleanup_run_id === runId && objectIds.includes(o.id)) {
          subtractSum += o.size_bytes;
        }
      });

      // Guard: used_bytes must be >= sum before subtracting.
      if (row.used_bytes < subtractSum) return d1Result(0);

      row.used_bytes -= subtractSum;

      return d1Result(1);
    }

    // ── Cleanup: report soft-delete + release claim ───────────────────────────────
    // SQL: UPDATE reports SET deleted_at = ?, cleanup_claimed_at = NULL, cleanup_claim_id = NULL
    //        WHERE report_id = ? AND deleted_at IS NULL AND cleanup_claim_id = ?
    // Bind order: [now, reportId, claimId]
    // Distinguishing: 'SET deleted_at = ?' + 'cleanup_claimed_at = NULL' + 'WHERE report_id = ?'
    //   (differs from release-all which has 'WHERE cleanup_claim_id = ?' without 'WHERE report_id = ?')
    if (
      normalized.includes('UPDATE reports') &&
      normalized.includes('SET deleted_at = ?') &&
      normalized.includes('cleanup_claimed_at = NULL') &&
      normalized.includes('WHERE report_id = ?') &&
      normalized.includes('AND cleanup_claim_id = ?')
    ) {
      const now = Number(values[0]);
      const reportId = String(values[1]);
      const claimId = String(values[2]);
      const r = this.reports.get(reportId);

      if (!r || r.deleted_at != null || r.cleanup_claim_id !== claimId)
        return d1Result(0);

      r.deleted_at = now;
      r.cleanup_claimed_at = null;
      r.cleanup_claim_id = null;

      return d1Result(1);
    }

    // Job-claim UPDATE (E1): SET status='running', running_since=unixepoch(), attempts+=1
    // Matches exact substring: "SET status = 'running', running_since = unixepoch(), attempts = attempts + 1"
    if (
      normalized.includes(
        "SET status = 'running', running_since = unixepoch(), attempts = attempts + 1",
      )
    ) {
      const jobId = Number(values[0]);
      const ttl = Number(values[1]);
      const nowSec = Math.floor(Date.now() / 1000);
      const job = this.compJobs.find((j) => j.id === jobId);

      if (!job) return d1Result(0);

      const isPendingDue = job.status === 'pending' && job.next_attempt_at <= nowSec;
      const isStaleRunning =
        job.status === 'running' &&
        job.running_since != null &&
        job.running_since < nowSec - ttl;

      if (!isPendingDue && !isStaleRunning) return d1Result(0);

      job.status = 'running';
      job.running_since = nowSec;
      job.attempts += 1;
      job.updated_at = nowSec;

      return d1Result(1);
    }

    // subtract_used_bytes 1a: UPDATE r2_objects SET deleted_at = unixepoch() WHERE id = ? AND deleted_at IS NULL
    if (
      normalized.includes(
        'UPDATE r2_objects SET deleted_at = unixepoch() WHERE id = ? AND deleted_at IS NULL',
      )
    ) {
      const objectId = Number(values[0]);
      const obj = this.r2Objects.find((o) => o.id === objectId);

      if (!obj || obj.deleted_at != null) return d1Result(0);

      obj.deleted_at = Math.floor(Date.now() / 1000);

      return d1Result(1);
    }

    // subtract_used_bytes 1b: UPDATE r2_storage_usage SET used_bytes = used_bytes - ? WHERE bucket = ? AND used_bytes >= ?
    if (normalized.includes('UPDATE r2_storage_usage SET used_bytes = used_bytes - ?')) {
      const amount = Number(values[0]);
      const bucket = String(values[1]);
      const row = this.storageUsage.get(bucket);

      if (!row || row.used_bytes < amount) return d1Result(0);

      row.used_bytes -= amount;
      row.updated_at = Math.floor(Date.now() / 1000);

      return d1Result(1);
    }

    // add_used_bytes: UPDATE r2_storage_usage SET used_bytes = used_bytes + ? WHERE bucket_name = ?
    // IMPORTANT: This branch must come AFTER the finalize "reserved_bytes - ? … used_bytes + ?" branch
    // (Plan A Task 5b) because that branch has a more specific match. This branch
    // matches only the plain += shape with no reserved_bytes clause.
    if (
      normalized.includes('UPDATE r2_storage_usage SET used_bytes = used_bytes + ?') &&
      !normalized.includes('reserved_bytes')
    ) {
      const amount = Number(values[0]);
      const bucket = String(values[1]);
      const row = this.storageUsage.get(bucket);

      if (!row) return d1Result(0);

      row.used_bytes += amount;
      row.updated_at = Math.floor(Date.now() / 1000);

      return d1Result(1);
    }

    // delete_objects soft-delete-by-object_key (E1): UPDATE r2_objects SET deleted_at = unixepoch() WHERE object_key = ? AND deleted_at IS NULL
    if (
      normalized.includes(
        'UPDATE r2_objects SET deleted_at = unixepoch() WHERE object_key = ? AND deleted_at IS NULL',
      )
    ) {
      const key = String(values[0]);
      const obj = this.r2Objects.find((o) => o.object_key === key);

      if (!obj || obj.deleted_at != null) return d1Result(0);

      obj.deleted_at = Math.floor(Date.now() / 1000);

      return d1Result(1);
    }

    // Mark-done UPDATE (E1): SET status = 'done'
    if (
      normalized.includes("SET status = 'done', updated_at = unixepoch() WHERE id = ?")
    ) {
      const jobId = Number(values[0]);
      const job = this.compJobs.find((j) => j.id === jobId);

      if (!job) return d1Result(0);

      job.status = 'done';
      job.updated_at = Math.floor(Date.now() / 1000);

      return d1Result(1);
    }

    // Transient-failure UPDATE (E1): SET status = 'pending', next_attempt_at = unixepoch() + ?
    // NOTE: this branch must come BEFORE the claim-window-defer branch (which also matches
    // "SET status = 'pending'" but additionally has "attempts = attempts - 1")
    if (
      normalized.includes(
        "SET status = 'pending', next_attempt_at = unixepoch() + ?, running_since = NULL, updated_at = unixepoch()",
      ) &&
      !normalized.includes('attempts = attempts - 1')
    ) {
      const backoff = Number(values[0]);
      const jobId = Number(values[1]);
      const job = this.compJobs.find((j) => j.id === jobId);

      if (!job) return d1Result(0);

      job.status = 'pending';
      job.next_attempt_at = Math.floor(Date.now() / 1000) + backoff;
      job.running_since = null;
      job.updated_at = Math.floor(Date.now() / 1000);

      return d1Result(1);
    }

    // Claim-window defer with attempts decrement (E1): SET status='pending', attempts = attempts - 1
    // Matches: "SET status = 'pending', next_attempt_at = unixepoch() + ?, running_since = NULL, attempts = attempts - 1"
    if (
      normalized.includes(
        "SET status = 'pending', next_attempt_at = unixepoch() + ?, running_since = NULL,",
      ) &&
      normalized.includes('attempts = attempts - 1')
    ) {
      const backoff = Number(values[0]);
      const jobId = Number(values[1]);
      const job = this.compJobs.find((j) => j.id === jobId);

      if (!job) return d1Result(0);

      job.status = 'pending';
      job.next_attempt_at = Math.floor(Date.now() / 1000) + backoff;
      job.running_since = null;
      job.attempts = Math.max(0, job.attempts - 1);
      job.updated_at = Math.floor(Date.now() / 1000);

      return d1Result(1);
    }

    // Permanent-failure UPDATE (E1): SET status = 'failed'
    if (
      normalized.includes("SET status = 'failed', updated_at = unixepoch() WHERE id = ?")
    ) {
      const jobId = Number(values[0]);
      const job = this.compJobs.find((j) => j.id === jobId);

      if (!job) return d1Result(0);

      job.status = 'failed';
      job.updated_at = Math.floor(Date.now() / 1000);

      return d1Result(1);
    }

    // Corrective: restore reserved_bytes (release_storage double-apply)
    // UPDATE r2_storage_usage SET reserved_bytes = reserved_bytes + ? WHERE bucket_name = ?
    if (
      normalized.includes(
        'UPDATE r2_storage_usage SET reserved_bytes = reserved_bytes + ?',
      ) &&
      normalized.includes('WHERE bucket_name = ?')
    ) {
      const amount = Number(values[0]);
      const bucket = String(values[1]);
      const row = this.storageUsage.get(bucket);

      if (!row) return d1Result(0);

      row.reserved_bytes += amount;
      row.updated_at = Math.floor(Date.now() / 1000);

      return d1Result(1);
    }

    // Corrective: restore op counter class_a (release_class_a double-apply)
    // UPDATE r2_operation_usage SET class_a_used = class_a_used + ? WHERE period_key = ?
    if (
      normalized.includes(
        'UPDATE r2_operation_usage SET class_a_used = class_a_used + ?',
      ) &&
      normalized.includes('WHERE period_key = ?')
    ) {
      const amount = Number(values[0]);
      const periodKey = String(values[1]);
      const row = this.operationUsage.get(periodKey);

      if (!row) return d1Result(0);

      row.class_a_used += amount;
      row.updated_at = Math.floor(Date.now() / 1000);

      return d1Result(1);
    }

    // Corrective: restore op counter class_b (release_class_b double-apply)
    // UPDATE r2_operation_usage SET class_b_used = class_b_used + ? WHERE period_key = ?
    if (
      normalized.includes(
        'UPDATE r2_operation_usage SET class_b_used = class_b_used + ?',
      ) &&
      normalized.includes('WHERE period_key = ?')
    ) {
      const amount = Number(values[0]);
      const periodKey = String(values[1]);
      const row = this.operationUsage.get(periodKey);

      if (!row) return d1Result(0);

      row.class_b_used += amount;
      row.updated_at = Math.floor(Date.now() / 1000);

      return d1Result(1);
    }

    // ── Plan F: backfill_state INSERT (seed) ─────────────────────────
    // Matches: INSERT INTO backfill_state ... ON CONFLICT DO NOTHING
    // SQL: INSERT INTO backfill_state (id, cursor, last_key, walk_sum_bytes, walk_object_count, status, updated_at)
    //      VALUES (1, NULL, NULL, 0, 0, 'pending', ?) ON CONFLICT DO NOTHING
    // The only bound value is updated_at (values[0]) — all other columns are literals in the SQL.
    if (
      normalized.includes('INSERT INTO backfill_state') &&
      normalized.includes('ON CONFLICT DO NOTHING')
    ) {
      if (this.backfillState != null) return d1Result(0);

      this.backfillState = {
        cursor: null,
        last_key: null,
        walk_sum_bytes: 0,
        walk_object_count: 0,
        status: 'pending',
        updated_at: Number(values[0]),
      };

      return d1Result(1);
    }

    // ── Plan F: backfill_state UPDATE (cursor checkpoint) ─────────────
    // Matches: UPDATE backfill_state SET cursor = ?, last_key = ?, walk_sum_bytes = ?, walk_object_count = ?, updated_at = ? WHERE id = 1
    if (
      normalized.includes('UPDATE backfill_state SET cursor = ?') &&
      normalized.includes('walk_sum_bytes = ?')
    ) {
      if (!this.backfillState) return d1Result(0);

      this.backfillState.cursor = values[0] == null ? null : String(values[0]);
      this.backfillState.last_key = values[1] == null ? null : String(values[1]);
      this.backfillState.walk_sum_bytes = Number(values[2]);
      this.backfillState.walk_object_count = Number(values[3]);
      this.backfillState.updated_at = Number(values[4]);

      return d1Result(1);
    }

    // ── Plan F: backfill_state status UPDATE ─────────────────────────
    // Matches: UPDATE backfill_state SET status = ?, updated_at = ? WHERE id = 1
    if (normalized.includes('UPDATE backfill_state SET status = ?')) {
      if (!this.backfillState) return d1Result(0);

      this.backfillState.status = String(values[0]) as 'pending' | 'running' | 'done';
      this.backfillState.updated_at = Number(values[1]);

      return d1Result(1);
    }

    // NOTE: Do NOT add an r2_objects INSERT/UPSERT branch here.
    // Plan A's mock already handles bare-throw / ON CONFLICT DO NOTHING / ON CONFLICT DO UPDATE
    // for INSERT INTO r2_objects in a single unified branch. Adding a second branch would shadow
    // Plan A's branch (or be shadowed by it). Rely entirely on Plan A's branch.

    // ── Plan F: used_bytes SET (backfill finalize + rebuild) ──────────
    // Matches: UPDATE r2_storage_usage SET used_bytes = ?, updated_at = ? WHERE bucket_name = ?
    // (no reserved_bytes clause — distinguish from finalize reserved→used branch)
    if (
      normalized.includes('UPDATE r2_storage_usage SET used_bytes = ?') &&
      !normalized.includes('reserved_bytes')
    ) {
      const row = this.storageUsage.get(String(values[2]));

      if (!row) return d1Result(0);

      row.used_bytes = Number(values[0]);
      row.updated_at = Number(values[1]);

      return d1Result(1);
    }

    // ── Plan F: reserved_bytes = 0 + used_bytes SET (rebuild reset) ───
    // Matches: UPDATE r2_storage_usage SET reserved_bytes = 0, used_bytes = ?, updated_at = ? WHERE bucket_name = ?
    if (
      normalized.includes(
        'UPDATE r2_storage_usage SET reserved_bytes = 0, used_bytes = ?',
      )
    ) {
      const row = this.storageUsage.get(String(values[2]));

      if (!row) return d1Result(0);

      row.reserved_bytes = 0;
      row.used_bytes = Number(values[0]);
      row.updated_at = Number(values[1]);

      return d1Result(1);
    }

    return d1Result(0);
  }
}

export class MockR2 {
  readonly objects = new Map<string, StoredObject>();

  deleteCallCount = 0;

  private failAfterNPuts: number | null = null;

  private putCount = 0;

  private shouldFailDelete = false;

  failPutAfter(n: number): void {
    this.failAfterNPuts = n;
  }

  /** Make all subsequent delete() calls throw so tests can verify compensation is enqueued. */
  failAllDeletes(): void {
    this.shouldFailDelete = true;
  }

  async put(
    key: string,
    value: string | ArrayBuffer,
    options?: R2PutOptions,
  ): Promise<R2Object> {
    this.putCount += 1;

    if (this.failAfterNPuts != null && this.putCount > this.failAfterNPuts) {
      throw new Error('injected put failure');
    }

    const bytes =
      typeof value === 'string' ? new TextEncoder().encode(value).buffer : value;
    const httpMetadata = options?.httpMetadata;
    const contentType =
      httpMetadata && !(httpMetadata instanceof Headers) && httpMetadata.contentType
        ? httpMetadata.contentType
        : 'application/octet-stream';

    this.objects.set(key, {
      bytes,
      contentType,
    });

    return { key } as R2Object;
  }

  async get(key: string): Promise<R2ObjectBody | null> {
    const object = this.objects.get(key);

    if (!object) return null;

    return {
      body: object.bytes,
      json: async <T>() => JSON.parse(new TextDecoder().decode(object.bytes)) as T,
    } as unknown as R2ObjectBody;
  }

  async delete(key: string): Promise<void> {
    if (this.shouldFailDelete) {
      throw new Error('injected delete failure');
    }

    this.deleteCallCount += 1;
    this.objects.delete(key);
  }

  async head(key: string): Promise<R2Object | null> {
    return this.objects.has(key) ? ({ key } as R2Object) : null;
  }

  async list(options?: { cursor?: string; limit?: number }): Promise<{
    objects: Array<{ key: string; size: number }>;
    truncated: boolean;
    cursor?: string;
  }> {
    const keys = Array.from(this.objects.keys()).sort();
    const start = options?.cursor ? Number(options.cursor) : 0;
    const limit = options?.limit ?? 1000;
    const slice = keys.slice(start, start + limit);
    const truncated = start + limit < keys.length;

    return {
      objects: slice.map((key) => ({
        key,
        size: this.objects.get(key)!.bytes.byteLength,
      })),
      truncated,
      cursor: truncated ? String(start + limit) : undefined,
    };
  }
}
