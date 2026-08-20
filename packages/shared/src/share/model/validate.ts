import type { QaCapturePacket, QaReport } from '../../types';

export const REPORT_SHARE_SCHEMA_VERSION = 1;
export const REPORT_TTL_DAYS = 14;
export const MAX_REPORT_JSON_BYTES = 2_000_000;
export const MAX_SCREENSHOT_BYTES = 4_000_000;
export const MAX_ANNOTATIONS = 30;
export const MAX_STRING_LENGTH = 50_000;
export const MAX_URL_LENGTH = 2_048;
export const MAX_OBJECT_DEPTH = 9;
export const NONCE_TTL_MS = 10 * 60 * 1000;
export const CLOCK_SKEW_MS = 5 * 60 * 1000;
export const PENDING_UPLOAD_TIMEOUT_MS = 10 * 60 * 1000;
export const SHARE_TOKEN_BYTES = 32;
export const INSTALL_SECRET_BYTES = 32;
export const UNINSTALL_TOKEN_BYTES = 32;
export const CLIENT_REGISTRATION_ID_BYTES = 16;
export const CLIENT_UPLOAD_ID_BYTES = 16;
export const SHARE_TOKEN_MIN_LENGTH = 32;
export const CLIENT_UPLOAD_ID_MIN_LENGTH = 16;
export const INSTALL_TOKEN_MIN_LENGTH = 32;
export const CLIENT_REGISTRATION_ID_MIN_LENGTH = 16;
export const INSTALL_CAPACITY = 15;
export const DISPLAY_NAME_MIN_LENGTH = 2;
export const DISPLAY_NAME_MAX_LENGTH = 30;
export const CAPACITY_FULL_MESSAGE = '사용 인원이 다 찼습니다. 관리자에게 요청해 주세요.';
export const REGISTRATION_REQUIRED_MESSAGE = '사용자 이름 등록 후 사용할 수 있습니다.';

export type ReportShareErrorCode =
  | 'unauthorized'
  | 'not_found'
  | 'expired'
  | 'conflict'
  | 'invalid_json'
  | 'invalid_schema'
  | 'payload_too_large'
  | 'invalid_image'
  | 'network_error'
  | 'server_error'
  | 'rate_limited'
  | 'capacity_full'
  | 'registration_required'
  | 'r2_invalid_request'
  | 'r2_report_gone'
  | 'r2_storage_limit'
  | 'r2_write_limit'
  | 'r2_read_limit'
  | 'r2_internal_error'
  | 'r2_storage_state_error'
  | 'r2_busy'
  | 'r2_backfill_in_progress';

export type ReportShareStatus = 'pending' | 'active' | 'failed';

export interface CreateInstallRequest {
  displayName: string;
  extensionId: string;
  installId: string;
  installSecret: string;
  uninstallToken: string;
  clientRegistrationId: string;
  installLabel?: string;
}

export interface CreateInstallResponse {
  installId: string;
  createdAt: number;
  reportWebBaseUrl?: string;
  slotNo: number;
}

export interface RevokeInstallRequest {
  installId: string;
  uninstallToken: string;
}

export interface RevokeInstallResponse {
  ok: true;
}

export interface CreateReportRequestPayload {
  schemaVersion: typeof REPORT_SHARE_SCHEMA_VERSION;
  clientUploadId: string;
  shareToken: string;
  packet: QaCapturePacket;
  report: QaReport | string | null;
}

export interface CreateReportResponse {
  reportId: string;
  webUrl: string;
  expiresAt: number;
  schemaVersion: typeof REPORT_SHARE_SCHEMA_VERSION;
}

export interface ReportShareMetadata {
  reportId: string;
  schemaVersion: typeof REPORT_SHARE_SCHEMA_VERSION;
  projectName?: string | null;
  environment?: string | null;
  pageUrl?: string | null;
  hasScreenshot: boolean;
  createdAt: number;
  expiresAt: number;
}

export interface ReportSharePayload {
  metadata: ReportShareMetadata;
  packet: QaCapturePacket;
  report: QaReport | string | null;
}

export interface ShareValidationResult {
  ok: boolean;
  error?: ReportShareErrorCode;
  message?: string;
}

type JsonLike =
  | string
  | number
  | boolean
  | null
  | undefined
  | JsonLike[]
  | { [key: string]: JsonLike };

function byteLength(value: string): number {
  return new TextEncoder().encode(value).byteLength;
}

function isPlainObject(value: unknown): value is Record<string, unknown> {
  if (!value || typeof value !== 'object') return false;

  const prototype = Object.getPrototypeOf(value);

  return prototype === Object.prototype || prototype === null;
}

export function isBase64UrlToken(value: string, minLength: number): boolean {
  return value.length >= minLength && /^[A-Za-z0-9_-]+$/.test(value);
}

