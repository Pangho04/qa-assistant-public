export interface ReportRoute {
  reportId: string;
}

export interface UninstallRouteParams {
  apiEndpoint: string | null;
  displayName: string | null;
  installId: string;
  uninstallToken: string;
}

export function readReportRoute(pathname: string): ReportRoute | null {
  const match = /^\/reports\/([^/]+)\/?$/.exec(pathname);

  if (!match) return null;

  return {
    reportId: decodeURIComponent(match[1]),
  };
}

export function readShareTokenFromHash(hash: string): string | null {
  const params = new URLSearchParams(hash.replace(/^#/, ''));
  const token = params.get('token');

  return token?.trim() || null;
}

export function isUninstallRoute(pathname: string): boolean {
  return /^\/uninstall\/?$/.test(pathname);
}

export function readUninstallParams(hash: string): UninstallRouteParams | null {
  const params = new URLSearchParams(hash.replace(/^#/, ''));
  const installId = params.get('installId')?.trim();
  const uninstallToken = (params.get('token') || params.get('uninstallToken'))?.trim();
  const apiEndpoint = params.get('apiEndpoint')?.trim() || null;
  const displayName = params.get('name')?.trim() || null;

  if (!installId || !uninstallToken) return null;

  return {
    apiEndpoint,
    displayName,
    installId,
    uninstallToken,
  };
}

export function tokenStorageKey(reportId: string): string {
  return `qa-report-token:${reportId}`;
}

export function consumeShareToken(
  reportId: string,
  hash: string,
  storage: Pick<Storage, 'getItem' | 'setItem'>,
  onTokenConsumed: () => void,
): string | null {
  const tokenFromHash = readShareTokenFromHash(hash);

  if (tokenFromHash) {
    storage.setItem(tokenStorageKey(reportId), tokenFromHash);
    onTokenConsumed();

    return tokenFromHash;
  }

  return storage.getItem(tokenStorageKey(reportId));
}

export function reportPath(reportId: string): string {
  const normalizedId = reportId.trim();

  if (!normalizedId) return '/';

  return `/reports/${encodeURIComponent(normalizedId)}`;
}
