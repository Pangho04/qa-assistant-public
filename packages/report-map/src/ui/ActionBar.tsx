import type { KeyboardEvent } from 'react';

import { selectorLabel } from '../lib/geometry';
import type { DisplayAnnotation, ReportMapActionLabels } from '../model/types';

import { DeveloperDetails } from './DeveloperDetails';

function rectLabel(annotation: DisplayAnnotation): string {
  const { rect } = annotation.element;

  if (!rect) return '위치 정보 없음';

  return `${Math.round(rect.width || 0)}x${Math.round(rect.height || 0)}`;
}

export function ActionBar({
  annotations,
  selectedAnnotationIndex,
  isDeveloperView,
  actionLabels,
  onSelectAnnotation,
  onCopyAiPrompt,
}: {
  annotations: DisplayAnnotation[];
  selectedAnnotationIndex: number;
  isDeveloperView: boolean;
  actionLabels?: ReportMapActionLabels;
  onSelectAnnotation: (index: number) => void;
  onCopyAiPrompt: (index: number) => void | Promise<void>;
}) {
  const selectWithKeyboard = (event: KeyboardEvent<HTMLElement>, index: number) => {
    if (event.key !== 'Enter' && event.key !== ' ') return;

    event.preventDefault();
    onSelectAnnotation(index);
  };

  return (
    <aside className="grid content-start gap-3">
      {annotations.map((annotation) => {
        const isActive = annotation.index === selectedAnnotationIndex;

        return (
          <div
            className={[
              'cursor-pointer rounded-md border bg-[#111318] p-4 transition focus-visible:outline focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-blue-400',
              isActive
                ? 'border-amber-400 bg-amber-500/15'
                : 'border-slate-800 hover:border-slate-600',
            ].join(' ')}
            aria-label={`${annotation.index}번 영역 보기`}
            key={annotation.index}
            role="button"
            tabIndex={0}
            onClick={() => onSelectAnnotation(annotation.index)}
            onKeyDown={(event) => selectWithKeyboard(event, annotation.index)}
          >
            <div className="flex items-start gap-3">
              <span className="grid h-8 min-w-8 place-items-center rounded-full bg-blue-500 text-sm font-black text-white">
                {annotation.index}
              </span>
              <div className="min-w-0 flex-1">
                <div className="flex items-start justify-between gap-2">
                  <div className="min-w-0">
                    <p className="whitespace-normal break-words font-mono text-xs font-bold leading-relaxed text-slate-200">
                      {selectorLabel(annotation)}
                    </p>
                    <p className="mt-1 text-[11px] text-slate-500">
                      {annotation.element.tag || 'tag 없음'} · {rectLabel(annotation)}
                    </p>
                  </div>
                  <button
                    className="shrink-0 cursor-pointer rounded bg-slate-800 px-2.5 py-1.5 text-[11px] font-bold text-slate-200 transition hover:bg-blue-500 hover:text-white active:bg-blue-400 focus-visible:outline focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-blue-400"
                    type="button"
                    onClick={(event) => {
                      event.stopPropagation();
                      void onCopyAiPrompt(annotation.index);
                    }}
                  >
                    {actionLabels?.copyAiPrompt || 'AI 프롬프트 복사'}
                  </button>
                </div>

                <dl className="mt-4 grid gap-2 text-sm">
                  <div className="grid grid-cols-[76px_1fr] gap-3">
                    <dt className="text-xs font-bold text-slate-500">리뷰 의견</dt>
                    <dd className="whitespace-normal break-words text-slate-100">
                      {annotation.memo || '코멘트 없음'}
                    </dd>
                  </div>
                </dl>

                {isDeveloperView ? (
                  <DeveloperDetails element={annotation.element} />
                ) : null}
              </div>
            </div>
          </div>
        );
      })}
    </aside>
  );
}
