import type { QaElementSnapshot } from '@qa-assistant/shared/types';

function chipEntries(record: Record<string, string | null | undefined> | undefined) {
  return Object.entries(record || {}).filter(([, value]) => Boolean(value));
}

export function DeveloperDetails({ element }: { element: QaElementSnapshot }) {
  const classNames = element.classNames || [];
  const styleEntries = chipEntries(element.style);

  return (
    <div className="mt-4 grid gap-4 border-t border-slate-800 pt-4">
      <section className="grid gap-2">
        <h3 className="text-[11px] font-black text-slate-400">개발자 상세</h3>
        <dl className="grid gap-2 text-xs">
          <div className="grid grid-cols-[72px_1fr] gap-3">
            <dt className="text-slate-500">selector</dt>
            <dd className="min-w-0 whitespace-normal break-words text-slate-200">
              {element.selector || '없음'}
            </dd>
          </div>
          <div className="grid grid-cols-[72px_1fr] gap-3">
            <dt className="text-slate-500">tag</dt>
            <dd className="text-slate-200">{element.tag || '없음'}</dd>
          </div>
          <div className="grid grid-cols-[72px_1fr] gap-3">
            <dt className="text-slate-500">text</dt>
            <dd className="min-w-0 whitespace-normal break-words text-slate-200">
              {element.text || '없음'}
            </dd>
          </div>
        </dl>
      </section>

      {classNames.length > 0 ? (
        <section className="grid gap-2">
          <h3 className="text-[11px] font-black text-slate-400">class</h3>
          <div className="flex flex-wrap gap-1.5">
            {classNames.map((className) => (
              <span
                className="max-w-full rounded bg-slate-800 px-2 py-1 font-mono text-[11px] text-blue-200"
                key={className}
              >
                {className}
              </span>
            ))}
          </div>
        </section>
      ) : null}

      {styleEntries.length > 0 ? (
        <section className="grid gap-2">
          <h3 className="text-[11px] font-black text-slate-400">style</h3>
          <div className="flex flex-wrap gap-1.5">
            {styleEntries.map(([key, value]) => (
              <span
                className="max-w-full rounded bg-slate-900 px-2 py-1 font-mono text-[11px] text-cyan-200"
                key={key}
              >
                {key}: {value}
              </span>
            ))}
          </div>
        </section>
      ) : null}

      <details className="rounded-md border border-slate-800 bg-slate-950">
        <summary className="cursor-pointer px-3 py-2 text-xs font-bold text-slate-300">
          React Fiber / 원본 데이터
        </summary>
        <pre className="max-h-[340px] overflow-auto whitespace-pre-wrap break-words border-t border-slate-800 p-3 text-[11px] leading-relaxed text-slate-300">
          {JSON.stringify(
            {
              reactFiber: element.reactFiber,
              componentHint: element.componentHint,
              locators: element.locators,
              domContext: element.domContext,
              attributes: element.attributes,
            },
            null,
            2,
          )}
        </pre>
      </details>
    </div>
  );
}
