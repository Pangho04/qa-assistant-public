import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { createRoot } from 'react-dom/client';

import { annotationsFromPacket, reportMarkdown } from '@qa-assistant/report-map';
import type { CreateReportResponse } from '@qa-assistant/shared/share';
import {
  CAPACITY_FULL_MESSAGE,
  REGISTRATION_REQUIRED_MESSAGE,
  normalizeDisplayName,
} from '@qa-assistant/shared/share';
import type { QaAnnotation, QaCapturePacket, QaReport } from '@qa-assistant/shared/types';

import { DEFAULT_API_ENDPOINT, DEFAULT_REPORT_SHARE_ENDPOINT } from '../../config';
import { isRegisteredInstall } from '../../registration';
import type { ShareInstall } from '../../registration';
import { StepCompose } from '../views/compose/StepCompose';
import { StepLoading } from '../views/loading/StepLoading';
import { StepReport } from '../views/report/StepReport';
import { deriveStep } from './popup-step';
import './popup.css';

type StoredState = {
  lastPacket?: QaCapturePacket;
  lastReport?: QaReport | string | null;
  shareEndpoint?: string;
  shareInstall?: ShareInstall;
  lastShare?: ShareState;
};

type SummarizeResponse =
  | { report: QaReport; warning?: string }
  | { error: string }
  | Record<string, never>;

type CreateInstallMessageResponse =
  | { install: ShareInstall }
  | { error: string }
  | Record<string, never>;

type ShareReportMessageResponse =
  | { share: CreateReportResponse }
  | { error: string }
  | Record<string, never>;

type ShareState = Pick<CreateReportResponse, 'reportId' | 'webUrl' | 'expiresAt'> & {
  createdAt: number;
};

/**
 * 공유 reportMarkdown을 호출하되, jiraMarkdown이 없는 레거시/손상 데이터에 대한
 * JSON fallback을 추가한다. QaReport 타입에서는 jiraMarkdown이 항상 string이므로
 * 실제 런타임에서 JSON 경로는 도달 불가이나, 방어 코드로 유지한다.
 */
function reportToMarkdown(report: QaReport | string | null | undefined): string {
  const md = reportMarkdown(report);

  if (md) return md;

  if (!report || typeof report === 'string') return md;

  return JSON.stringify(report, null, 2);
}

function sourceLabel(source: QaReport['source'] | undefined): string {
  if (source === 'ai') return 'AI';
  if (source === 'mixed') return 'AI+규칙 혼합';
  if (source === 'fallback') return '대체 로직';

  return '알 수 없음';
}

const DRAFT_TIMEOUT = Symbol('draft-timeout');

function renumber(annotations: QaAnnotation[]): QaAnnotation[] {
  return annotations.map((annotation, index) => ({
    ...annotation,
    index: index + 1,
  }));
}

function normalizeEndpointInput(endpoint: string): string {
  try {
    const url = new URL(endpoint);

    url.hash = '';
    url.search = '';

    return url.toString().replace(/\/$/, '');
  } catch {
    return endpoint.trim().replace(/\/$/, '');
  }
}

function registrationErrorMessage(error: unknown): string {
  if (!(error instanceof Error)) return '사용자 등록에 실패했습니다.';
  if (error.message === 'capacity_full') return CAPACITY_FULL_MESSAGE;

  return error.message;
}

