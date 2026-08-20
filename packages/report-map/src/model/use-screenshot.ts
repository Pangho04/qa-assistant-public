export type ScreenshotState = 'loading' | 'ready' | 'absent';

/**
 * 스크린샷 영역이 이미지 / 로딩 / 없음 중 무엇을 그릴지 결정한다.
 * url이 아직 없어도 로딩 중이면 'absent'(없음 문구) 대신 'loading'을 반환한다.
 */
export function resolveScreenshotState(
  url: string | null | undefined,
  isLoading?: boolean,
): ScreenshotState {
  if (url) return 'ready';
  if (isLoading) return 'loading';

  return 'absent';
}
