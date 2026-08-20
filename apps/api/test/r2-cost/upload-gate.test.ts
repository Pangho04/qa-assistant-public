import { beforeEach, describe, expect, it } from 'vitest';

import { MockD1 } from '../helpers/mocks';
import {
  buildFinalizeBatch,
  computeClassANeeded,
  computeIncomingBytes,
} from '../../src/r2-cost/upload-gate';

describe('computeIncomingBytes', () => {
  it('sums packet + report bytes', () => {
    const packetBytes = new TextEncoder().encode('{"a":1}').byteLength;
    const reportBytes = new TextEncoder().encode('{"b":2}').byteLength;

    expect(computeIncomingBytes('{"a":1}', '{"b":2}', null)).toBe(
      packetBytes + reportBytes,
    );
  });

  it('adds screenshot bytes when present', () => {
    const packetBytes = new TextEncoder().encode('{"a":1}').byteLength;
    const reportBytes = new TextEncoder().encode('{"b":2}').byteLength;
    const screenshotBytes = 50;

    expect(computeIncomingBytes('{"a":1}', '{"b":2}', screenshotBytes)).toBe(
      packetBytes + reportBytes + screenshotBytes,
    );
  });

  it('returns 0 for empty strings and null screenshot', () => {
    expect(computeIncomingBytes('', '', null)).toBe(0);
  });
});

describe('computeClassANeeded', () => {
  it('returns 2 when screenshot is absent', () => {
    expect(computeClassANeeded(false)).toBe(2);
  });

  it('returns 3 when screenshot is present', () => {
    expect(computeClassANeeded(true)).toBe(3);
  });
});

describe('buildFinalizeBatch', () => {
  let db: MockD1;

  beforeEach(() => {
    db = new MockD1();
    db.seedStorageUsage('qa-assistant-reports', 0, 200);
  });

  it('batch commits: reserved→used, inserts r2_objects rows, sets status=active', async () => {
    const reportId = 'rep-1';
    const nowSeconds = 1_700_000_000;
    const incomingBytes = 200;
    const objects: Array<{
      key: string;
      sizeBytes: number;
      role: 'packet' | 'report' | 'screenshot';
    }> = [
      { key: `reports/${reportId}/packet.json`, sizeBytes: 100, role: 'packet' },
      { key: `reports/${reportId}/report.json`, sizeBytes: 100, role: 'report' },
    ];

    // Seed a report row so the status='active' UPDATE has a target.
    db.reports.set(reportId, {
      report_id: reportId,
      install_id: 'inst-1',
      client_upload_id: 'up-1',
      token_hash: 'th',
      packet_key: objects[0].key,
      report_key: objects[1].key,
      screenshot_key: null,
      schema_version: 1,
      screenshot_content_type: null,
      screenshot_byte_length: null,
      project_name: null,
      environment: null,
      page_url: null,
      status: 'pending',
      created_at: Date.now(),
      expires_at: Date.now() + 86400000,
      revoked_at: null,
      payload_hash: 'ph',
      screenshot_hash: null,
      deleted_at: null,
      cleanup_claimed_at: null,
      cleanup_claim_id: null,
      pinned_at: null,
    });

    const statements = buildFinalizeBatch(db as never, {
      bucketName: 'qa-assistant-reports',
      reportId,
      incomingBytes,
      objects,
      nowSeconds,
    });

    await db.batch(statements as never);

    // reserved→used: reserved should be 0, used should be 200
    const usage = db.getStorageUsage('qa-assistant-reports');

    expect(usage?.reserved_bytes).toBe(0);
    expect(usage?.used_bytes).toBe(200);

    // r2_objects rows inserted
    expect(db.r2Objects).toHaveLength(2);
    expect(db.r2Objects[0]?.object_key).toBe(`reports/${reportId}/packet.json`);
    expect(db.r2Objects[0]?.object_role).toBe('packet');
    expect(db.r2Objects[0]?.report_id).toBe(reportId);
    expect(db.r2Objects[0]?.size_bytes).toBe(100);
    expect(db.r2Objects[0]?.created_at).toBe(nowSeconds);
    expect(db.r2Objects[1]?.object_key).toBe(`reports/${reportId}/report.json`);

    // status='active'
    expect(db.reports.get(reportId)?.status).toBe('active');
  });

  it('batch rolls back entirely if one statement fails (UNIQUE violation on object_key)', async () => {
    // Pre-insert an object with the SAME key the finalize batch will try to write,
    // so the batch's INSERT INTO r2_objects throws a UNIQUE violation → full rollback.
    await db
      .prepare(
        `INSERT INTO r2_objects (report_id, object_key, size_bytes, object_role, created_at)
         VALUES (?, ?, ?, ?, ?)`,
      )
      .bind('rep-0', 'reports/rep-1/packet.json', 50, 'packet', 1)
      .run();

    const statements = buildFinalizeBatch(db as never, {
      bucketName: 'qa-assistant-reports',
      reportId: 'rep-1',
      incomingBytes: 200,
      objects: [
        { key: 'reports/rep-1/packet.json', sizeBytes: 100, role: 'packet' },
        { key: 'reports/rep-1/report.json', sizeBytes: 100, role: 'report' },
      ],
      nowSeconds: 1_700_000_000,
    });

    await expect(db.batch(statements as never)).rejects.toThrow(/UNIQUE/);

    // reserved_bytes must still be 200 (the UPDATE was rolled back)
    expect(db.getStorageUsage('qa-assistant-reports')?.reserved_bytes).toBe(200);
    // only the pre-inserted object exists
    expect(db.r2Objects).toHaveLength(1);
  });
});
