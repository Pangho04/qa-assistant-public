import type {
  NormalizedQaAnnotation,
  NormalizedQaPacket,
  QaCapturePacket,
  QaReport,
} from '../../../types';

import { normalizePacket } from './normalize';
import { markdownList } from './markdown';
import { clip, markdownJson, sanitizeMarkdownText } from '../../../shared/lib/sanitize';

type ClaudeCodeReportInput = QaReport | string | null | undefined;

type ClaudeCodeMarkdownOptions = {
  annotationIndex?: number;
};

function textOr(value: unknown, fallback: string, max: number): string {
  const clipped = clip(value, max);

  return typeof clipped === 'string' && clipped ? clipped : fallback;
}

export function reportForClaudeCode(report: ClaudeCodeReportInput): QaReport | null {
  return report && typeof report !== 'string' ? report : null;
}

export function packetForClaudeCode(
  report: ClaudeCodeReportInput,
  packet?: QaCapturePacket,
): NormalizedQaPacket {
  const structuredReport = reportForClaudeCode(report);

  if (packet) return normalizePacket(packet);

  if (structuredReport) return structuredReport.packet;

  return normalizePacket(packet);
}

export function annotationDeveloperSummary(
  annotation: NormalizedQaAnnotation,
  hint?: string,
): string[] {
  const { element } = annotation;
  const { reactFiber } = element;

  return [
    `### ${annotation.index}. ${annotationHeadingFor(annotation)}`,
    `- 디자이너 메모: ${sanitizeMarkdownText(annotation.memo || '없음')}`,
    `- 심각도: ${annotation.severity || '미지정'}`,
    `- 기대 결과: ${sanitizeMarkdownText(annotation.expectedResult || '미입력')}`,
    `- 실제 결과: ${sanitizeMarkdownText(annotation.actualResult || '미입력')}`,
    `- 제안 힌트: ${sanitizeMarkdownText(hint || '아래 selector/style/component 정보를 기준으로 수정 지점을 찾으세요.')}`,
    `- selector: ${element.selector || '없음'}`,
    `- tag: ${element.tag || '없음'}`,
    `- text: ${sanitizeMarkdownText(element.text || '없음')}`,
    `- 위치(rect): x=${element.rect.x || 0}, y=${element.rect.y || 0}, width=${
      element.rect.width || 0
    }, height=${element.rect.height || 0}`,
    `- React component: ${reactFiber?.nearestComponent || '없음'}`,
    `- React owner: ${reactFiber?.ownerComponent || '없음'}`,
    `- React source: ${
      reactFiber?.source?.fileName
        ? `${reactFiber.source.fileName}:${reactFiber.source.lineNumber || 0}`
        : '없음'
    }`,
    '',
    '#### locator 후보',
    markdownJson(element.locators),
    '',
    '#### classNames',
    markdownList(element.classNames),
    '',
    '#### computed style',
    markdownJson(element.style),
    '',
    '#### React props',
    markdownJson(reactFiber?.props || {}),
    '',
    '#### DOM context',
    markdownJson(element.domContext),
  ];
}

function annotationHeadingFor(annotation: NormalizedQaAnnotation): string {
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

export function buildClaudeCodeMarkdown(
  report: ClaudeCodeReportInput,
  packet?: QaCapturePacket,
  options: ClaudeCodeMarkdownOptions = {},
): string {
  const structuredReport = reportForClaudeCode(report);
  const normalized = packetForClaudeCode(report, packet);
  const sourceAnnotations =
    normalized.annotations.length > 0
      ? normalized.annotations
      : [{ index: 1, memo: normalized.memo, element: normalized.element }];
  const annotations =
    typeof options.annotationIndex === 'number'
      ? sourceAnnotations.filter(
          (annotation) => annotation.index === options.annotationIndex,
        )
      : sourceAnnotations;
  const projectName = normalized.projectContext.projectName || '알 수 없는 프로젝트';
  const environment = normalized.projectContext.environment || 'unknown';
  const annotationSections = annotations.flatMap((annotation) => [
    ...annotationDeveloperSummary(
      annotation,
      structuredReport?.implementationHints[annotation.index - 1],
    ),
    '',
  ]);

  return [
    '# Claude Code QA Context',
    '',
    '아래 정보는 QA 선택 도구가 수집한 개발 컨텍스트입니다. 디자이너 메모를 기준으로 어느 컴포넌트의 어느 prop/style/markup을 수정할지 제안하고 구현하세요.',
    '',
    '## 페이지',
    `- URL: ${sanitizeMarkdownText(normalized.page.url || '없음')}`,
    `- 제목: ${sanitizeMarkdownText(normalized.page.title || '없음')}`,
    `- 프로젝트: ${sanitizeMarkdownText(projectName)}`,
    `- 환경: ${environment}`,
    `- 캡처 시각: ${normalized.capturedAt || '없음'}`,
    `- 추가 메모: ${sanitizeMarkdownText(normalized.memo || '없음')}`,
    '- replay 영상 링크: 미제공 (1차 범위)',
    '',
    '## 선택 요소',
    ...annotationSections,
  ]
    .join('\n')
    .trimEnd();
}
