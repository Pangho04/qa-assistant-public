import type { ReportShareErrorCode } from '@qa-assistant/shared/share';
import {
  CLOCK_SKEW_MS,
  NONCE_TTL_MS,
  REGISTRATION_REQUIRED_MESSAGE,
  parseBearerToken,
  timingSafeEqual,
} from '@qa-assistant/shared/share';

import { isActiveInstall } from '../../../entities/install/model';
import type { InstallRow } from '../../../entities/install/model';
import { hmacHex } from '../../../shared/crypto';
import { changedRows } from '../../../shared/db';
import { requireDb, requireSecret } from '../../../shared/env';
import type { Env } from '../../../shared/env';

export type AuthResult =
  | { ok: true; installId: string }
  | {
      ok: false;
      responseCode: number;
      error?: ReportShareErrorCode;
      message?: string;
    };

export async function authenticateInstall(
  request: Request,
  env: Env,
): Promise<AuthResult> {
  const installId = request.headers.get('X-QA-Install-Id') || '';
  const nonce = request.headers.get('X-QA-Nonce') || '';
  const timestamp = Number(request.headers.get('X-QA-Timestamp') || 0);
  const installSecret = parseBearerToken(request.headers.get('Authorization'));
  const now = Date.now();

  if (!installId || !nonce || !timestamp || !installSecret) {
    return { ok: false, responseCode: 401, error: 'unauthorized' };
  }

  if (Math.abs(now - timestamp) > CLOCK_SKEW_MS) {
    return { ok: false, responseCode: 401, error: 'unauthorized' };
  }

  const db = requireDb(env);
  const install = await db
    .prepare('SELECT * FROM installs WHERE install_id = ?')
    .bind(installId)
    .first<InstallRow>();

  if (!install || install.revoked_at) {
    return { ok: false, responseCode: 401, error: 'unauthorized' };
  }

  if (!isActiveInstall(install)) {
    return {
      ok: false,
      responseCode: 409,
      error: 'registration_required',
      message: REGISTRATION_REQUIRED_MESSAGE,
    };
  }

  const installSecretHash = await hmacHex(
    requireSecret(env.INSTALL_PEPPER, 'INSTALL_PEPPER'),
    installSecret,
  );

  if (!timingSafeEqual(install.install_secret_hash, installSecretHash)) {
    return { ok: false, responseCode: 401, error: 'unauthorized' };
  }

  const nonceResult = await db
    .prepare(
      'INSERT OR IGNORE INTO upload_nonces (install_id, nonce, created_at) VALUES (?, ?, ?)',
    )
    .bind(installId, nonce, now)
    .run();

  if (changedRows(nonceResult) < 1) {
    return { ok: false, responseCode: 409, error: 'conflict' };
  }

  await db
    .prepare('DELETE FROM upload_nonces WHERE created_at < ?')
    .bind(now - NONCE_TTL_MS)
    .run();

  await db
    .prepare('UPDATE installs SET last_used_at = ? WHERE install_id = ?')
    .bind(now, installId)
    .run();

  return { ok: true, installId };
}
