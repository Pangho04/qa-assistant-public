/**
 * reportToMarkdown 동작 잠금 테스트.
 * popup.tsx의 thin wrapper는 공유 reportMarkdown을 호출하되
 * jiraMarkdown이 없는 경우(실제로는 QaReport 타입에서 발생 불가) JSON fallback을 추가한다.
 */
import { describe, expect, it } from 'vitest';

import { reportMarkdown } from '@qa-assistant/report-map';
import type { QaReport } from '@qa-assistant/shared/types';

/** popup.tsx 내 reportToMarkdown 구현을 그대로 복사한 참조 구현 */
function reportToMarkdown(report: QaReport | string | null | undefined): string {
  if (!report) return '';
  if (typeof report === 'string') return report;

  const md = reportMarkdown(report);
  if (md) return md;

  return JSON.stringify(report, null, 2);
}

const minimalReport = {
  source: 'ai',
  title: '버그 리포트',
  summary: '요약',
  suspectedCause: '원인',
  implementationHints: [],
  acceptanceCriteria: [],
  jiraMarkdown: '# 버그',
  packet: null,
} as unknown as QaReport;

describe('reportToMarkdown (popup fallback behavior)', () => {
  it('returns empty string for null/undefined', () => {
    expect(reportToMarkdown(null)).toBe('');
    expect(reportToMarkdown(undefined)).toBe('');
  });

  it('returns string report as-is', () => {
    expect(reportToMarkdown('plain string')).toBe('plain string');
  });

  it('returns jiraMarkdown when present', () => {
    expect(reportToMarkdown(minimalReport)).toBe('# 버그');
  });

  it('JSON fallback when jiraMarkdown is falsy (corrupt/legacy data)', () => {
    const corruptReport = { ...minimalReport, jiraMarkdown: '' } as QaReport;
    const result = reportToMarkdown(corruptReport);

    expect(result).toBe(JSON.stringify(corruptReport, null, 2));
  });
});
