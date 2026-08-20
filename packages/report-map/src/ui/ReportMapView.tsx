import type {
  NormalizedQaPacket,
  QaCapturePacket,
  ShareableQaReport,
} from '@qa-assistant/shared/types';

import { safeHttpUrl } from '@qa-assistant/shared/share';

import { annotationsFromState } from '../lib/annotations';
import { viewportSize } from '../lib/geometry';
import { resolveRenderState } from '../lib/render-state';
import type { ReportMapViewProps } from '../model/types';
import { resolveScreenshotState } from '../model/use-screenshot';

import { ActionBar } from './ActionBar';
import { AnnotationOverlay } from './AnnotationOverlay';
import { EmptyState } from './EmptyState';
import { HeaderAction } from './HeaderAction';
import { LoadingState } from './LoadingState';
import { ScreenshotLayer } from './ScreenshotLayer';

function isQaReport(
  report: ShareableQaReport | string | null | undefined,
): report is ShareableQaReport {
  return Boolean(report && typeof report !== 'string' && 'jiraMarkdown' in report);
}

function normalizedPacketFromReport(
  report: ShareableQaReport | string | null | undefined,
): NormalizedQaPacket | undefined {
  return isQaReport(report) ? report.packet : undefined;
}

function reportMarkdownValue(
  report: ShareableQaReport | string | null | undefined,
): string {
  if (!report) return '';
  if (typeof report === 'string') return report;

  return report.jiraMarkdown;
}

function originalPageHref(
  report: ShareableQaReport | string | null | undefined,
  packet?: QaCapturePacket,
) {
  const normalizedPacket = normalizedPacketFromReport(report);

  return safeHttpUrl(normalizedPacket?.page.url || packet?.page?.url || '');
}

function projectLabel(
  report: ShareableQaReport | string | null | undefined,
  packet?: QaCapturePacket,
) {
  const normalizedPacket = normalizedPacketFromReport(report);
  const projectName =
    normalizedPacket?.projectContext.projectName ||
    packet?.projectContext?.projectName ||
    '프로젝트 미확인';
  const environment =
    normalizedPacket?.projectContext.environment ||
    packet?.projectContext?.environment ||
    'unknown';

  return `${projectName} / ${environment}`;
}

function pageLabel(packet?: NormalizedQaPacket, rawPacket?: QaCapturePacket): string {
  const url = packet?.page.url || rawPacket?.page?.url || '';

  if (!url) return '알 수 없는 페이지';

  try {
    const parsedUrl = new URL(url);

    return `${parsedUrl.hostname}${parsedUrl.pathname || '/'}`;
  } catch {
    return url;
  }
}

function titleLabel(
  report: ShareableQaReport | string | null | undefined,
  rawPacket?: QaCapturePacket,
): string {
  if (isQaReport(report)) return report.title;

  return rawPacket?.memo ? `QA: ${rawPacket.memo}` : 'QA 리포트';
}

export function ReportMapView({
  report,
  packet,
  screenshotObjectUrl,
  isScreenshotLoading,
  selectedAnnotationIndex,
  isDeveloperView,
  status = 'ready',
  notice = '',
  errorMessage,
  actionLabels,
  onSelectAnnotation,
  onToggleDeveloperView,
  onCopyMarkdown,
  onCopyAiPrompt,
}: ReportMapViewProps) {
  const normalizedPacket = normalizedPacketFromReport(report);
  const annotations = annotationsFromState(report, packet);
  const viewport = viewportSize(normalizedPacket, packet);
  const markdown = reportMarkdownValue(report);
  const href = originalPageHref(report, packet);
  const renderState = resolveRenderState(status, annotations.length);
  const screenshotState = resolveScreenshotState(
    screenshotObjectUrl,
    isScreenshotLoading,
  );

  if (renderState === 'loading') {
    return <LoadingState />;
  }

  if (renderState === 'empty') {
    return <EmptyState message={errorMessage} status={status} />;
  }

  return (
    <main className="min-h-screen bg-[#07080d] text-slate-100">
      <header className="sticky top-0 z-30 border-b border-slate-800 bg-[#111318]/95 px-6 py-4 backdrop-blur">
        <div className="flex items-start justify-between gap-5">
          <div className="min-w-0">
            <p className="text-xs font-bold text-blue-300">QA Report Map</p>
            <h1 className="mt-1 whitespace-normal break-words text-xl font-black">
              {titleLabel(report, packet)}
            </h1>
            <p className="mt-1 whitespace-normal break-words text-xs text-slate-400">
              {pageLabel(normalizedPacket, packet)} · {projectLabel(report, packet)}
            </p>
          </div>

          <div className="flex shrink-0 items-center gap-2">
            {notice ? (
              <span className="rounded-full bg-emerald-500/15 px-3 py-2 text-xs font-bold text-emerald-300">
                {notice}
              </span>
            ) : null}
            <button
              className="cursor-pointer rounded-full bg-blue-500 px-4 py-2 text-xs font-black text-white transition hover:bg-blue-400 active:bg-blue-300 focus-visible:outline focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-blue-400"
              type="button"
              onClick={onToggleDeveloperView}
            >
              {isDeveloperView
                ? actionLabels?.normalView || '일반 뷰'
                : actionLabels?.developerView || '개발자 뷰'}
            </button>
            {href ? (
              <a
                className="rounded-full border border-slate-700 px-4 py-2 text-xs font-bold text-slate-200 transition hover:border-blue-400 hover:bg-slate-800 active:bg-slate-700 focus-visible:outline focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-blue-400"
                href={href}
                rel="noopener noreferrer"
                target="_blank"
              >
                {actionLabels?.originalPage || '원본 페이지'}
              </a>
            ) : null}
            <HeaderAction disabled={!markdown} onClick={onCopyMarkdown}>
              {actionLabels?.copyMarkdown || '마크다운 복사'}
            </HeaderAction>
          </div>
        </div>
      </header>

      <section className="grid grid-cols-[minmax(0,1fr)_420px] gap-5 px-6 py-5">
        <div className="min-h-[720px] rounded-md border border-slate-800 bg-[#111318] p-5">
          <div
            className="relative mx-auto w-full max-w-[1440px] overflow-hidden rounded border border-slate-700 bg-slate-950"
            style={{ aspectRatio: `${viewport.width} / ${viewport.height}` }}
          >
            <ScreenshotLayer
              screenshotObjectUrl={screenshotObjectUrl}
              state={screenshotState}
            />
            <AnnotationOverlay
              annotations={annotations}
              selectedAnnotationIndex={selectedAnnotationIndex}
              viewport={viewport}
              onSelectAnnotation={onSelectAnnotation}
            />
          </div>
        </div>

        <ActionBar
          actionLabels={actionLabels}
          annotations={annotations}
          isDeveloperView={isDeveloperView}
          selectedAnnotationIndex={selectedAnnotationIndex}
          onCopyAiPrompt={onCopyAiPrompt}
          onSelectAnnotation={onSelectAnnotation}
        />
      </section>
    </main>
  );
}
