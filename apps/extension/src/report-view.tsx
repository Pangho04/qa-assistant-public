import { useCallback, useEffect, useMemo, useState } from 'react';
import { createRoot } from 'react-dom/client';
import {
  ReportMapView,
  annotationsFromState,
  reportMarkdown,
} from '@qa-assistant/report-map';
import { buildClaudeCodeMarkdown } from '@qa-assistant/shared/report';
import type { QaCapturePacket, QaReport } from '@qa-assistant/shared/types';

import './report-view.css';

type StoredState = {
  lastPacket?: QaCapturePacket;
  lastReport?: QaReport | string | null;
};

function firstAnnotationIndex(
  report: QaReport | string | null | undefined,
  packet?: QaCapturePacket,
): number {
  return annotationsFromState(report, packet)[0]?.index || 1;
}

function App() {
  const [storedState, setStoredState] = useState<StoredState>({});
  const [isDeveloperView, setIsDeveloperView] = useState(false);
  const [activeIndex, setActiveIndex] = useState(1);
  const [notice, setNotice] = useState('');
  const report = storedState.lastReport;
  const rawPacket = storedState.lastPacket;
  const screenshot = rawPacket?.screenshot?.dataUrl || null;
  const markdown = useMemo(() => reportMarkdown(report), [report]);

  /**
   * @when    리포트 맵 페이지가 열릴 때
   * @expect  마지막 캡처와 리포트를 불러와 공통 리포트 맵에 전달한다.
   * @clear   -
   */
  useEffect(() => {
    void chrome.storage.local.get(['lastPacket', 'lastReport']).then((state) => {
      const loadedState = state as StoredState;

      setStoredState(loadedState);
      setActiveIndex(
        firstAnnotationIndex(loadedState.lastReport, loadedState.lastPacket),
      );
    });
  }, []);

  const copyMarkdown = useCallback(async () => {
    if (!markdown) return;

    await navigator.clipboard.writeText(markdown);
    setNotice('마크다운을 복사했습니다.');
  }, [markdown]);

  const copyAiPromptMarkdown = useCallback(
    async (annotationIndex: number) => {
      const claudeCodeMarkdown = buildClaudeCodeMarkdown(report, rawPacket, {
        annotationIndex,
      });

      await navigator.clipboard.writeText(claudeCodeMarkdown);
      setNotice(`${annotationIndex}번 AI 프롬프트를 복사했습니다.`);
    },
    [rawPacket, report],
  );

  return (
    <ReportMapView
      isDeveloperView={isDeveloperView}
      notice={notice}
      packet={rawPacket}
      report={report}
      screenshotObjectUrl={screenshot}
      selectedAnnotationIndex={activeIndex}
      onCopyAiPrompt={copyAiPromptMarkdown}
      onCopyMarkdown={copyMarkdown}
      onSelectAnnotation={setActiveIndex}
      onToggleDeveloperView={() => setIsDeveloperView((value) => !value)}
    />
  );
}

createRoot(document.querySelector('#root') as HTMLElement).render(<App />);
