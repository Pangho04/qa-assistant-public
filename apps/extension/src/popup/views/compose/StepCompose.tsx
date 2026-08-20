import type { QaAnnotation } from '@qa-assistant/shared/types';

function selectorLabel(annotation: QaAnnotation): string {
  return annotation.element.selector || annotation.element.tag || '식별 정보 없는 요소';
}

function rectLabel(annotation: QaAnnotation): string {
  const { rect } = annotation.element;

  if (!rect) return '위치 정보 없음';

  return `${rect.width || 0}x${rect.height || 0} / x:${rect.x || 0}, y:${rect.y || 0}`;
}

type StepComposeProps = {
  displayName: string;
  status: string;
  annotations: QaAnnotation[];
  additionalMemo: string;
  canDraft: boolean;
  onPick: () => void;
  onRemoveAnnotation: (index: number) => void;
  onUpdateAnnotationMemo: (index: number, memo: string) => void;
  onUpdateAdditionalMemo: (memo: string) => void;
  onDraft: () => void;
};

/**
 * Step 1 (작성 전): 요소 선택 헤더 + 선택 요소 목록 + 추가 코멘트 입력 + 작성하기 푸터.
 */
export function StepCompose({
  displayName,
  status,
  annotations,
  additionalMemo,
  canDraft,
  onPick,
  onRemoveAnnotation,
  onUpdateAnnotationMemo,
  onUpdateAdditionalMemo,
  onDraft,
}: StepComposeProps) {
  return (
    <>
      <header className="border-b border-slate-800 px-3.5 py-3">
        <div className="flex items-start justify-between gap-3">
          <div className="min-w-0">
            <h1 className="text-[15px] font-bold leading-tight">QA 어시스턴트</h1>
            <p className="mt-1 text-[11px] text-slate-400">
              {displayName} · {status}
            </p>
          </div>
          <button
            className="cursor-pointer rounded-md bg-emerald-500 px-2.5 py-1.5 text-[11px] font-bold text-white transition hover:bg-emerald-400 active:bg-emerald-300 focus-visible:outline focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-emerald-400"
            type="button"
            onClick={onPick}
          >
            요소 선택
          </button>
        </div>
      </header>

      <section className="min-h-0 flex-1 overflow-auto px-3.5 py-3">
        <div className="mb-3 flex items-center justify-between">
          <h2 className="text-xs font-bold text-slate-300">선택한 요소</h2>
          <span className="rounded-full bg-slate-800 px-2 py-0.5 text-[11px] text-slate-300">
            {annotations.length}개
          </span>
        </div>

        <div className="grid gap-2.5">
          {annotations.length === 0 ? (
            <div className="rounded-md border border-dashed border-slate-700 bg-slate-950 p-4 text-center text-xs text-slate-400">
              선택한 요소가 없습니다.
            </div>
          ) : (
            annotations.map((annotation) => (
              <article
                className="min-w-0 rounded-md border border-slate-800 bg-[#10131a] p-2.5 shadow-sm"
                key={`${annotation.index}-${selectorLabel(annotation)}`}
              >
                <div className="mb-2 flex items-start gap-2">
                  <span className="grid h-6 min-w-6 place-items-center rounded-full bg-blue-400 text-xs font-black text-slate-950">
                    {annotation.index}
                  </span>
                  <div className="min-w-0 flex-1">
                    <p className="whitespace-normal break-words text-[11px] font-bold leading-relaxed text-slate-300">
                      {selectorLabel(annotation)}
                    </p>
                    <p className="mt-0.5 text-[10px] text-slate-500">
                      {annotation.element.tag || 'tag 없음'} · {rectLabel(annotation)}
                    </p>
                  </div>
                  <button
                    className="cursor-pointer rounded border border-slate-700 px-2 py-1 text-[11px] font-bold text-white transition hover:border-red-400 hover:bg-red-950/40 hover:text-red-300 active:bg-red-900/60 focus-visible:outline focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-red-400"
                    type="button"
                    onClick={() => onRemoveAnnotation(annotation.index)}
                  >
                    삭제
                  </button>
                </div>

                <textarea
                  className="min-h-[58px] w-full resize-y rounded border border-slate-800 bg-[#070a10] p-2 text-xs leading-relaxed text-slate-100 outline-none placeholder:text-slate-600 focus:border-blue-400"
                  placeholder="이 요소의 QA 코멘트를 입력하세요."
                  value={annotation.memo}
                  onChange={(event) =>
                    onUpdateAnnotationMemo(annotation.index, event.target.value)
                  }
                />
              </article>
            ))
          )}
        </div>

        <section className="mt-4 grid gap-1.5">
          <h2 className="text-xs font-bold text-slate-300">추가 코멘트 선택</h2>
          <textarea
            className="min-h-[96px] resize-y rounded-md border border-slate-800 bg-[#070a10] p-2.5 text-xs leading-relaxed text-slate-100 outline-none placeholder:text-slate-600 focus:border-blue-400"
            placeholder="전체 이슈 맥락, 재현 조건, 기대 동작 등을 선택적으로 입력하세요."
            value={additionalMemo}
            onChange={(event) => onUpdateAdditionalMemo(event.target.value)}
          />
        </section>
      </section>

      <footer className="border-t border-slate-800 bg-[#0b0e14] p-3">
        <button
          className="w-full cursor-pointer rounded-md bg-blue-400 px-3 py-2 text-xs font-black text-white transition hover:bg-blue-300 active:bg-blue-200 focus-visible:outline focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-blue-400 disabled:cursor-not-allowed disabled:opacity-50"
          disabled={!canDraft}
          type="button"
          onClick={onDraft}
        >
          작성하기
        </button>
      </footer>
    </>
  );
}
