import { markerStyle } from '../lib/geometry';
import type { DisplayAnnotation } from '../model/types';

export function AnnotationOverlay({
  annotations,
  selectedAnnotationIndex,
  viewport,
  onSelectAnnotation,
}: {
  annotations: DisplayAnnotation[];
  selectedAnnotationIndex: number;
  viewport: { width: number; height: number };
  onSelectAnnotation: (index: number) => void;
}) {
  return (
    <>
      {annotations.map((annotation) => {
        const isActive = annotation.index === selectedAnnotationIndex;

        return (
          <button
            className={[
              'absolute cursor-pointer border-2 bg-rose-400/10 text-left transition',
              isActive
                ? 'border-amber-300 shadow-[0_0_0_3px_rgba(251,191,36,0.28)]'
                : 'border-rose-400 hover:border-amber-200',
            ].join(' ')}
            key={annotation.index}
            style={markerStyle(annotation, viewport)}
            type="button"
            onClick={() => onSelectAnnotation(annotation.index)}
          >
            <span
              className={[
                'absolute -left-3 -top-3 grid h-7 min-w-7 place-items-center rounded-full text-xs font-black text-white shadow-lg',
                isActive ? 'bg-amber-400 text-slate-950' : 'bg-blue-500',
              ].join(' ')}
            >
              {annotation.index}
            </span>
          </button>
        );
      })}
    </>
  );
}