export function normalizeDisplayName(value: unknown): string | null {
  if (typeof value !== 'string') return null;

  const normalized = value.trim().normalize('NFC');

  if (
    normalized.length < DISPLAY_NAME_MIN_LENGTH ||
    normalized.length > DISPLAY_NAME_MAX_LENGTH
  ) {
    return null;
  }

  const hasControlCharacter = Array.from(normalized).some((character) => {
    const codePoint = character.codePointAt(0) || 0;

    return codePoint <= 31 || codePoint === 127;
  });

  if (hasControlCharacter) return null;

  return normalized;
}

function validateJsonShape(value: unknown, depth = 0): ShareValidationResult {
  if (depth > MAX_OBJECT_DEPTH) {
    return {
      ok: false,
      error: 'invalid_schema',
      message: `JSON depth must be ${MAX_OBJECT_DEPTH} or less.`,
    };
  }

  if (typeof value === 'string' && value.length > MAX_STRING_LENGTH) {
    return {
      ok: false,
      error: 'invalid_schema',
      message: `String length must be ${MAX_STRING_LENGTH} or less.`,
    };
  }

  if (Array.isArray(value)) {
    const invalidItem = value
      .map((item) => validateJsonShape(item, depth + 1))
      .find((result) => !result.ok);

    if (invalidItem) return invalidItem;

    return { ok: true };
  }

  if (value && typeof value === 'object') {
    if (!isPlainObject(value)) {
      return {
        ok: false,
        error: 'invalid_schema',
        message: 'Only plain JSON objects are allowed.',
      };
    }

    const entries = Object.entries(value);

    for (let index = 0; index < entries.length; index += 1) {
      const [key, item] = entries[index];

      if (key === '__proto__' || key === 'constructor' || key === 'prototype') {
        return {
          ok: false,
          error: 'invalid_schema',
          message: 'Prototype pollution keys are not allowed.',
        };
      }

      if (key.length > MAX_STRING_LENGTH) {
        return {
          ok: false,
          error: 'invalid_schema',
          message: `Object keys must be ${MAX_STRING_LENGTH} chars or less.`,
        };
      }

      const result = validateJsonShape(item, depth + 1);

      if (!result.ok) return result;
    }
  }

  return { ok: true };
}

export function reportExpiresAt(now = Date.now()): number {
  return now + REPORT_TTL_DAYS * 24 * 60 * 60 * 1000;
}

export function isReportExpired(expiresAt: number, now = Date.now()): boolean {
  return expiresAt <= now;
}

export function safeHttpUrl(value: string | null | undefined): string | null {
  if (!value || value.length > MAX_URL_LENGTH) return null;

  try {
    const url = new URL(value);

    if (url.protocol !== 'http:' && url.protocol !== 'https:') return null;

    return url.toString();
  } catch {
    return null;
  }
}

export function validateCreateReportPayload(
  payload: unknown,
): payload is CreateReportRequestPayload {
  if (!isPlainObject(payload)) return false;
  if (payload.schemaVersion !== REPORT_SHARE_SCHEMA_VERSION) return false;

  if (
    typeof payload.clientUploadId !== 'string' ||
    !isBase64UrlToken(payload.clientUploadId, CLIENT_UPLOAD_ID_MIN_LENGTH)
  ) {
    return false;
  }

  if (
    typeof payload.shareToken !== 'string' ||
    !isBase64UrlToken(payload.shareToken, SHARE_TOKEN_MIN_LENGTH)
  ) {
    return false;
  }

  if (!payload.packet || typeof payload.packet !== 'object') return false;
  if (!('report' in payload)) return false;

  const annotations = (payload.packet as QaCapturePacket).annotations || [];

  if (annotations.length > MAX_ANNOTATIONS) return false;

  const serialized = JSON.stringify(payload);

  if (byteLength(serialized) > MAX_REPORT_JSON_BYTES) return false;

  return validateJsonShape(payload as JsonLike).ok;
}

export function validateSharePayload(payload: unknown): payload is ReportSharePayload {
  if (!isPlainObject(payload)) return false;
  if (!isPlainObject(payload.metadata)) return false;
  if (payload.metadata.schemaVersion !== REPORT_SHARE_SCHEMA_VERSION) return false;
  if (typeof payload.metadata.reportId !== 'string') return false;
  if (typeof payload.metadata.expiresAt !== 'number') return false;
  if (!payload.packet || typeof payload.packet !== 'object') return false;
  if (!('report' in payload)) return false;

  return validateJsonShape(payload as JsonLike).ok;
}

export function buildReportWebUrl(
  baseUrl: string,
  reportId: string,
  shareToken: string,
): string {
  const url = new URL(`/reports/${encodeURIComponent(reportId)}`, baseUrl);

  url.hash = `token=${encodeURIComponent(shareToken)}`;

  return url.toString();
}

export function parseBearerToken(value: string | null): string | null {
  if (!value) return null;

  const match = /^Bearer\s+(.+)$/i.exec(value.trim());

  return match?.[1] || null;
}

export function timingSafeEqual(a: string, b: string): boolean {
  if (a.length !== b.length) return false;

  let result = 0;

  for (let index = 0; index < a.length; index += 1) {
    result += a.charCodeAt(index) === b.charCodeAt(index) ? 0 : 1;
  }

  return result === 0;
}
