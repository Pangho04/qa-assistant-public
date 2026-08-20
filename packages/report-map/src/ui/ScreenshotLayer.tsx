import type { ScreenshotState } from '../model/use-screenshot';

export function ScreenshotLayer({
  state,
  screenshotObjectUrl,
}: {
  state: ScreenshotState;
  screenshotObjectUrl?: string | null;
}) {
  if (state === 'ready') {
    return (
      <img
        alt="캡처된 페이지"
        className="absolute inset-0 h-full w-full object-fill"
        src={screenshotObjectUrl ?? undefined}
      />
    );
  }

  if (state === 'loading') {
    return (
      <div
        className="absolute inset-0 grid place-items-center gap-3 text-sm text-slate-500"
        role="status"
      >
        <span
          aria-hidden="true"
          className="h-7 w-7 animate-spin rounded-full border-2 border-slate-700 border-t-blue-400"
        />
        스크린샷을 불러오는 중입니다.
      </div>
    );
  }

  return (
    <div className="absolute inset-0 grid place-items-center text-sm text-slate-500">
      스크린샷 없이 저장된 리포트입니다.
    </div>
  );
}
