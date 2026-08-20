import { handleCreateReport } from '../features/create-report';
import { handleReadReport, handleReadScreenshot } from '../features/read-report';
import { handleInstall, handleRevokeInstall } from '../features/register-install';
import { handleSummarize } from '../features/summarize';
import type { Env } from '../shared/env';
import { json } from '../shared/http/responses';

export async function routeRequest(
  request: Request,
  env: Env,
  headers: Record<string, string>,
): Promise<Response> {
  const url = new URL(request.url);
  const reportMatch = /^\/api\/reports\/([^/]+)$/.exec(url.pathname);
  const screenshotMatch = /^\/api\/reports\/([^/]+)\/screenshot$/.exec(url.pathname);

  if (url.pathname === '/summarize') return handleSummarize(request, env, headers);

  if (url.pathname === '/api/installs/revoke' && request.method === 'POST') {
    return handleRevokeInstall(request, env, headers);
  }

  if (url.pathname === '/api/installs' && request.method === 'POST') {
    return handleInstall(request, env, headers);
  }

  if (url.pathname === '/api/reports' && request.method === 'POST') {
    return handleCreateReport(request, env, headers);
  }

  if (reportMatch && request.method === 'GET') {
    return handleReadReport(request, env, headers, decodeURIComponent(reportMatch[1]));
  }

  if (screenshotMatch && request.method === 'GET') {
    return handleReadScreenshot(
      request,
      env,
      headers,
      decodeURIComponent(screenshotMatch[1]),
    );
  }

  return json({ error: '요청 경로를 찾을 수 없습니다.' }, 404, headers);
}
