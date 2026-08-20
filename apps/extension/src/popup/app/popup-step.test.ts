import { describe, expect, it } from 'vitest';

import { deriveStep } from './popup-step';

describe('deriveStep', () => {
  it('returns loading when isDrafting is true', () => {
    expect(deriveStep({ isDrafting: true, showReport: false, hasReport: false })).toBe(
      'loading',
    );
  });

  it('returns loading when isDrafting is true even if showReport and hasReport are true', () => {
    expect(deriveStep({ isDrafting: true, showReport: true, hasReport: true })).toBe(
      'loading',
    );
  });

  it('returns report when not drafting and showReport and hasReport are both true', () => {
    expect(deriveStep({ isDrafting: false, showReport: true, hasReport: true })).toBe(
      'report',
    );
  });

  it('returns compose when not drafting and showReport is false', () => {
    expect(deriveStep({ isDrafting: false, showReport: false, hasReport: true })).toBe(
      'compose',
    );
  });

  it('returns compose when not drafting and hasReport is false', () => {
    expect(deriveStep({ isDrafting: false, showReport: true, hasReport: false })).toBe(
      'compose',
    );
  });
});
