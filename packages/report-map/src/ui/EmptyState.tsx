import { emptyStateTitle } from '../lib/render-state';
import type { ReportMapStatus } from '../model/types';

export function EmptyState({
  status,
  message,
}: {
  status?: ReportMapStatus;
  message?: string;
}) {
  const title = emptyStateTitle(status);

  return (
    <section className="mx-auto grid min-h-[60vh] max-w-xl place-items-center px-6">
      <div className="rounded-md border border-slate-800 bg-slate-950 p-8 text-center">
        <h2 className="text-lg font-black">{title}</h2>
        <p className="mt-2 text-sm text-slate-400">
          {message || '공유 URL을 다시 열거나 리뷰어에게 새 링크를 요청하세요.'}
        </p>
      </div>
    </section>
  );
}
