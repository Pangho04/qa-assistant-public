import { beforeEach, describe, expect, it } from 'vitest';

import { MockD1 } from '../helpers/mocks';

describe('MockD1.all() — cleanup-specific branches', () => {
  let db: MockD1;

  beforeEach(() => {
    db = new MockD1();
  });

  it('all() on an unrecognised query returns empty results (safe default)', async () => {
    const res = await db
      .prepare('SELECT id FROM some_unknown_table WHERE x = ?')
      .bind(1)
      .all<{ id: number }>();

    expect(res.results).toEqual([]);
  });

  it('cleanup candidate SELECT returns unclaimed reports oldest-first', async () => {
    // Seed reports: r1 created earlier, r2 created later; both unclaimed.
    db.reports.set('r1', {
      report_id: 'r1',
      install_id: 'i1',
      client_upload_id: 'u1',
      token_hash: 'th',
      packet_key: 'reports/r1/packet.json',
      report_key: 'reports/r1/report.json',
      screenshot_key: null,
      schema_version: 1,
      screenshot_content_type: null,
      screenshot_byte_length: null,
      project_name: null,
      environment: null,
      page_url: null,
      status: 'active',
      created_at: 1_000,
      expires_at: 9_999_999_999,
      revoked_at: null,
      payload_hash: 'ph',
      screenshot_hash: null,
      deleted_at: null,
      cleanup_claimed_at: null,
      cleanup_claim_id: null,
      pinned_at: null,
    });

    db.reports.set('r2', {
      report_id: 'r2',
      install_id: 'i1',
      client_upload_id: 'u2',
      token_hash: 'th',
      packet_key: 'reports/r2/packet.json',
      report_key: 'reports/r2/report.json',
      screenshot_key: null,
      schema_version: 1,
      screenshot_content_type: null,
      screenshot_byte_length: null,
      project_name: null,
      environment: null,
      page_url: null,
      status: 'active',
      created_at: 2_000,
      expires_at: 9_999_999_999,
      revoked_at: null,
      payload_hash: 'ph2',
      screenshot_hash: null,
      deleted_at: null,
      cleanup_claimed_at: null,
      cleanup_claim_id: null,
      pinned_at: null,
    });

    // Cleanup candidate SELECT: deleted_at IS NULL AND status = 'active' AND (claimed IS NULL OR claimed < now - ttl)
    const res = await db
      .prepare(
        `SELECT report_id FROM reports
         WHERE deleted_at IS NULL
           AND status = 'active'
           AND (cleanup_claimed_at IS NULL OR cleanup_claimed_at < unixepoch() - ?)
         ORDER BY created_at ASC LIMIT ?`,
      )
      .bind(300, 10)
      .all<{ report_id: string }>();

    expect(res.results).toHaveLength(2);
    // oldest-first
    expect(res.results[0]?.report_id).toBe('r1');
    expect(res.results[1]?.report_id).toBe('r2');
  });

  it('cleanup candidate SELECT respects batch limit', async () => {
    for (let i = 0; i < 5; i += 1) {
      db.reports.set(`rep-${i}`, {
        report_id: `rep-${i}`,
        install_id: 'i1',
        client_upload_id: `u${i}`,
        token_hash: 'th',
        packet_key: `reports/rep-${i}/packet.json`,
        report_key: `reports/rep-${i}/report.json`,
        screenshot_key: null,
        schema_version: 1,
        screenshot_content_type: null,
        screenshot_byte_length: null,
        project_name: null,
        environment: null,
        page_url: null,
        status: 'active',
        created_at: (i + 1) * 1_000,
        expires_at: 9_999_999_999,
        revoked_at: null,
        payload_hash: 'ph',
        screenshot_hash: null,
        deleted_at: null,
        cleanup_claimed_at: null,
        cleanup_claim_id: null,
        pinned_at: null,
      });
    }

    const res = await db
      .prepare(
        `SELECT report_id FROM reports
         WHERE deleted_at IS NULL
           AND status = 'active'
           AND (cleanup_claimed_at IS NULL OR cleanup_claimed_at < unixepoch() - ?)
         ORDER BY created_at ASC LIMIT ?`,
      )
      .bind(300, 3)
      .all<{ report_id: string }>();

    expect(res.results).toHaveLength(3);
  });

  it('cleanup candidate SELECT excludes already-deleted reports', async () => {
    db.reports.set('gone', {
      report_id: 'gone',
      install_id: 'i1',
      client_upload_id: 'ug',
      token_hash: 'th',
      packet_key: 'reports/gone/packet.json',
      report_key: 'reports/gone/report.json',
      screenshot_key: null,
      schema_version: 1,
      screenshot_content_type: null,
      screenshot_byte_length: null,
      project_name: null,
      environment: null,
      page_url: null,
      status: 'active',
      created_at: 500,
      expires_at: 9_999_999_999,
      revoked_at: null,
      payload_hash: 'ph',
      screenshot_hash: null,
      deleted_at: 123, // soft-deleted
      cleanup_claimed_at: null,
      cleanup_claim_id: null,
      pinned_at: null,
    });

    const res = await db
      .prepare(
        `SELECT report_id FROM reports
         WHERE deleted_at IS NULL
           AND status = 'active'
           AND (cleanup_claimed_at IS NULL OR cleanup_claimed_at < unixepoch() - ?)
         ORDER BY created_at ASC LIMIT ?`,
      )
      .bind(300, 10)
      .all<{ report_id: string }>();

    expect(res.results).toHaveLength(0);
  });

  it('load-objects SELECT returns live objects for the given report', async () => {
    db.r2Objects.push(
      {
        id: 1,
        report_id: 'rep-1',
        object_key: 'reports/rep-1/packet.json',
        size_bytes: 100,
        object_role: 'packet',
        cleanup_run_id: null,
        created_at: 1,
        deleted_at: null,
      },
      {
        id: 2,
        report_id: 'rep-1',
        object_key: 'reports/rep-1/report.json',
        size_bytes: 200,
        object_role: 'report',
        cleanup_run_id: null,
        created_at: 1,
        deleted_at: null,
      },
      {
        id: 3,
        report_id: 'rep-2', // different report
        object_key: 'reports/rep-2/packet.json',
        size_bytes: 50,
        object_role: 'packet',
        cleanup_run_id: null,
        created_at: 1,
        deleted_at: null,
      },
    );

    const res = await db
      .prepare(
        `SELECT id, object_key, size_bytes FROM r2_objects
         WHERE report_id = ? AND deleted_at IS NULL`,
      )
      .bind('rep-1')
      .all<{ id: number; object_key: string; size_bytes: number }>();

    expect(res.results).toHaveLength(2);
    expect(res.results[0]?.id).toBe(1);
    expect(res.results[1]?.id).toBe(2);
  });

  it('load-objects SELECT excludes soft-deleted objects', async () => {
    db.r2Objects.push({
      id: 10,
      report_id: 'rep-x',
      object_key: 'reports/rep-x/packet.json',
      size_bytes: 99,
      object_role: 'packet',
      cleanup_run_id: null,
      created_at: 1,
      deleted_at: 55, // already deleted
    });

    const res = await db
      .prepare(
        `SELECT id, object_key, size_bytes FROM r2_objects
         WHERE report_id = ? AND deleted_at IS NULL`,
      )
      .bind('rep-x')
      .all<{ id: number; object_key: string; size_bytes: number }>();

    expect(res.results).toHaveLength(0);
  });
});

