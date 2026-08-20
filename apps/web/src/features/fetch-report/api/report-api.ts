import type {
  ReportSharePayload,
  RevokeInstallResponse,
} from '@qa-assistant/shared/share';

import { apiUrl } from '../../../app/config/env';

async function jsonResponse<T>(response: Response): Promise<T> {
  const body = (await response.json().catch(() => ({}))) as {
    error?: string;
    message?: string;
  };

  if (!response.ok) {
    throw new Error(body.message || body.error || `요청 실패 (${response.status})`);
  }

  return body as T;
}

export async function fetchReportShare(
  reportId: string,
  token: string,
): Promise<ReportSharePayload> {
  const response = await fetch(apiUrl(`/api/reports/${encodeURIComponent(reportId)}`), {
    headers: {
      Authorization: `Bearer ${token}`,
    },
  });

  return jsonResponse<ReportSharePayload>(response);
}

export async function fetchScreenshotBlob(
  reportId: string,
  token: string,
): Promise<Blob> {
  const response = await fetch(
    apiUrl(`/api/reports/${encodeURIComponent(reportId)}/screenshot`),
    {
      headers: {
        Authorization: `Bearer ${token}`,
      },
    },
  );

  if (!response.ok) {
    throw new Error(`스크린샷 요청 실패 (${response.status})`);
  }

  return response.blob();
}

export async function revokeInstall(
  installId: string,
  uninstallToken: string,
  apiBaseUrl?: string | null,
): Promise<RevokeInstallResponse> {
  const response = await fetch(apiUrl('/api/installs/revoke', apiBaseUrl || undefined), {
    method: 'POST',
    headers: {
      'Content-Type': 'application/json',
    },
    body: JSON.stringify({
      installId,
      uninstallToken,
    }),
  });

  return jsonResponse<RevokeInstallResponse>(response);
}
