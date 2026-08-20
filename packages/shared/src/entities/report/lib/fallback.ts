import type { NormalizedQaAnnotation, QaCapturePacket, QaReport } from '../../../types';

import { normalizePacket } from './normalize';
import { buildMarkdownReport } from './markdown';
import type { MarkdownReportInput } from './markdown';
import { clip } from '../../../shared/lib/sanitize';

function textOr(value: unknown, fallback: string, max: number): string {
  const clipped = clip(value, max);

  return typeof clipped === 'string' && clipped ? clipped : fallback;
}

function annotationTargetLabel(annotation: NormalizedQaAnnotation): string {
  const locator = annotation.element.locators[0];

  if (locator) return `${locator.kind}=${locator.value}`;

  const component =
    annotation.element.reactFiber?.nearestComponent ||
    annotation.element.componentHint?.component;

  if (component) return `component=${component}`;

  if (annotation.element.text) {
    return `text="${textOr(annotation.element.text, '', 80)}"`;
  }

  return `selector=${textOr(annotation.element.selector, '알 수 없는 selector', 160)}`;
}

export function buildFallbackReport(packet: QaCapturePacket): QaReport {
  const normalized = normalizePacket(packet);
  const firstAnnotation = normalized.annotations[0];
  const fallbackSelector =
    firstAnnotation?.element.selector ||
    normalized.element.selector ||
    '알 수 없는 selector';
  const titleSeed =
    normalized.memo || firstAnnotation?.memo || `${fallbackSelector} 검토`;
  const title = `QA: ${titleSeed.slice(0, 64)}`;

  const report: MarkdownReportInput = {
    source: 'fallback',
    title,
    summary:
      normalized.memo ||
      firstAnnotation?.memo ||
      `${fallbackSelector} 영역에 대한 리뷰어 피드백입니다.`,
    suspectedCause:
      'AI를 사용할 수 없어 캡처된 selector, 레이아웃, 스타일 정보를 검토 시작점으로 사용합니다.',
    implementationHints: [
      ...normalized.annotations.map((annotation) => {
        const target = annotationTargetLabel(annotation);
        const memo = annotation.memo || '코멘트 없음';

        return `${target} 영역을 리뷰어 요청 "${memo}"에 맞게 조정합니다.`;
      }),
      '간격, 크기, 타이포그래피, 정렬을 디자인 기준과 비교합니다.',
      '수정 후 같은 viewport에서 변경 결과를 확인합니다.',
    ],
    acceptanceCriteria:
      normalized.annotations.length > 0
        ? normalized.annotations.map(
            (annotation) =>
              `${annotation.index}번 요소의 코멘트가 반영되고 같은 viewport에서 검증됩니다.`,
          )
        : ['선택한 요소가 기대한 디자인 상태와 일치합니다.'],
  };

  return {
    ...report,
    jiraMarkdown: buildMarkdownReport(report, normalized),
    packet: normalized,
  };
}