describe('MockD1 run() — cleanup claim branches', () => {
  let db: MockD1;

  beforeEach(() => {
    db = new MockD1();

    db.reports.set('rep-1', {
      report_id: 'rep-1',
      install_id: 'i1',
      client_upload_id: 'u1',
      token_hash: 'th',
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
      created_at: 1_000,
      expires_at: 9_999_999_999,
      revoked_at: null,
      payload_hash: 'ph',
      screenshot_hash: null,
      deleted_at: null,
      cleanup_claimed_at: null,
      cleanup_claim_id: null,
      pinned_at: null,
    });
  });

  it('claim UPDATE stamps cleanup_claimed_at and cleanup_claim_id (changes===1)', async () => {
    const res = await db
      .prepare(
        `UPDATE reports
         SET cleanup_claimed_at = unixepoch(), cleanup_claim_id = ?
         WHERE report_id = ?
           AND deleted_at IS NULL
           AND (cleanup_claimed_at IS NULL OR cleanup_claimed_at < unixepoch() - ?)`,
      )
      .bind('claim-uuid-1', 'rep-1', 300)
      .run();

    expect(res.meta.changes).toBe(1);
    expect(db.reports.get('rep-1')?.cleanup_claim_id).toBe('claim-uuid-1');
    expect(db.reports.get('rep-1')?.cleanup_claimed_at).toBeTypeOf('number');
  });

  it('claim UPDATE on already-deleted report returns changes===0', async () => {
    const r = db.reports.get('rep-1')!;

    r.deleted_at = 100;

    const res = await db
      .prepare(
        `UPDATE reports
         SET cleanup_claimed_at = unixepoch(), cleanup_claim_id = ?
         WHERE report_id = ?
           AND deleted_at IS NULL
           AND (cleanup_claimed_at IS NULL OR cleanup_claimed_at < unixepoch() - ?)`,
      )
      .bind('claim-uuid-2', 'rep-1', 300)
      .run();

    expect(res.meta.changes).toBe(0);
  });

  it('claim UPDATE on a recently-claimed report (within TTL) returns changes===0 (race-safe)', async () => {
    const nowSec = Math.floor(Date.now() / 1000);
    const r = db.reports.get('rep-1')!;

    // Stamp a claim 10 seconds ago (well within 300s TTL).
    r.cleanup_claimed_at = nowSec - 10;
    r.cleanup_claim_id = 'other-runner';

    const res = await db
      .prepare(
        `UPDATE reports
         SET cleanup_claimed_at = unixepoch(), cleanup_claim_id = ?
         WHERE report_id = ?
           AND deleted_at IS NULL
           AND (cleanup_claimed_at IS NULL OR cleanup_claimed_at < unixepoch() - ?)`,
      )
      .bind('this-runner', 'rep-1', 300)
      .run();

    expect(res.meta.changes).toBe(0);
    // Original claim is preserved.
    expect(db.reports.get('rep-1')?.cleanup_claim_id).toBe('other-runner');
  });

  it('release-all-claims UPDATE clears claims for this runner only', async () => {
    // Claim rep-1 by runner A.
    db.reports.get('rep-1')!.cleanup_claimed_at = 1_000_000;
    db.reports.get('rep-1')!.cleanup_claim_id = 'runner-a';

    // Add a second report claimed by runner B.
    db.reports.set('rep-2', {
      report_id: 'rep-2',
      install_id: 'i1',
      client_upload_id: 'u2',
      token_hash: 'th',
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
      created_at: 2_000,
      expires_at: 9_999_999_999,
      revoked_at: null,
      payload_hash: 'ph2',
      screenshot_hash: null,
      deleted_at: null,
      cleanup_claimed_at: 1_000_000,
      cleanup_claim_id: 'runner-b',
      pinned_at: null,
    });

    // Release runner-a's claims.
    await db
      .prepare(
        `UPDATE reports
         SET cleanup_claimed_at = NULL, cleanup_claim_id = NULL
         WHERE cleanup_claim_id = ?
           AND deleted_at IS NULL`,
      )
      .bind('runner-a')
      .run();

    expect(db.reports.get('rep-1')?.cleanup_claim_id).toBeNull();
    expect(db.reports.get('rep-1')?.cleanup_claimed_at).toBeNull();

    // Runner B's claim is untouched.
    expect(db.reports.get('rep-2')?.cleanup_claim_id).toBe('runner-b');
  });
});

