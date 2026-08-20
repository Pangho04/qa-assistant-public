import type { Env } from '../../shared/env';

export function allowedOrigins(env: Env): string[] {
  return (env.ALLOWED_ORIGINS || env.ALLOWED_WEB_ORIGINS || '')
    .split(',')
    .map((item) => item.trim())
    .filter(Boolean);
}

export function corsHeaders(request: Request, env: Env): Record<string, string> {
  const origin = request.headers.get('Origin') || '';
  const allowed = allowedOrigins(env);
  const allowOrigin =
    allowed.length === 0 || allowed.includes(origin) ? origin || '*' : 'null';

  return {
    'Access-Control-Allow-Origin': allowOrigin,
    'Access-Control-Allow-Methods': 'GET, POST, OPTIONS',
    'Access-Control-Allow-Headers':
      'Content-Type, Authorization, X-QA-Install-Id, X-QA-Timestamp, X-QA-Nonce, X-QA-Extension-Id',
    'Access-Control-Max-Age': '86400',
  };
}

export function isOriginAllowed(request: Request, env: Env): boolean {
  const allowed = allowedOrigins(env);

  if (allowed.length === 0) return true;

  return allowed.includes(request.headers.get('Origin') || '');
}
