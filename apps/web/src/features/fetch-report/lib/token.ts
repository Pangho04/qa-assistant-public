import { consumeShareToken } from '../model/report-route';

export function tokenForReport(reportId: string): string | null {
  return consumeShareToken(reportId, window.location.hash, window.sessionStorage, () => {
    window.history.replaceState(
      null,
      document.title,
      `${window.location.pathname}${window.location.search}`,
    );
  });
}
