import { useCallback, useMemo, useState } from 'react';
import { ReportMapView, reportMarkdown } from '@qa-assistant/report-map';
import { buildClaudeCodeMarkdown } from '@qa-assistant/shared/report';

import type { ViewState } from '../../../shared/model/view-state';

type ReportViewState = Extract<ViewState, { status: 'loading' | 'error' | 'ready' }>;

export type ReportViewProps = {
  activeIndex: number;
  isScreenshotLoading: boolean;
  notice: string;
  screenshotObjectUrl: string | null;
  viewState: ReportViewState;
  onSelectAnnotation: (index: number) => void;
  onSetNotice: (notice: string) => void;
};

export function ReportView({
  activeIndex,
  isScreenshotLoading,
  notice,
  screenshotObjectUrl,
  viewState,
  onSelectAnnotation,
  onSetNotice,
}: ReportViewProps) {
  const [isDeveloperView, setIsDeveloperView] = useState(false);

  const payload = viewState.status === 'ready' ? viewState.payload : undefined;
  const markdown = useMemo(() => reportMarkdown(payload?.report), [payload?.report]);

  const copyMarkdown = useCallback(async () => {
    if (!markdown) return;

    await navigator.clipboard.writeText(markdown);
    onSetNotice('마크다운을 복사했습니다.');
  }, [markdown, onSetNotice]);

  const copyAiPrompt = useCallback(
    async (annotationIndex: number) => {
      if (!payload) return;

      await navigator.clipboard.writeText(
        buildClaudeCodeMarkdown(payload.report, payload.packet, { annotationIndex }),
      );
      onSetNotice(`${annotationIndex}번 AI 프롬프트를 복사했습니다.`);
    },
    [payload, onSetNotice],
  );

  if (viewState.status === 'loading') {
    return (
      <ReportMapView
        isDeveloperView={false}
        report={null}
        screenshotObjectUrl={null}
        selectedAnnotationIndex={1}
        status="loading"
        onCopyAiPrompt={() => undefined}
        onCopyMarkdown={() => undefined}
        onSelectAnnotation={() => undefined}
        onToggleDeveloperView={() => undefined}
      />
    );
  }

  if (viewState.status === 'error') {
    return (
      <ReportMapView
        errorMessage={viewState.message}
        isDeveloperView={false}
        report={null}
        screenshotObjectUrl={null}
        selectedAnnotationIndex={1}
        status="error"
        onCopyAiPrompt={() => undefined}
        onCopyMarkdown={() => undefined}
        onSelectAnnotation={() => undefined}
        onToggleDeveloperView={() => undefined}
      />
    );
  }

  return (
    <ReportMapView
      isDeveloperView={isDeveloperView}
      isScreenshotLoading={isScreenshotLoading}
      notice={notice}
      packet={viewState.payload.packet}
      report={viewState.payload.report}
      screenshotObjectUrl={screenshotObjectUrl}
      selectedAnnotationIndex={activeIndex}
      status="ready"
      onCopyAiPrompt={copyAiPrompt}
      onCopyMarkdown={copyMarkdown}
      onSelectAnnotation={onSelectAnnotation}
      onToggleDeveloperView={() => setIsDeveloperView((value) => !value)}
    />
  );
}
