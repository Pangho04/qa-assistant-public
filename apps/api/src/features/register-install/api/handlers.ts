import type {
  CreateInstallRequest,
  CreateInstallResponse,
  RevokeInstallRequest,
  RevokeInstallResponse,
} from '@qa-assistant/shared/share';
import {
  CAPACITY_FULL_MESSAGE,
  INSTALL_CAPACITY,
  INSTALL_TOKEN_MIN_LENGTH,
  REGISTRATION_REQUIRED_MESSAGE,
  isBase64UrlToken,
  normalizeDisplayName,
  timingSafeEqual,
} from '@qa-assistant/shared/share';

import {
  isActiveInstall,
  isSafeInstallId,
  isValidInstallRequest,
} from '../../../entities/install/model';
import type { InstallRow } from '../../../entities/install/model';
import { hmacHex } from '../../../shared/crypto';
import { isUniqueError } from '../../../shared/db';
import { requireDb, requireSecret } from '../../../shared/env';
import type { Env } from '../../../shared/env';
import { errorJson, json } from '../../../shared/http/responses';
import { allowedExtensionIds, applyRegistrationRateLimit } from '../model/rate-limit';

export async function handleExistingInstall(
  db: D1Database,
  env: Env,
  install: InstallRow,
  installSecretHash: string,
  now: number,
  headers: Record<string, string>,
): Promise<Response> {
  if (!isActiveInstall(install)) {
    return errorJson(
      'registration_required',
      409,
      headers,
      REGISTRATION_REQUIRED_MESSAGE,
    );
  }

  if (install.slot_no == null) {
    return errorJson(
      'registration_required',
      409,
      headers,
      REGISTRATION_REQUIRED_MESSAGE,
    );
  }

  if (!timingSafeEqual(install.install_secret_hash, installSecretHash)) {
    return errorJson('conflict', 409, headers, '등록 정보가 충돌했습니다.');
  }

  await db
    .prepare('UPDATE installs SET last_used_at = ? WHERE install_id = ?')
    .bind(now, install.install_id)
    .run();

  return json(
    {
      installId: install.install_id,
      createdAt: install.created_at,
      reportWebBaseUrl: env.REPORT_WEB_BASE_URL,
      slotNo: install.slot_no,
    } satisfies CreateInstallResponse,
    200,
    headers,
  );
}

export async function handleInstall(
  request: Request,
  env: Env,
  headers: Record<string, string>,
): Promise<Response> {
  const db = requireDb(env);
  const body = (await request.json().catch(() => null)) as CreateInstallRequest | null;
  const displayName = normalizeDisplayName(body?.displayName);

  if (!isValidInstallRequest(body) || !displayName) {
    return errorJson(
      'invalid_schema',
      400,
      headers,
      '사용자 이름 등록 정보가 올바르지 않습니다.',
    );
  }

  const allowedIds = allowedExtensionIds(env);

  if (allowedIds.length > 0 && !allowedIds.includes(body.extensionId)) {
    return errorJson('unauthorized', 403, headers, '허용되지 않은 확장 프로그램입니다.');
  }

  const now = Date.now();
  const installSecretHash = await hmacHex(
    requireSecret(env.INSTALL_PEPPER, 'INSTALL_PEPPER'),
    body.installSecret,
  );
  const uninstallTokenHash = await hmacHex(
    requireSecret(env.INSTALL_PEPPER, 'INSTALL_PEPPER'),
    body.uninstallToken,
  );
  const existing = await db
    .prepare('SELECT * FROM installs WHERE client_registration_id = ?')
    .bind(body.clientRegistrationId)
    .first<InstallRow>();

  if (existing) {
    return handleExistingInstall(db, env, existing, installSecretHash, now, headers);
  }

  const rateLimitResponse = await applyRegistrationRateLimit(request, env, db, headers);

  if (rateLimitResponse) return rateLimitResponse;

  for (let slotNo = 1; slotNo <= INSTALL_CAPACITY; slotNo += 1) {
    try {
      // Slots must be claimed sequentially so DB unique collisions can advance safely.
      // eslint-disable-next-line no-await-in-loop
      await db
        .prepare(
          `INSERT INTO installs
           (install_id, install_secret_hash, uninstall_token_hash, display_name,
            extension_id, client_registration_id, slot_no, install_label,
            created_at, revoked_at, last_used_at)
           VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, NULL, ?)`,
        )
        .bind(
          body.installId,
          installSecretHash,
          uninstallTokenHash,
          displayName,
          body.extensionId,
          body.clientRegistrationId,
          slotNo,
          body.installLabel?.slice(0, 500) || null,
          now,
          now,
        )
        .run();

      return json(
        {
          installId: body.installId,
          createdAt: now,
          reportWebBaseUrl: env.REPORT_WEB_BASE_URL,
          slotNo,
        } satisfies CreateInstallResponse,
        200,
        headers,
      );
    } catch (error) {
      if (!isUniqueError(error)) throw error;

      if (
        error instanceof Error &&
        /install_id|client_registration_id/i.test(error.message)
      ) {
        return errorJson('conflict', 409, headers, '등록 정보가 충돌했습니다.');
      }
    }
  }

  return errorJson('capacity_full', 409, headers, CAPACITY_FULL_MESSAGE);
}

export async function handleRevokeInstall(
  request: Request,
  env: Env,
  headers: Record<string, string>,
): Promise<Response> {
  const db = requireDb(env);
  const body = (await request.json().catch(() => null)) as RevokeInstallRequest | null;

  if (
    !body ||
    !isSafeInstallId(body.installId) ||
    !isBase64UrlToken(body.uninstallToken, INSTALL_TOKEN_MIN_LENGTH)
  ) {
    return errorJson(
      'invalid_schema',
      400,
      headers,
      '등록 해제 정보가 올바르지 않습니다.',
    );
  }

  const install = await db
    .prepare(
      `SELECT uninstall_token_hash, revoked_at
       FROM installs
       WHERE install_id = ?`,
    )
    .bind(body.installId)
    .first<{ uninstall_token_hash: string | null; revoked_at: number | null }>();

  if (!install || install.revoked_at || !install.uninstall_token_hash) {
    return json({ ok: true } satisfies RevokeInstallResponse, 200, headers);
  }

  const uninstallTokenHash = await hmacHex(
    requireSecret(env.INSTALL_PEPPER, 'INSTALL_PEPPER'),
    body.uninstallToken,
  );

  if (!timingSafeEqual(install.uninstall_token_hash, uninstallTokenHash)) {
    return errorJson('unauthorized', 401, headers, '등록 해제 권한이 없습니다.');
  }

  await db
    .prepare(
      `UPDATE installs
       SET revoked_at = ?, slot_no = NULL
       WHERE install_id = ?`,
    )
    .bind(Date.now(), body.installId)
    .run();

  return json({ ok: true } satisfies RevokeInstallResponse, 200, headers);
}
