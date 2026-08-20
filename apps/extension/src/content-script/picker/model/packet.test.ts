import { describe, expect, it } from 'vitest';

import { buildCapturePacket } from './packet';

describe('buildCapturePacket', () => {
  it('preserves severity/expected/actual on annotations', () => {
    const packet = buildCapturePacket(
      [
        {
          index: 1,
          memo: 'btn off',
          severity: 'major',
          expectedResult: '활성',
          actualResult: '회색',
          element: { selector: '#x' },
        },
      ],
      { environment: 'development' },
      {
        url: 'https://x.test/p',
        title: 'T',
        viewport: { width: 1280, height: 800, devicePixelRatio: 2 },
        capturedAt: '2026-06-03T00:00:00.000Z',
      },
    );

    expect(packet.annotations?.[0].severity).toBe('major');
    expect(packet.annotations?.[0].expectedResult).toBe('활성');
    expect(packet.viewport).toMatchObject({ width: 1280 });
  });
});
