import { hmacHex } from '../../../shared/crypto';
import { errorJson } from '../../../shared/http/responses';
import { requestIp } from '../../../shared/net';
import { requireSecret } from '../../../shared/env';
import type { Env } from '../../../shared/env';

export const REGISTRATION_RATE_LIMIT_WINDOW_MS = 60 * 60 * 1000;
export const DEFAULT_REGISTRATION_RATE_LIMIT_PER_HOUR = 10;

export function allowedExtensionIds(env: Env): string[] {
  return (env.ALLOWED_EXTENSION_IDS || '')
    .split(',')
    .map((item) => item.trim())
    .filter(Boolean);
}

export function registrationLimit(env: Env): number {
  const parsed = Number(env.REGISTRATION_RATE_LIMIT_PER_HOUR);

  if (!Number.isFinite(parsed) || parsed <= 0) {
    return DEFAULT_REGISTRATION_RATE_LIMIT_PER_HOUR;
  }

  return Math.max(1, Math.floor(parsed));
}

export async function applyRegistrationRateLimit(
  request: Request,
  env: Env,
  db: D1Database,
  headers: Record<string, string>,
): Promise<Response | null> {
  const limit = registrationLimit(env);
  const now = Date.now();
  const windowStart =
    Math.floor(now / REGISTRATION_RATE_LIMIT_WINDOW_MS) *
    REGISTRATION_RATE_LIMIT_WINDOW_MS;
  const ipHash = await hmacHex(
    env.RATE_LIMIT_PEPPER || requireSecret(env.INSTALL_PEPPER, 'INSTALL_PEPPER'),
    requestIp(request),
  );

  await db
    .prepare(
      `INSERT INTO registration_attempts (ip_hash, window_start, count)
       VALUES (?, ?, 1)
       ON CONFLICT(ip_hash, window_start)
       DO UPDATE SET count = count + 1`,
    )
    .bind(ipHash, windowStart)
    .run();

  const attempt = await db
    .prepare(
      `SELECT count
       FROM registration_attempts
       WHERE ip_hash = ? AND window_start = ?`,
    )
    .bind(ipHash, windowStart)
    .first<{ count: number }>();

  await db
    .prepare('DELETE FROM registration_attempts WHERE window_start < ?')
    .bind(windowStart - REGISTRATION_RATE_LIMIT_WINDOW_MS)
    .run();

  if ((attempt?.count || 0) > limit) {
    return errorJson('rate_limited', 429, headers, '잠시 후 다시 시도해 주세요.');
  }

  return null;
}
