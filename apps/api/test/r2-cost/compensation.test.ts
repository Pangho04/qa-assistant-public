import { beforeEach, describe, expect, it } from 'vitest';

import { MockD1 } from '../helpers/mocks';
import { enqueueCompensationJob } from '../../src/r2-cost/compensation';

describe('enqueueCompensationJob', () => {
  let db: MockD1;

  beforeEach(() => {
    db = new MockD1();
  });

  it('inserts a job with the canonical shape', async () => {
    await enqueueCompensationJob(db as never, {
      idempotencyKey: 'delete_objects:reports/r1/packet.json',
      jobType: 'delete_objects',
      reportId: 'r1',
      objectId: null,
      payloadJson: JSON.stringify({ object_key: 'reports/r1/packet.json' }),
      nowSeconds: 5,
    });

    expect(db.compJobs).toHaveLength(1);
    expect(db.compJobs[0]).toMatchObject({
      idempotency_key: 'delete_objects:reports/r1/packet.json',
      job_type: 'delete_objects',
      report_id: 'r1',
      object_id: null,
      status: 'pending',
    });
  });

  it('is idempotent on a duplicate idempotency_key', async () => {
    const args = {
      idempotencyKey: 'k',
      jobType: 'release_storage_reservation' as const,
      reportId: null,
      objectId: null,
      payloadJson: '{}',
      nowSeconds: 1,
    };

    await enqueueCompensationJob(db as never, args);
    await enqueueCompensationJob(db as never, args);

    expect(db.compJobs).toHaveLength(1);
  });
});
