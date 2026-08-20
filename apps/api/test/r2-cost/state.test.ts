import { beforeEach, describe, expect, it } from 'vitest';

import { MockD1 } from '../helpers/mocks';
import { stateErrorPreflight } from '../../src/r2-cost/state';

describe('stateErrorPreflight', () => {
  let db: MockD1;

  beforeEach(() => {
    db = new MockD1();
  });

  it('returns ok=true when the storage singleton exists', async () => {
    db.seedStorageUsage('qa-assistant-reports', 0, 0);

    expect(await stateErrorPreflight(db as never, 'qa-assistant-reports')).toEqual({
      ok: true,
    });
  });

  it('returns ok=false when the storage singleton is missing', async () => {
    expect(await stateErrorPreflight(db as never, 'qa-assistant-reports')).toEqual({
      ok: false,
    });
  });
});
