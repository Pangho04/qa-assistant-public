/**
 * 확장이 붙을 기본 백엔드·뷰어 주소.
 * 공개 저장소에는 자리표시자만 두고, 실제 배포 주소는 사용하는 쪽에서 교체한다.
 * 설치별로 다른 주소를 쓰는 경우 등록 시 저장된 endpoint가 이 값보다 우선한다.
 */
export const DEFAULT_API_ENDPOINT = 'https://your-worker.workers.dev';
export const DEFAULT_REPORT_SHARE_ENDPOINT = DEFAULT_API_ENDPOINT;
export const DEFAULT_REPORT_WEB_URL = 'https://your-report-viewer.vercel.app';
