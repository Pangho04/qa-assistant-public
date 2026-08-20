import type { AiResponseFormat } from '@qa-assistant/shared/report';
import type { PromptMessage } from '@qa-assistant/shared/types';

export interface AiBinding {
  run(
    model: string,
    options: {
      messages: PromptMessage[];
      max_tokens: number;
      response_format: AiResponseFormat;
      temperature: number;
    },
  ): Promise<unknown>;
}

export interface Env {
  AI?: AiBinding;
  DB?: D1Database;
  REPORTS_BUCKET?: R2Bucket;
  ALLOWED_ORIGINS?: string;
  ALLOWED_WEB_ORIGINS?: string;
  ALLOWED_EXTENSION_IDS?: string;
  MODEL_NAME?: string;
  REPORT_WEB_BASE_URL?: string;
  TOKEN_PEPPER?: string;
  INSTALL_PEPPER?: string;
  RATE_LIMIT_PEPPER?: string;
  REGISTRATION_RATE_LIMIT_PER_HOUR?: string;
  R2_BUCKET_NAME?: string;
  R2_STORAGE_SOFT_LIMIT_BYTES?: string;
  R2_STORAGE_CLEAN_TARGET_BYTES?: string;
  R2_CLASS_A_MONTHLY_LIMIT?: string;
  R2_CLASS_B_MONTHLY_LIMIT?: string;
  R2_CLEANUP_BATCH_REPORTS?: string;
  R2_RESERVATION_RETRY_MAX?: string;
  R2_CLAIM_TTL_SECONDS?: string;
  R2_COMPENSATION_RUNNING_TTL_SEC?: string;
  R2_COMPENSATION_MAX_ATTEMPTS?: string;
  R2_TOMBSTONE_RETENTION_DAYS?: string;
  BILLING_PERIOD_START_DAY?: string;
}

export function requireDb(env: Env): D1Database {
  if (!env.DB) throw new Error('D1 DB binding is missing.');

  return env.DB;
}

export function requireBucket(env: Env): R2Bucket {
  if (!env.REPORTS_BUCKET) throw new Error('R2 bucket binding is missing.');

  return env.REPORTS_BUCKET;
}

export function requireSecret(value: string | undefined, name: string): string {
  if (!value) throw new Error(`${name} is missing.`);

  return value;
}
