import { beforeEach, describe, expect, it, vi } from 'vitest';

import { purgeTombstones } from '../../src/r2-cost/retention';
import { MockD1 } from '../helpers/mocks';

describe('purgeTombstones', () => {
  let db: MockD1;
  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  let consoleSpy: ReturnType<typeof vi.spyOn<any, any>>;
  const NOW = 1_000_000; // seconds baseline
  const RETENTION_DAYS = 30;
  const THRESHOLD = NOW - RETENTION_DAYS * 86400;

  beforeEach(() => {
    db = new MockD1();
    // eslint-disable-next-line no-console
    consoleSpy = vi.spyOn(console, 'log').mockImplementation(() => undefined);
  });

  // --- r2_objects purge cases ---

  it('purges a soft-deleted r2_objects row older than retention with no outstanding job', async () => {
    db.seedObject({ id: 1, report_id: 'rpt-1', deleted_at: THRESHOLD - 1 });

    const result = await purgeTombstones(db as never, RETENTION_DAYS, NOW);

    expect(result.objectsPurged).toBe(1);
    expect(db.r2Objects).toHaveLength(0);
  });

  it('does NOT purge an r2_objects row with a pending subtract_used_bytes job (matched by object_id)', async () => {
    db.seedObject({ id: 1, report_id: 'rpt-1', deleted_at: THRESHOLD - 1 });
    db.seedCompJob({
      idempotency_key: 'subtract_used_bytes:1',
      job_type: 'subtract_used_bytes',
      object_id: 1,
      status: 'pending',
    });

    const result = await purgeTombstones(db as never, RETENTION_DAYS, NOW);

    expect(result.objectsPurged).toBe(0);
    expect(db.r2Objects).toHaveLength(1);
  });

  it('does NOT purge an r2_objects row with a running job', async () => {
    db.seedObject({ id: 2, report_id: 'rpt-2', deleted_at: THRESHOLD - 1 });
    db.seedCompJob({
      idempotency_key: 'subtract_used_bytes:2',
      job_type: 'subtract_used_bytes',
      object_id: 2,
      status: 'running',
    });

    const result = await purgeTombstones(db as never, RETENTION_DAYS, NOW);

    expect(result.objectsPurged).toBe(0);
    expect(db.r2Objects).toHaveLength(1);
  });

  it('purges an r2_objects row after its job flips to done', async () => {
    db.seedObject({ id: 1, report_id: 'rpt-1', deleted_at: THRESHOLD - 1 });
    db.seedCompJob({
      idempotency_key: 'subtract_used_bytes:1',
      job_type: 'subtract_used_bytes',
      object_id: 1,
      status: 'done',
    });

    const result = await purgeTombstones(db as never, RETENTION_DAYS, NOW);

    expect(result.objectsPurged).toBe(1);
    expect(db.r2Objects).toHaveLength(0);
  });

  it('sibling ids 1 and 10 do not cross-protect — only id=1 is protected, id=10 is purged', async () => {
    db.seedObject({ id: 1, report_id: 'rpt-1', deleted_at: THRESHOLD - 1 });
    db.seedObject({ id: 10, report_id: 'rpt-10', deleted_at: THRESHOLD - 1 });
    db.seedCompJob({
      idempotency_key: 'subtract_used_bytes:1',
      job_type: 'subtract_used_bytes',
      object_id: 1,
      status: 'pending',
    });

    const result = await purgeTombstones(db as never, RETENTION_DAYS, NOW);

    expect(result.objectsPurged).toBe(1);
    expect(db.r2Objects.map((o) => o.id)).toEqual([1]); // id=1 kept; id=10 purged
  });

  it('does NOT purge an r2_objects row newer than retention', async () => {
    db.seedObject({ id: 1, report_id: 'rpt-1', deleted_at: THRESHOLD + 1 });

    const result = await purgeTombstones(db as never, RETENTION_DAYS, NOW);

    expect(result.objectsPurged).toBe(0);
    expect(db.r2Objects).toHaveLength(1);
  });

  it('does NOT purge a live r2_objects row (deleted_at IS NULL)', async () => {
    db.seedObject({ id: 1, report_id: 'rpt-1', deleted_at: null });

    const result = await purgeTombstones(db as never, RETENTION_DAYS, NOW);

    expect(result.objectsPurged).toBe(0);
    expect(db.r2Objects).toHaveLength(1);
  });

  // --- reports purge cases ---

  it('purges a soft-deleted reports row older than retention with no outstanding job', async () => {
    // Plan A's mock uses db.reports (Map<string, ReportRecord>).
    // Seed a report row with deleted_at set by running a soft-delete UPDATE via the mock.
    // Use the DELETE branch directly — the mock's retention DELETE for reports reads db.reports.
    // We seed via the mock's INSERT branch to ensure the ReportRecord shape is correct.
    await db
      .prepare(
        `INSERT INTO reports (report_id, install_id, client_upload_id, packet_key, report_key, screenshot_key, screenshot_byte_length, status, created_at, expires_at)
         VALUES (?, ?, ?, ?, ?, NULL, 0, 'active', ?, ?)`,
      )
      .bind(
        'report-uuid-1',
        'inst-1',
        'cu-1',
        'reports/report-uuid-1/packet.json',
        'reports/report-uuid-1/report.json',
        THRESHOLD - 10_000,
        THRESHOLD + 86400,
      )
      .run();

    // Simulate soft-delete by directly setting deleted_at on the in-memory record.
    const r = db.reports.get('report-uuid-1');

    if (r) r.deleted_at = THRESHOLD - 1;

    const result = await purgeTombstones(db as never, RETENTION_DAYS, NOW);

    expect(result.reportsPurged).toBe(1);
    expect(db.reports.has('report-uuid-1')).toBe(false);
  });

  it('does NOT purge a reports row with a pending job (matched by report_id TEXT)', async () => {
    await db
      .prepare(
        `INSERT INTO reports (report_id, install_id, client_upload_id, packet_key, report_key, screenshot_key, screenshot_byte_length, status, created_at, expires_at)
         VALUES (?, ?, ?, ?, ?, NULL, 0, 'active', ?, ?)`,
      )
      .bind(
        'report-uuid-2',
        'inst-1',
        'cu-2',
        'reports/report-uuid-2/packet.json',
        'reports/report-uuid-2/report.json',
        THRESHOLD - 10_000,
        THRESHOLD + 86400,
      )
      .run();

    const r = db.reports.get('report-uuid-2');

    if (r) r.deleted_at = THRESHOLD - 1;

    db.seedCompJob({
      idempotency_key: 'delete_objects:key-1',
      job_type: 'delete_objects',
      report_id: 'report-uuid-2',
      status: 'pending',
    });

    const result = await purgeTombstones(db as never, RETENTION_DAYS, NOW);

    expect(result.reportsPurged).toBe(0);
    expect(db.reports.has('report-uuid-2')).toBe(true);
  });

  it('purges a reports row after its job flips to done', async () => {
    await db
      .prepare(
        `INSERT INTO reports (report_id, install_id, client_upload_id, packet_key, report_key, screenshot_key, screenshot_byte_length, status, created_at, expires_at)
         VALUES (?, ?, ?, ?, ?, NULL, 0, 'active', ?, ?)`,
      )
      .bind(
        'report-uuid-3',
        'inst-1',
        'cu-3',
        'reports/report-uuid-3/packet.json',
        'reports/report-uuid-3/report.json',
        THRESHOLD - 10_000,
        THRESHOLD + 86400,
      )
      .run();

    const r = db.reports.get('report-uuid-3');

    if (r) r.deleted_at = THRESHOLD - 1;

    db.seedCompJob({
      idempotency_key: 'delete_objects:key-3',
      job_type: 'delete_objects',
      report_id: 'report-uuid-3',
      status: 'done',
    });

    const result = await purgeTombstones(db as never, RETENTION_DAYS, NOW);

    expect(result.reportsPurged).toBe(1);
    expect(db.reports.has('report-uuid-3')).toBe(false);
  });

  it('does NOT purge a reports row with a running job', async () => {
    await db
      .prepare(
        `INSERT INTO reports (report_id, install_id, client_upload_id, packet_key, report_key, screenshot_key, screenshot_byte_length, status, created_at, expires_at)
         VALUES (?, ?, ?, ?, ?, NULL, 0, 'active', ?, ?)`,
      )
      .bind(
        'report-uuid-4',
        'inst-1',
        'cu-4',
        'reports/report-uuid-4/packet.json',
        'reports/report-uuid-4/report.json',
        THRESHOLD - 10_000,
        THRESHOLD + 86400,
      )
      .run();

    const r = db.reports.get('report-uuid-4');

    if (r) r.deleted_at = THRESHOLD - 1;

    db.seedCompJob({
      idempotency_key: 'delete_objects:key-4',
      job_type: 'delete_objects',
      report_id: 'report-uuid-4',
      status: 'running',
    });

    const result = await purgeTombstones(db as never, RETENTION_DAYS, NOW);

    expect(result.reportsPurged).toBe(0);
    expect(db.reports.has('report-uuid-4')).toBe(true);
  });

  it('does NOT purge a live reports row (deleted_at IS NULL)', async () => {
    await db
      .prepare(
        `INSERT INTO reports (report_id, install_id, client_upload_id, packet_key, report_key, screenshot_key, screenshot_byte_length, status, created_at, expires_at)
         VALUES (?, ?, ?, ?, ?, NULL, 0, 'active', ?, ?)`,
      )
      .bind(
        'report-live',
        'inst-1',
        'cu-live',
        'reports/report-live/packet.json',
        'reports/report-live/report.json',
        THRESHOLD - 10_000,
        THRESHOLD + 86400,
      )
      .run();

    // deleted_at is null by default from INSERT branch

    const result = await purgeTombstones(db as never, RETENTION_DAYS, NOW);

    expect(result.reportsPurged).toBe(0);
    expect(db.reports.has('report-live')).toBe(true);
  });

  // --- combined + observability ---

  it('returns objectsPurged=0 and reportsPurged=0 when nothing qualifies', async () => {
    db.seedObject({ id: 1, report_id: null, deleted_at: null }); // live

    const result = await purgeTombstones(db as never, RETENTION_DAYS, NOW);

    expect(result).toEqual({ objectsPurged: 0, reportsPurged: 0 });
  });

  it('emits a structured console.log purge-count event', async () => {
    db.seedObject({ id: 1, report_id: 'rpt-1', deleted_at: THRESHOLD - 1 });

    await purgeTombstones(db as never, RETENTION_DAYS, NOW);

    const calls = consoleSpy.mock.calls.map((c) => String(c[0]));

    expect(calls.some((s) => s.includes('"event":"r2_tombstone_purge"'))).toBe(true);
    expect(calls.some((s) => s.includes('"objectsPurged":1'))).toBe(true);
    expect(calls.some((s) => s.includes('"reportsPurged":0'))).toBe(true);
  });
});
