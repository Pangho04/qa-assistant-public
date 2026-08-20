import type {
  NormalizedQaPacket,
  QaCapturePacket,
  ShareableQaReport,
} from '@qa-assistant/shared/types';

import { annotationsFromPacket, annotationsFromState } from './lib/annotations';
import { markerStyle, selectorLabel, viewportSize } from './lib/geometry';
import { emptyStateTitle, resolveRenderState } from './lib/render-state';
import type { ReportRenderState } from './lib/render-state';
import type {
  DisplayAnnotation,
  ReportMapActionLabels,
  ReportMapStatus,
  ReportMapViewProps,
} from './model/types';
import { resolveScreenshotState } from './model/use-screenshot';
import type { ScreenshotState } from './model/use-screenshot';
import { ReportMapView } from './ui/ReportMapView';

export type {
  DisplayAnnotation,
  ReportMapActionLabels,
  ReportMapStatus,
  ReportMapViewProps,
  ReportRenderState,
  ScreenshotState,
};
export {
  annotationsFromPacket,
  annotationsFromState,
  emptyStateTitle,
  markerStyle,
  ReportMapView,
  resolveRenderState,
  resolveScreenshotState,
  selectorLabel,
  viewportSize,
};

function isQaReport(
  report: ShareableQaReport | string | null | undefined,
): report is ShareableQaReport {
  return Boolean(report && typeof report !== 'string' && 'jiraMarkdown' in report);
}

export function reportMarkdown(
  report: ShareableQaReport | string | null | undefined,
): string {
  if (!report) return '';
  if (typeof report === 'string') return report;

  return report.jiraMarkdown;
}

export function pageLabel(
  packet?: NormalizedQaPacket,
  rawPacket?: QaCapturePacket,
): string {
  const url = packet?.page.url || rawPacket?.page?.url || '';

  if (!url) return '알 수 없는 페이지';

  try {
    const parsedUrl = new URL(url);

    return `${parsedUrl.hostname}${parsedUrl.pathname || '/'}`;
  } catch {
    return url;
  }
}

export function titleLabel(
  report: ShareableQaReport | string | null | undefined,
  rawPacket?: QaCapturePacket,
): string {
  if (isQaReport(report)) return report.title;

  return rawPacket?.memo ? `QA: ${rawPacket.memo}` : 'QA 리포트';
}