describe('MockD1 run() — per-report cleanup batch branches', () => {
  let db: MockD1;

  beforeEach(() => {
    db = new MockD1();
    db.seedStorageUsage('qa-assistant-reports', 300, 0);

    db.r2Objects.push(
      {
        id: 1,
        report_id: 'rep-1',
        object_key: 'reports/rep-1/packet.json',
        size_bytes: 100,
        object_role: 'packet',
        cleanup_run_id: null,
        created_at: 1,
        deleted_at: null,
      },
      {
        id: 2,
        report_id: 'rep-1',
        object_key: 'reports/rep-1/report.json',
        size_bytes: 200,
        object_role: 'report',
        cleanup_run_id: null,
        created_at: 1,
        deleted_at: null,
      },
    );

    db.reports.set('rep-1', {
      report_id: 'rep-1',
      install_id: 'i1',
      client_upload_id: 'u1',
      token_hash: 'th',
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
      created_at: 1_000,
      expires_at: 9_999_999_999,
      revoked_at: null,
      payload_hash: 'ph',
      screenshot_hash: null,
      deleted_at: null,
      cleanup_claimed_at: 1_000_000,
      cleanup_claim_id: 'run-abc',
      pinned_at: null,
    });
  });

  it('per-object soft-delete sets deleted_at and cleanup_run_id (changes===1 on live, 0 on already-deleted)', async () => {
    const res = await db
      .prepare(
        `UPDATE r2_objects SET deleted_at = ?, cleanup_run_id = ?
         WHERE id = ? AND deleted_at IS NULL`,
      )
      .bind(9_000_000, 'run-abc', 1)
      .run();

    expect(res.meta.changes).toBe(1);
    expect(db.r2Objects[0]?.deleted_at).toBe(9_000_000);
    expect(db.r2Objects[0]?.cleanup_run_id).toBe('run-abc');

    // Second call on the same id: already deleted → changes===0.
    const res2 = await db
      .prepare(
        `UPDATE r2_objects SET deleted_at = ?, cleanup_run_id = ?
         WHERE id = ? AND deleted_at IS NULL`,
      )
      .bind(9_000_001, 'run-xyz', 1)
      .run();

    expect(res2.meta.changes).toBe(0);
    // Value not overwritten.
    expect(db.r2Objects[0]?.cleanup_run_id).toBe('run-abc');
  });

  it('aggregate subtract sums only rows tagged with this run (race-safety)', async () => {
    // Tag object 1 with run-abc, leave object 2 untagged (simulates racing runner
    // not yet committing its batch for object 2).
    db.r2Objects[0]!.deleted_at = 9_000_000;
    db.r2Objects[0]!.cleanup_run_id = 'run-abc';

    // Aggregate subtract for run-abc with both ids in the id IN list.
    // Only object 1 (size 100) matches cleanup_run_id = 'run-abc', so subtract = 100.
    const res = await db
      .prepare(
        `UPDATE r2_storage_usage
         SET used_bytes = used_bytes - (
               SELECT COALESCE(SUM(size_bytes), 0) FROM r2_objects
               WHERE cleanup_run_id = ? AND id IN (?, ?)
             ),
             updated_at = ?
         WHERE bucket_name = ?
           AND used_bytes >= (
               SELECT COALESCE(SUM(size_bytes), 0) FROM r2_objects
               WHERE cleanup_run_id = ? AND id IN (?, ?)
             )`,
      )
      .bind('run-abc', 1, 2, 9_000_000, 'qa-assistant-reports', 'run-abc', 1, 2)
      .run();

    expect(res.meta.changes).toBe(1);
    expect(db.getStorageUsage('qa-assistant-reports')?.used_bytes).toBe(200); // 300 - 100
  });

  it('aggregate subtract guard prevents over-subtract when used_bytes < sum', async () => {
    // used_bytes is 300, but we try to subtract 400 via a fake run tag.
    db.r2Objects[0]!.deleted_at = 1;
    db.r2Objects[0]!.cleanup_run_id = 'big-run';
    db.r2Objects[0]!.size_bytes = 400; // artificially large

    const res = await db
      .prepare(
        `UPDATE r2_storage_usage
         SET used_bytes = used_bytes - (
               SELECT COALESCE(SUM(size_bytes), 0) FROM r2_objects
               WHERE cleanup_run_id = ? AND id IN (?)
             ),
             updated_at = ?
         WHERE bucket_name = ?
           AND used_bytes >= (
               SELECT COALESCE(SUM(size_bytes), 0) FROM r2_objects
               WHERE cleanup_run_id = ? AND id IN (?)
             )`,
      )
      .bind('big-run', 1, 9_000_000, 'qa-assistant-reports', 'big-run', 1)
      .run();

    // Guard fails → changes === 0, used_bytes unchanged.
    expect(res.meta.changes).toBe(0);
    expect(db.getStorageUsage('qa-assistant-reports')?.used_bytes).toBe(300);
  });

  it('report soft-delete sets deleted_at and releases claim', async () => {
    const res = await db
      .prepare(
        `UPDATE reports
         SET deleted_at = ?, cleanup_claimed_at = NULL, cleanup_claim_id = NULL
         WHERE report_id = ?
           AND deleted_at IS NULL
           AND cleanup_claim_id = ?`,
      )
      .bind(9_000_000, 'rep-1', 'run-abc')
      .run();

    expect(res.meta.changes).toBe(1);

    const r = db.reports.get('rep-1');

    expect(r?.deleted_at).toBe(9_000_000);
    expect(r?.cleanup_claimed_at).toBeNull();
    expect(r?.cleanup_claim_id).toBeNull();
  });

  it('report soft-delete with wrong claim_id returns changes===0 (race-safety)', async () => {
    const res = await db
      .prepare(
        `UPDATE reports
         SET deleted_at = ?, cleanup_claimed_at = NULL, cleanup_claim_id = NULL
         WHERE report_id = ?
           AND deleted_at IS NULL
           AND cleanup_claim_id = ?`,
      )
      .bind(9_000_000, 'rep-1', 'wrong-claim')
      .run();

    expect(res.meta.changes).toBe(0);
    // report unchanged
    expect(db.reports.get('rep-1')?.deleted_at).toBeNull();
  });

  it('full per-report batch commits atomically (read-your-own-writes: subtract sees tagged objects)', async () => {
    const now = 9_000_000;
    const runId = 'run-batch';
    const objectIds = [1, 2];

    // Build the batch manually, mirroring what cleanup.ts will do.
    const idPlaceholders = objectIds.map(() => '?').join(', ');
    const statements: ReturnType<typeof db.prepare>[] = [
      // Stmt 1: applied-log fence for object 1
      db
        .prepare(
          `INSERT INTO r2_compensation_applied (idempotency_key, applied_at) VALUES (?, ?) ON CONFLICT DO NOTHING`,
        )
        .bind(`subtract_used_bytes:1`, now),
      // Stmt 2: applied-log fence for object 2
      db
        .prepare(
          `INSERT INTO r2_compensation_applied (idempotency_key, applied_at) VALUES (?, ?) ON CONFLICT DO NOTHING`,
        )
        .bind(`subtract_used_bytes:2`, now),
      // Stmt 3: soft-delete object 1
      db
        .prepare(
          `UPDATE r2_objects SET deleted_at = ?, cleanup_run_id = ? WHERE id = ? AND deleted_at IS NULL`,
        )
        .bind(now, runId, 1),
      // Stmt 4: soft-delete object 2
      db
        .prepare(
          `UPDATE r2_objects SET deleted_at = ?, cleanup_run_id = ? WHERE id = ? AND deleted_at IS NULL`,
        )
        .bind(now, runId, 2),
      // Stmt 5: aggregate subtract (cleanup_run_id filter is what read-your-own-writes requires)
      db
        .prepare(
          `UPDATE r2_storage_usage
         SET used_bytes = used_bytes - (SELECT COALESCE(SUM(size_bytes), 0) FROM r2_objects WHERE cleanup_run_id = ? AND id IN (${idPlaceholders})),
             updated_at = ?
         WHERE bucket_name = ? AND used_bytes >= (SELECT COALESCE(SUM(size_bytes), 0) FROM r2_objects WHERE cleanup_run_id = ? AND id IN (${idPlaceholders}))`,
        )
        .bind(runId, ...objectIds, now, 'qa-assistant-reports', runId, ...objectIds),
      // Stmt 6: soft-delete report
      db
        .prepare(
          `UPDATE reports SET deleted_at = ?, cleanup_claimed_at = NULL, cleanup_claim_id = NULL WHERE report_id = ? AND deleted_at IS NULL AND cleanup_claim_id = ?`,
        )
        .bind(now, 'rep-1', 'run-abc'),
    ];

    await db.batch(statements);

    // Both objects soft-deleted and tagged.
    expect(db.r2Objects[0]?.deleted_at).toBe(now);
    expect(db.r2Objects[0]?.cleanup_run_id).toBe(runId);
    expect(db.r2Objects[1]?.deleted_at).toBe(now);

    // used_bytes decremented by 300 (100 + 200).
    expect(db.getStorageUsage('qa-assistant-reports')?.used_bytes).toBe(0);

    // Report soft-deleted.
    expect(db.reports.get('rep-1')?.deleted_at).toBe(now);

    // Applied-log fences written.
    expect(db.compApplied.has('subtract_used_bytes:1')).toBe(true);
    expect(db.compApplied.has('subtract_used_bytes:2')).toBe(true);
  });
});
