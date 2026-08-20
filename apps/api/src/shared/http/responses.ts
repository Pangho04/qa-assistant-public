import type { ReportShareErrorCode } from '@qa-assistant/shared/share';

import { SECURITY_HEADERS } from '../../app/middleware/security-headers';

export function json(
  body: unknown,
  status = 200,
  headers: Record<string, string> = {},
): Response {
  return new Response(JSON.stringify(body), {
    status,
    headers: {
      'Content-Type': 'application/json',
      ...SECURITY_HEADERS,
      ...headers,
    },
  });
}

export function errorJson(
  code: ReportShareErrorCode,
  status: number,
  headers: Record<string, string>,
  message: string = code,
): Response {
  return json({ error: code, message }, status, headers);
}
