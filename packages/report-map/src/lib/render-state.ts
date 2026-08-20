import type { ReportMapStatus } from '../model/types';

export type ReportRenderState = 'loading' | 'empty' | 'content';

/**
 * 화면이 로딩 / 비어있음 / 콘텐츠 중 무엇을 그릴지 결정한다.
 * loading·idle은 항상 'loading'으로 분리되어 empty 문구가 노출되지 않는다.
 */
export function resolveRenderState(
  status: ReportMapStatus,
  annotationCount: number,
): ReportRenderState {
  if (status === 'idle' || status === 'loading') return 'loading';

  if (
    status === 'empty' ||
    status === 'error' ||
    status === 'expired' ||
    status === 'unauthorized'
  ) {
    return 'empty';
  }

  if (annotationCount === 0) return 'empty';

  return 'content';
}

export function emptyStateTitle(status?: ReportMapStatus): string {
  if (status === 'expired') return '만료된 리포트입니다.';
  if (status === 'unauthorized') return '공유 권한을 확인할 수 없습니다.';
  if (status === 'error') return '리포트를 불러오지 못했습니다.';

  return '표시할 리포트가 없습니다.';
}
