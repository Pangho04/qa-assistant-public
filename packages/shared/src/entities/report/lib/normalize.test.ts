import { describe, expect, it } from 'vitest';

import { normalizePacket } from './normalize';
import { redactPii } from '../../../shared/lib/redact';

describe('normalize severity/expected/actual', () => {
  it('normalizes new annotation fields and rejects invalid severity', () => {
    const n = normalizePacket({
      annotations: [
        {
          index: 1,
          memo: 'm',
          severity: 'blocker',
          expectedResult: '버튼 활성',
          actualResult: '회색',
          element: { selector: '#x' },
        },
        {
          index: 2,
          memo: 'm2',
          severity: 'bogus' as never,
          element: { selector: '#y' },
        },
      ],
    });

    expect(n.annotations[0].severity).toBe('blocker');
    expect(n.annotations[0].expectedResult).toBe('버튼 활성');
    expect(n.annotations[0].actualResult).toBe('회색');
    expect(n.annotations[1].severity).toBeNull();
  });
});

describe('attribute whitelist + PII redaction', () => {
  it('drops non-whitelisted keys and redacts PII in attributes', () => {
    const n = normalizePacket({
      element: {
        selector: '#x',
        attributes: {
          'data-testid': 'submit',
          value: 'hunter2',
          'data-token': 'eyJhbGc.eyJzdWIi.SflKxw',
          title: 'mail me@example.com',
        },
      },
    });

    expect(n.element.attributes['data-testid']).toBe('submit');
    expect(n.element.attributes.value).toBeUndefined();
    expect(n.element.attributes['data-token']).toBeUndefined();
    expect(n.element.attributes.title).toBe('mail [redacted-email]');
  });

  it('redactPii masks email, JWT, long digits; passes through clean text', () => {
    expect(redactPii('me@example.com')).toBe('[redacted-email]');
    expect(redactPii('card 4111111111111111 ok')).toBe('card [redacted-number] ok');
    expect(redactPii('eyJhbGc.eyJzdWIi.SflKxw')).toBe('[redacted-token]');
    expect(redactPii(null)).toBeNull();
    expect(redactPii('plain')).toBe('plain');
  });

  it('redacts PII inside reactFiber.props and domContext text', () => {
    const n = normalizePacket({
      element: {
        selector: '#x',
        reactFiber: { nearestComponent: 'C', props: { email: 'me@example.com' } },
        domContext: { parent: { text: 'token eyJa.eyJb.eyJc' } },
      },
    });

    expect(n.element.reactFiber?.props?.email).toBe('[redacted-email]');
    expect(n.element.domContext.parent?.text).toBe('token [redacted-token]');
  });
});