function App() {
  const [status, setStatus] = useState('대기 중');
  const [lastPacket, setLastPacket] = useState<QaCapturePacket | undefined>();
  const [annotations, setAnnotations] = useState<QaAnnotation[]>([]);
  const [additionalMemo, setAdditionalMemo] = useState('');
  const [reportText, setReportText] = useState('');
  const [lastReport, setLastReport] = useState<QaReport | string | null>(null);
  const [shareEndpoint, setShareEndpoint] = useState(DEFAULT_REPORT_SHARE_ENDPOINT);
  const [shareInstall, setShareInstall] = useState<ShareInstall | undefined>();
  const [lastShare, setLastShare] = useState<ShareState | undefined>();
  const [displayName, setDisplayName] = useState('');
  const [isRegistering, setIsRegistering] = useState(false);
  const [isDrafting, setIsDrafting] = useState(false);
  const [isSharing, setIsSharing] = useState(false);
  const [copyNotice, setCopyNotice] = useState('');
  const [showReport, setShowReport] = useState(false);
  const copyNoticeTimerRef = useRef<number | null>(null);

  const normalizedShareEndpoint = useMemo(
    () => normalizeEndpointInput(shareEndpoint),
    [shareEndpoint],
  );
  const isRegistered = isRegisteredInstall(shareInstall);
  const canDraft = isRegistered && annotations.length > 0 && !isDrafting;
  const packetForDraft = useMemo<QaCapturePacket | undefined>(() => {
    if (!lastPacket) return undefined;

    return {
      ...lastPacket,
      memo: additionalMemo.trim(),
      element: annotations[0]?.element,
      annotations,
    };
  }, [additionalMemo, annotations, lastPacket]);
  const canShare = Boolean(isRegistered && lastReport && packetForDraft && !isSharing);

  const persistPacket = useCallback(async (packet: QaCapturePacket) => {
    setLastPacket(packet);
    setAnnotations(annotationsFromPacket(packet));
    setAdditionalMemo(packet.memo || '');
    setReportText('');
    setLastReport(null);

    await chrome.storage.local.set({ lastPacket: packet, lastReport: null });
  }, []);

  const loadState = useCallback(async () => {
    const {
      lastPacket: loadedPacket,
      lastReport: loadedReport,
      shareEndpoint: loadedShareEndpoint,
      shareInstall: loadedShareInstall,
      lastShare: loadedLastShare,
    } = (await chrome.storage.local.get([
      'lastPacket',
      'lastReport',
      'shareEndpoint',
      'shareInstall',
      'lastShare',
    ])) as StoredState;

    setLastPacket(loadedPacket);
    setAnnotations(annotationsFromPacket(loadedPacket));
    setAdditionalMemo(loadedPacket?.memo || '');
    setReportText(reportToMarkdown(loadedReport));
    setLastReport(loadedReport || null);
    setShareEndpoint(loadedShareEndpoint || DEFAULT_REPORT_SHARE_ENDPOINT);
    setShareInstall(loadedShareInstall);
    setLastShare(loadedLastShare);
    setShowReport(Boolean(loadedReport));
    setDisplayName(loadedShareInstall?.displayName || '');
  }, []);

  /**
   * @when    팝업이 열릴 때
   * @expect  저장된 등록 정보, 선택 요소, 리포트 상태를 화면에 반영한다.
   * @clear   -
   */
  useEffect(() => {
    void loadState();
  }, [loadState]);

  /**
   * @when    팝업이 닫히거나 React 트리가 정리될 때
   * @expect  복사 알림 타이머가 남지 않는다.
   * @clear   복사 알림 타이머
   */
  useEffect(
    () => () => {
      if (copyNoticeTimerRef.current) {
        window.clearTimeout(copyNoticeTimerRef.current);
      }
    },
    [],
  );

  const showCopyNotice = useCallback((message: string) => {
    setCopyNotice(message);

    if (copyNoticeTimerRef.current) {
      window.clearTimeout(copyNoticeTimerRef.current);
    }

    copyNoticeTimerRef.current = window.setTimeout(() => {
      setCopyNotice('');
      copyNoticeTimerRef.current = null;
    }, 1800);
  }, []);

  const registerUser = useCallback(async () => {
    const normalizedName = normalizeDisplayName(displayName);

    if (!normalizedName) {
      setStatus('사용자 이름은 2~30자로 입력해 주세요.');

      return;
    }

    setIsRegistering(true);
    setStatus('사용자 등록 중...');

    try {
      const response = (await chrome.runtime.sendMessage({
        type: 'QA_CREATE_INSTALL',
        endpoint: normalizedShareEndpoint,
        displayName: normalizedName,
      })) as CreateInstallMessageResponse;

      if ('error' in response && response.error) {
        throw new Error(response.error);
      }

      if (!('install' in response)) {
        throw new Error('사용자 등록 응답이 올바르지 않습니다.');
      }

      setShareInstall(response.install);
      setDisplayName(response.install.displayName);
      setStatus(
        response.install.uninstallWarning
          ? '등록 완료. 단, 삭제 시 자동 해제 URL 등록은 실패했습니다.'
          : '사용자 등록 완료',
      );

      await loadState();
    } catch (error) {
      setStatus(registrationErrorMessage(error));
    } finally {
      setIsRegistering(false);
    }
  }, [displayName, loadState, normalizedShareEndpoint]);

  const pickElement = useCallback(async () => {
    setStatus('페이지에서 여러 요소를 선택하세요.');

    const response = (await chrome.runtime.sendMessage({
      type: 'QA_START_PICK',
    })) as { error?: string };

    if (response?.error) {
      setStatus(response.error);

      return;
    }

    window.close();
  }, []);

  const updateAnnotationMemo = useCallback(
    async (index: number, memo: string) => {
      if (!lastPacket) return;

      const nextAnnotations = annotations.map((annotation) =>
        annotation.index === index ? { ...annotation, memo } : annotation,
      );
      const nextPacket = {
        ...lastPacket,
        memo: additionalMemo,
        annotations: nextAnnotations,
        element: nextAnnotations[0]?.element,
      };

      await persistPacket(nextPacket);
    },
    [additionalMemo, annotations, lastPacket, persistPacket],
  );

  const removeAnnotation = useCallback(
    async (index: number) => {
      if (!lastPacket) return;

      const nextAnnotations = renumber(
        annotations.filter((annotation) => annotation.index !== index),
      );
      const nextPacket = {
        ...lastPacket,
        annotations: nextAnnotations,
        element: nextAnnotations[0]?.element,
      };

      await persistPacket(nextPacket);
      setStatus(`${index}번 요소를 삭제했습니다.`);
    },
    [annotations, lastPacket, persistPacket],
  );

  const updateAdditionalMemo = useCallback(
    async (memo: string) => {
      setAdditionalMemo(memo);
      setReportText('');
      setLastReport(null);

      if (!lastPacket) return;

      await chrome.storage.local.set({
        lastPacket: {
          ...lastPacket,
          memo,
          annotations,
        },
        lastReport: null,
      });
    },
    [annotations, lastPacket],
  );

  const draftReport = useCallback(async () => {
    if (!packetForDraft) {
      setStatus('선택한 요소가 없습니다.');

      return;
    }

    setLastShare(undefined);
    await chrome.storage.local.remove('lastShare');

    setIsDrafting(true);
    setStatus('리포트 작성 중...');

    let timerId = 0;
    const timeout = new Promise<typeof DRAFT_TIMEOUT>((resolve) => {
      timerId = window.setTimeout(() => resolve(DRAFT_TIMEOUT), 60_000);
    });
    const request = (
      chrome.runtime.sendMessage({
        type: 'QA_SUMMARIZE',
        packet: packetForDraft,
        endpoint: DEFAULT_API_ENDPOINT,
      }) as Promise<SummarizeResponse>
    ).catch(() => ({}) as SummarizeResponse);

    const outcome = await Promise.race([request, timeout]);

    window.clearTimeout(timerId);

    // timeout이 이겨도 background 요청 자체는 취소되지 않는다. 늦게 도착한 응답은
    // storage(lastReport)만 갱신하므로 다음 팝업 재오픈 시 report로 복원될 수 있다.
    if (outcome === DRAFT_TIMEOUT) {
      setStatus('AI 응답이 지연되어 작성을 취소했습니다. 다시 시도해 주세요.');
      setIsDrafting(false);

      return;
    }

    await loadState();

    if ('error' in outcome && outcome.error) {
      setStatus(outcome.error);
      setShowReport(false);
    } else if ('report' in outcome) {
      setShowReport(true);
      setStatus(
        outcome.warning
          ? `대체 리포트 준비됨 (${outcome.warning})`
          : `리포트 준비됨 (${sourceLabel(outcome.report.source)})`,
      );
    } else {
      setStatus('AI 응답을 받지 못했습니다. 다시 시도해 주세요.');
      setShowReport(false);
    }

    setIsDrafting(false);
  }, [loadState, packetForDraft]);

  const shareReportMap = useCallback(async () => {
    if (!packetForDraft || !lastReport) {
      setStatus('공유할 리포트가 없습니다.');

      return;
    }

    setIsSharing(true);
    setStatus('리포트 맵 공유 링크 생성 중...');

    try {
      const response = (await chrome.runtime.sendMessage({
        type: 'QA_SHARE_REPORT',
        endpoint: normalizedShareEndpoint,
        packet: packetForDraft,
        report: lastReport,
      })) as ShareReportMessageResponse;

      if ('error' in response && response.error) {
        setStatus(response.error);
      } else if ('share' in response) {
        const share = {
          reportId: response.share.reportId,
          webUrl: response.share.webUrl,
          expiresAt: response.share.expiresAt,
          createdAt: Date.now(),
        };

        setLastShare(share);

        try {
          await navigator.clipboard.writeText(share.webUrl);
          setStatus('공유 링크를 생성하고 복사했습니다.');
          showCopyNotice('공유 링크가 복사되었습니다.');
        } catch {
          setStatus('공유 링크를 생성했습니다. 직접 복사해 주세요.');
          showCopyNotice('공유 링크가 생성되었습니다.');
        }
      }

      await loadState();
    } catch (error) {
      setStatus(
        error instanceof Error ? error.message : '공유 링크 생성에 실패했습니다.',
      );
    } finally {
      setIsSharing(false);
    }
  }, [lastReport, loadState, normalizedShareEndpoint, packetForDraft, showCopyNotice]);

  const copyReport = useCallback(async () => {
    try {
      await navigator.clipboard.writeText(reportText);
      setStatus('리포트를 복사했습니다.');
      showCopyNotice('복사되었습니다.');
    } catch {
      setStatus('복사에 실패했습니다.');
      showCopyNotice('복사에 실패했습니다.');
    }
  }, [reportText, showCopyNotice]);

  const copyShareUrl = useCallback(async () => {
    if (!lastShare?.webUrl) return;

    try {
      await navigator.clipboard.writeText(lastShare.webUrl);
      setStatus('공유 링크를 복사했습니다.');
      showCopyNotice('공유 링크가 복사되었습니다.');
    } catch {
      setStatus('공유 링크 복사에 실패했습니다.');
      showCopyNotice('복사에 실패했습니다.');
    }
  }, [lastShare, showCopyNotice]);

  const openReportMap = useCallback(async () => {
    if (!lastPacket || !lastReport) {
      setStatus('열 수 있는 리포트가 없습니다.');

      return;
    }

    await chrome.tabs.create({
      url: chrome.runtime.getURL('report.html'),
    });
  }, [lastPacket, lastReport]);

  const goBack = useCallback(() => {
    setShowReport(false);
    setStatus('대기 중');
  }, []);

  const resetAll = useCallback(async () => {
    setLastPacket(undefined);
    setAnnotations([]);
    setAdditionalMemo('');
    setReportText('');
    setLastReport(null);
    setLastShare(undefined);
    setShowReport(false);
    setStatus('초기화되었습니다.');

    await chrome.storage.local.remove(['lastPacket', 'lastReport', 'lastShare']);
  }, []);

  if (!isRegistered) {
    return (
      <main className="relative flex h-[360px] w-[360px] flex-col bg-[#080a0f] p-4 text-slate-100">
        <header>
          <h1 className="text-base font-black">QA 어시스턴트</h1>
          <p className="mt-2 text-xs leading-relaxed text-slate-400">
            최초 사용을 위해 이름을 등록해 주세요. 이름을 등록하지 않으면 QA 기록, 작성,
            공유 기능을 사용할 수 없습니다.
          </p>
        </header>

        <section className="mt-5 grid gap-2">
          <label
            className="grid gap-1.5 text-xs font-bold text-slate-300"
            htmlFor="display-name"
          >
            사용자 이름
            <input
              className="rounded-md border border-slate-700 bg-[#070a10] px-3 py-2 text-sm text-slate-100 outline-none placeholder:text-slate-600 focus:border-blue-400"
              id="display-name"
              placeholder="예: 홍길동"
              value={displayName}
              onChange={(event) => setDisplayName(event.target.value)}
              onKeyDown={(event) => {
                if (event.key === 'Enter') {
                  void registerUser();
                }
              }}
            />
          </label>

          <button
            className="mt-2 cursor-pointer rounded-md bg-blue-400 px-3 py-2 text-sm font-black text-slate-950 transition hover:bg-blue-300 active:bg-blue-200 focus-visible:outline focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-blue-400 disabled:cursor-not-allowed disabled:opacity-50"
            disabled={isRegistering}
            type="button"
            onClick={registerUser}
          >
            {isRegistering ? '등록 중...' : '이름 등록'}
          </button>
        </section>

        <p className="mt-4 rounded-md border border-slate-800 bg-slate-950 p-3 text-xs leading-relaxed text-slate-400">
          {status || REGISTRATION_REQUIRED_MESSAGE}
        </p>
      </main>
    );
  }

  const step = deriveStep({ isDrafting, showReport, hasReport: Boolean(reportText) });

  return (
    <main className="relative flex h-[560px] w-[380px] flex-col bg-[#080a0f] text-slate-100">
      {copyNotice ? (
        <div className="pointer-events-none absolute left-3 right-3 top-3 z-10 rounded-md border border-emerald-400/60 bg-emerald-500 px-3 py-2 text-center text-xs font-bold text-slate-950 shadow-lg">
          {copyNotice}
        </div>
      ) : null}

      {step === 'loading' && <StepLoading />}

      {step === 'report' && (
        <StepReport
          status={status}
          reportText={reportText}
          canShare={canShare}
          isSharing={isSharing}
          shareUrl={lastShare?.webUrl}
          onBack={goBack}
          onReportTextChange={setReportText}
          onCopy={copyReport}
          onReset={() => {
            void resetAll();
          }}
          onOpenMap={openReportMap}
          onShare={shareReportMap}
          onCopyShareUrl={copyShareUrl}
        />
      )}

      {step === 'compose' && (
        <StepCompose
          displayName={shareInstall.displayName}
          status={status}
          annotations={annotations}
          additionalMemo={additionalMemo}
          canDraft={canDraft}
          onPick={pickElement}
          onRemoveAnnotation={(index) => {
            void removeAnnotation(index);
          }}
          onUpdateAnnotationMemo={(index, memo) => {
            void updateAnnotationMemo(index, memo);
          }}
          onUpdateAdditionalMemo={(memo) => {
            void updateAdditionalMemo(memo);
          }}
          onDraft={() => {
            void draftReport();
          }}
        />
      )}
    </main>
  );
}

createRoot(document.querySelector('#root') as HTMLElement).render(<App />);
