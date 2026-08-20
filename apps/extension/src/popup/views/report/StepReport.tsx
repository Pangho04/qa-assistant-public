type StepReportProps = {
  status: string;
  reportText: string;
  canShare: boolean;
  isSharing: boolean;
  shareUrl?: string;
  onBack: () => void;
  onReportTextChange: (value: string) => void;
  onCopy: () => void;
  onReset: () => void;
  onOpenMap: () => void;
  onShare: () => void;
  onCopyShareUrl: () => void;
};

/**
 * Step 2 (응답 후): 뒤로가기 헤더 + 생성 리포트 textarea + 리포트 맵 섹션 + 복사 푸터.
 */
export function StepReport({
  status,
  reportText,
  canShare,
  isSharing,
  shareUrl,
  onBack,
  onReportTextChange,
  onCopy,
  onReset,
  onOpenMap,
  onShare,
  onCopyShareUrl,
}: StepReportProps) {
  return (
    <>
      <header className="border-b border-slate-800 px-3.5 py-3">
        <div className="flex items-center justify-between gap-3">
          <button
            className="cursor-pointer rounded-md border border-slate-700 px-2.5 py-1.5 text-[11px] font-bold text-slate-200 transition hover:border-blue-400 hover:bg-slate-800 active:bg-slate-700 focus-visible:outline focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-blue-400"
            type="button"
            onClick={onBack}
          >
            ← 뒤로
          </button>
          <p className="min-w-0 flex-1 truncate text-right text-[11px] text-slate-400">
            {status}
          </p>
        </div>
      </header>

      <section className="min-h-0 flex-1 overflow-auto px-3.5 py-3">
        <section className="grid gap-1.5">
          <h2 className="text-xs font-bold text-slate-300">생성된 리포트</h2>
          <textarea
            className="min-h-[180px] resize-y rounded-md border border-slate-800 bg-[#070a10] p-2.5 font-mono text-xs leading-relaxed text-slate-100 outline-none focus:border-blue-400"
            spellCheck={false}
            value={reportText}
            onChange={(event) => onReportTextChange(event.target.value)}
          />
        </section>

        <section className="mt-4 rounded-md border border-emerald-500/35 bg-emerald-500/10 p-3">
          <p className="text-xs font-black text-emerald-300">리포트 맵 준비 완료</p>
          <p className="mt-1 text-[11px] leading-relaxed text-slate-400">
            선택 영역과 코멘트를 한 화면에서 확인하고 URL로 공유할 수 있습니다.
          </p>
          <div className="mt-3 grid gap-2.5">
            <button
              className="cursor-pointer rounded-md bg-slate-800 px-3 py-2 text-xs font-bold text-slate-100 transition hover:bg-slate-700 active:bg-slate-600 focus-visible:outline focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-emerald-400"
              type="button"
              onClick={onOpenMap}
            >
              리포트 맵 열기
            </button>

            <button
              className="cursor-pointer rounded-md bg-blue-500 px-3 py-2 text-xs font-black text-white transition hover:bg-blue-400 active:bg-blue-300 focus-visible:outline focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-blue-400 disabled:cursor-not-allowed disabled:opacity-50"
              disabled={!canShare}
              type="button"
              onClick={onShare}
            >
              {isSharing ? '공유 중...' : '리포트 맵 공유 링크 생성'}
            </button>

            {shareUrl ? (
              <div className="grid gap-2">
                <p className="min-w-0 whitespace-normal break-words rounded bg-slate-900 px-2 py-1.5 font-mono text-[11px] text-blue-200">
                  {shareUrl}
                </p>
                <button
                  className="cursor-pointer rounded-md border border-slate-700 px-3 py-1.5 text-[11px] font-bold text-slate-200 transition hover:border-blue-400 hover:bg-slate-800 active:bg-slate-700 focus-visible:outline focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-blue-400"
                  type="button"
                  onClick={onCopyShareUrl}
                >
                  공유 링크 복사
                </button>
              </div>
            ) : null}
          </div>
        </section>
      </section>

      <footer className="grid grid-cols-2 gap-2 border-t border-slate-800 bg-[#0b0e14] p-3">
        <button
          className="cursor-pointer rounded-md border border-slate-700 px-3 py-2 text-xs font-bold text-slate-200 transition hover:border-red-400 hover:bg-red-950/40 hover:text-red-300 active:bg-red-900/60 focus-visible:outline focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-red-400"
          type="button"
          onClick={onReset}
        >
          초기화
        </button>

        <button
          className="cursor-pointer rounded-md border border-slate-700 bg-slate-900 px-3 py-2 text-xs font-bold text-slate-200 transition hover:border-blue-400 hover:bg-slate-800 hover:text-white active:bg-slate-700 focus-visible:outline focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-blue-400 disabled:cursor-not-allowed disabled:opacity-50"
          disabled={!reportText}
          type="button"
          onClick={onCopy}
        >
          복사
        </button>
      </footer>
    </>
  );
}
