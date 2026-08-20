import { expect, it } from 'vitest';

import { buildClaudeCodeMarkdown } from './claude-code';
import { buildFallbackReport } from './fallback';

it('fallback and claude-code markdown surface severity and expected/actual', () => {
  const testPacket = {
    annotations: [
      {
        index: 1,
        memo: 'm',
        severity: 'blocker' as const,
        expectedResult: '활성',
        actualResult: '회색',
        element: { selector: '#x' },
      },
    ],
  };
  const fb = buildFallbackReport(testPacket);
  const cc = buildClaudeCodeMarkdown(fb, testPacket);

  expect(fb.jiraMarkdown).toContain('blocker');
  expect(cc).toContain('blocker');
  expect(cc).toContain('활성');
});
