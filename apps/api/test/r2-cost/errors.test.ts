import { describe, expect, it } from 'vitest';

import { classifyD1Error, retryAfterHeaders } from '../../src/r2-cost/errors';

describe('classifyD1Error', () => {
  it('maps busy/timeout/locked to 503 r2_busy', () => {
    ['Database is busy', 'query timeout', 'database is locked'].forEach((msg) => {
      const v = classifyD1Error(new Error(msg));

      expect(v.status).toBe(503);
      expect(v.code).toBe('r2_busy');
      expect(v.retryable).toBe(true);
    });
  });

  it('maps a connection/network error to 503 r2_busy', () => {
    const v = classifyD1Error(new Error('Network connection lost'));

    expect(v.status).toBe(503);
    expect(v.code).toBe('r2_busy');
  });

  it('maps UNIQUE constraint to 500 r2_internal_error', () => {
    const v = classifyD1Error(
      new Error('UNIQUE constraint failed: r2_objects.object_key'),
    );

    expect(v.status).toBe(500);
    expect(v.code).toBe('r2_internal_error');
    expect(v.retryable).toBe(false);
  });

  it('defaults unknown errors to 500 r2_internal_error (never transient)', () => {
    const v = classifyD1Error(new Error('something weird'));

    expect(v.status).toBe(500);
    expect(v.code).toBe('r2_internal_error');
  });
});

// ── Fix 3: retryAfterHeaders returns Retry-After: 1 for 503 r2_busy ────────
describe('retryAfterHeaders', () => {
  it('returns { Retry-After: 1 } when status is 503', () => {
    const cls = classifyD1Error(new Error('Database is busy'));

    expect(cls.status).toBe(503);

    const extra = retryAfterHeaders(cls.status);

    expect(extra['Retry-After']).toBe('1');
  });

  it('returns empty object for non-503 status', () => {
    const cls = classifyD1Error(new Error('something weird'));

    expect(cls.status).toBe(500);

    const extra = retryAfterHeaders(cls.status);

    expect(extra).toEqual({});
  });
});
