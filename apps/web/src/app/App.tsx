import { useEffect, useState } from 'react';
import { validateSharePayload } from '@qa-assistant/shared/share';

import {
  fetchReportShare,
  fetchScreenshotBlob,
  revokeInstall,
} from '../features/fetch-report/api/report-api';
import {
  isUninstallRoute,
  readReportRoute,
  readUninstallParams,
} from '../features/fetch-report/model/report-route';
import { tokenForReport } from '../features/fetch-report/lib/token';
import type { ViewState } from '../shared/model/view-state';
import { Home } from '../views/home/ui/Home';
import { ReportView } from '../views/report/ui/ReportView';
import { UninstallView } from '../views/uninstall/ui/UninstallView';
import '../styles.css';

function App() {
  const [viewState, setViewState] = useState<ViewState>({ status: 'home' });
  const [activeIndex, setActiveIndex] = useState(1);
  const [notice, setNotice] = useState('');
  const [screenshotObjectUrl, setScreenshotObjectUrl] = useState<string | null>(null);
  const [isScreenshotLoading, setIsScreenshotLoading] = useState(false);

  /**
   * @when    리포트 공유 URL 또는 확장 프로그램 삭제 URL로 웹 앱이 열릴 때
   * @expect  fragment token은 즉시 숨기고, 리포트 조회 또는 설치 해제를 수행한다.
   * @clear   생성한 screenshot blob URL
   */
  useEffect(() => {
    if (isUninstallRoute(window.location.pathname)) {
      const params = readUninstallParams(window.location.hash);

      window.history.replaceState(
        null,
        document.title,
        `${window.location.pathname}${window.location.search}`,
      );

      if (!params) {
        setViewState({
          status: 'uninstallError',
          displayName: null,
          message: '등록 해제 정보가 올바르지 않습니다.',
        });

        return undefined;
      }

      let isCancelled = false;

      setViewState({
        status: 'uninstalling',
        displayName: params.displayName,
      });

      void revokeInstall(params.installId, params.uninstallToken, params.apiEndpoint)
        .then(() => {
          if (isCancelled) return;

          setViewState({
            status: 'uninstallSuccess',
            displayName: params.displayName,
          });
        })
        .catch((error: Error) => {
          if (isCancelled) return;

          setViewState({
            status: 'uninstallError',
            displayName: params.displayName,
            message: error.message || '등록 해제에 실패했습니다.',
          });
        });

      return () => {
        isCancelled = true;
      };
    }

    const route = readReportRoute(window.location.pathname);

    if (!route) {
      setViewState({ status: 'home' });

      return undefined;
    }

    const token = tokenForReport(route.reportId);

    if (!token) {
      setViewState({
        status: 'error',
        reportId: route.reportId,
        message: '공유 URL을 다시 열어 주세요. 현재 세션에는 접근 토큰이 없습니다.',
      });

      return undefined;
    }

    let objectUrl: string | null = null;
    let isCancelled = false;

    setViewState({ status: 'loading', reportId: route.reportId });

    void fetchReportShare(route.reportId, token)
      .then(async (payload) => {
        if (!validateSharePayload(payload)) {
          throw new Error('리포트 데이터 형식이 올바르지 않습니다.');
        }

        if (!isCancelled) {
          setViewState({
            status: 'ready',
            reportId: route.reportId,
            token,
            payload,
          });
          setActiveIndex(payload.packet.annotations?.[0]?.index || 1);
          setIsScreenshotLoading(payload.metadata.hasScreenshot);
        }

        if (!payload.metadata.hasScreenshot) return;

        try {
          const screenshot = await fetchScreenshotBlob(route.reportId, token);

          objectUrl = URL.createObjectURL(screenshot);

          if (!isCancelled) {
            setScreenshotObjectUrl(objectUrl);
            setIsScreenshotLoading(false);
          } else {
            URL.revokeObjectURL(objectUrl);
          }
        } catch {
          if (!isCancelled) {
            setIsScreenshotLoading(false);
            setNotice(
              '스크린샷을 불러오지 못했습니다. 리포트 내용은 계속 확인할 수 있습니다.',
            );
          }
        }
      })
      .catch((error: Error) => {
        if (isCancelled) return;

        setViewState({
          status: 'error',
          reportId: route.reportId,
          message: error.message || '리포트를 불러오지 못했습니다.',
        });
      });

    return () => {
      isCancelled = true;

      if (objectUrl) URL.revokeObjectURL(objectUrl);
    };
  }, []);

  if (viewState.status === 'home') return <Home />;

  if (viewState.status === 'uninstalling') {
    return <UninstallView displayName={viewState.displayName} status="loading" />;
  }

  if (viewState.status === 'uninstallSuccess') {
    return <UninstallView displayName={viewState.displayName} status="success" />;
  }

  if (viewState.status === 'uninstallError') {
    return (
      <UninstallView
        displayName={viewState.displayName}
        message={viewState.message}
        status="error"
      />
    );
  }

  return (
    <ReportView
      activeIndex={activeIndex}
      isScreenshotLoading={isScreenshotLoading}
      notice={notice}
      screenshotObjectUrl={screenshotObjectUrl}
      viewState={viewState}
      onSelectAnnotation={setActiveIndex}
      onSetNotice={setNotice}
    />
  );
}

export default App;
