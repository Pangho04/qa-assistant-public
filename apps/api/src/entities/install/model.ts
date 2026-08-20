import type { CreateInstallRequest } from '@qa-assistant/shared/share';
import {
  CLIENT_REGISTRATION_ID_MIN_LENGTH,
  INSTALL_TOKEN_MIN_LENGTH,
  isBase64UrlToken,
  normalizeDisplayName,
} from '@qa-assistant/shared/share';

export interface InstallRow {
  install_id: string;
  install_secret_hash: string;
  uninstall_token_hash: string | null;
  display_name: string | null;
  extension_id: string;
  client_registration_id: string | null;
  slot_no: number | null;
  created_at: number;
  revoked_at: number | null;
  last_used_at: number | null;
}

export function isSafeInstallId(value: unknown): value is string {
  if (typeof value !== 'string') return false;
  if (value.length < 16 || value.length > 80) return false;

  return (
    /^[A-Za-z0-9_-]+$/.test(value) ||
    /^[0-9a-f]{8}-[0-9a-f]{4}-[1-5][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i.test(
      value,
    )
  );
}

export function isActiveInstall(install: InstallRow): boolean {
  return (
    !install.revoked_at &&
    install.slot_no != null &&
    Boolean(install.display_name) &&
    Boolean(install.uninstall_token_hash)
  );
}

export function isValidInstallRequest(
  body: CreateInstallRequest | null,
): body is CreateInstallRequest {
  return Boolean(
    body &&
    normalizeDisplayName(body.displayName) &&
    body.extensionId &&
    isSafeInstallId(body.installId) &&
    isBase64UrlToken(body.installSecret, INSTALL_TOKEN_MIN_LENGTH) &&
    isBase64UrlToken(body.uninstallToken, INSTALL_TOKEN_MIN_LENGTH) &&
    isBase64UrlToken(body.clientRegistrationId, CLIENT_REGISTRATION_ID_MIN_LENGTH),
  );
}
