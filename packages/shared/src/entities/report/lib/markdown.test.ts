import { describe, expect, it } from 'vitest';

import { buildClaudeCodeMarkdown } from './claude-code';
import { parseAiReport } from './parse';

describe('markdown injection sanitize', () => {
  it('neutralizes user-injected backticks while keeping legit json fences', () => {
    const md = buildClaudeCodeMarkdown(null, {
      annotations: [
        {
          index: 1,
          memo: 'evil ``` injected',
          element: { selector: '#x', text: 'more ``` text' },
        },
      ],
    });

    expect(md).toContain('evil ˋˋˋ injected'); // user 백틱 중화
    expect(md).not.toContain('evil ```'); // raw 트리플 백틱 제거
    expect(md).toContain('```json'); // 합법 코드펜스 보존
  });
});

describe('jiraMarkdown completeness', () => {
  const packet = {
    page: { url: 'https://x.test/p' },
    projectContext: { environment: 'development' as const },
    viewport: { width: 1280, height: 800 },
    annotations: [
      {
        index: 1,
        memo: 'm',
        severity: 'major' as const,
        expectedResult: '활성',
        actualResult: '회색',
        element: { selector: '#x' },
      },
    ],
  };

  it('includes title, suspectedCause, AC checklist, env, severity, expected/actual', () => {
    const report = parseAiReport(
      JSON.stringify({
        title: 'T제목',
        summary: 'S요약',
        suspectedCause: 'C원인가능성',
        implementationHints: ['H힌트'],
        acceptanceCriteria: ['A검증조건'],
      }),
      packet,
    );

    expect(report.jiraMarkdown).toContain('# T제목');
    expect(report.jiraMarkdown).toContain('C원인가능성');
    expect(report.jiraMarkdown).toContain('- [ ] A검증조건');
    expect(report.jiraMarkdown).toContain('development');
    expect(report.jiraMarkdown).toContain('1280x800');
    expect(report.jiraMarkdown).toContain('major');
    expect(report.jiraMarkdown).toContain('기대: 활성');
    expect(report.jiraMarkdown).toContain('실제: 회색');
  });
});
