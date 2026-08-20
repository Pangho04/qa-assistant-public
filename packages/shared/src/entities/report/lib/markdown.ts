import type {
  NormalizedQaAnnotation,
  NormalizedQaPacket,
  QaReport,
} from '../../../types';

import { clip, sanitizeMarkdownText } from '../../../shared/lib/sanitize';

type MarkdownReportInput = Omit<QaReport, 'jiraMarkdown' | 'packet'>;

function textOr(value: unknown, fallback: string, max: number): string {
  const clipped = clip(value, max);

  return typeof clipped === 'string' && clipped ? clipped : fallback;
}

function annotationHeading(annotation: NormalizedQaAnnotation): string {
  const component =
    annotation.element.reactFiber?.nearestComponent ||
    annotation.element.componentHint?.component;

  if (component) return component;

  const locator = annotation.element.locators[0];

  if (locator) return `${locator.kind}: ${locator.value}`;

  if (annotation.element.text)
    return sanitizeMarkdownText(textOr(annotation.element.text, '', 60));

  if (annotation.element.selector) return textOr(annotation.element.selector, '', 100);

  return annotation.element.tag || '선택 요소';
}

function annotationIssueText(
  report: MarkdownReportInput,
  annotation: NormalizedQaAnnotation,
): string {
  return annotation.memo || report.summary || '리뷰어 요청 사항 없음';
}

function annotationSuggestionText(report: MarkdownReportInput, index: number): string {
  return (
    report.implementationHints[index] ||
    report.suspectedCause ||
    '요청 사항에 맞게 해당 요소의 스타일, 간격, 문구, 동작을 조정합니다.'
  );
}

function severityLabel(annotation: NormalizedQaAnnotation): string {
  return `심각도: ${annotation.severity || '미지정'}`;
}

function expectedActualLine(annotation: NormalizedQaAnnotation): string | null {
  if (!annotation.expectedResult && !annotation.actualResult) return null;

  return `기대: ${sanitizeMarkdownText(annotation.expectedResult || '미입력')} / 실제: ${sanitizeMarkdownText(
    annotation.actualResult || '미입력',
  )}`;
}

function pageLocationLabel(packet: NormalizedQaPacket): string {
  const pageUrl = packet.page.url || packet.projectContext.matchedUrl;

  if (!pageUrl) return '알 수 없는 도메인의 알 수 없는 페이지';

  try {
    const url = new URL(pageUrl);
    const path = `${url.hostname}${url.pathname || '/'}`;

    return packet.page.title ? `${path} (${packet.page.title})` : path;
  } catch {
    return pageUrl;
  }
}

function overviewText(packet: NormalizedQaPacket): string {
  const projectName = packet.projectContext.projectName || '알 수 없는 프로젝트';
  const environment = packet.projectContext.environment || 'unknown';
  const page = pageLocationLabel(packet);

  return `${projectName} / ${environment} 환경의 ${page}에서 수집된 피드백입니다.`;
}

function environmentLine(packet: NormalizedQaPacket): string {
  const vp = packet.viewport as { width?: number; height?: number };
  const size = vp.width && vp.height ? `${vp.width}x${vp.height}` : '미상';

  return `- 환경: ${packet.projectContext.environment || 'unknown'} · viewport ${size} · ${sanitizeMarkdownText(
    packet.page.url || 'URL 없음',
  )}`;
}

function markdownChecklist(values: string[]): string {
  if (values.length === 0) return '- [ ] 검증 기준 미정';

  return values.map((value) => `- [ ] ${sanitizeMarkdownText(value)}`).join('\n');
}

export function sourceBadge(source: MarkdownReportInput['source']): string {
  if (source === 'ai') return '';

  if (source === 'mixed') return '> ⚠️ 일부 항목은 규칙 기반으로 보완됨\n\n';

  return '> ⚠️ AI 미사용 · 규칙 기반 초안\n\n';
}

export function markdownList(values: string[]): string {
  if (values.length === 0) return '- 없음';

  return values.map((value) => `- ${value}`).join('\n');
}

export function buildMarkdownReport(
  report: MarkdownReportInput,
  packet: NormalizedQaPacket,
): string {
  const annotations =
    packet.annotations.length > 0
      ? packet.annotations
      : [{ index: 1, memo: report.summary, element: packet.element }];
  const sections = annotations.flatMap((annotation, index) =>
    [
      `### ${index + 1}. ${sanitizeMarkdownText(annotationHeading(annotation))}`,
      severityLabel(annotation),
      `이슈: ${sanitizeMarkdownText(annotationIssueText(report, annotation))}`,
      expectedActualLine(annotation),
      `제안: ${sanitizeMarkdownText(annotationSuggestionText(report, index))}`,
      '',
    ].filter((line): line is string => line !== null),
  );

  return [
    `${sourceBadge(report.source)}# ${sanitizeMarkdownText(report.title)}`,
    '',
    '## 개요',
    overviewText(packet),
    `- 추정 원인: ${sanitizeMarkdownText(report.suspectedCause || '확인 필요')}`,
    environmentLine(packet),
    '',
    ...sections,
    '## 검증 기준',
    markdownChecklist(report.acceptanceCriteria),
  ]
    .join('\n')
    .trimEnd();
}

export type { MarkdownReportInput };
