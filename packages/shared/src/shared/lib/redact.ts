const EMAIL_RE = /[\w.+-]+@[\w-]+\.[\w.-]+/g;
const JWT_RE = /\beyJ[\w-]+\.[\w-]+\.[\w-]+\b/g;
const LONG_DIGITS_RE = /\b\d[\d -]{10,}\d\b/g;

export function redactPii(value: string | null | undefined): string | null | undefined {
  if (value == null) return value;

  return String(value)
    .replace(JWT_RE, '[redacted-token]')
    .replace(EMAIL_RE, '[redacted-email]')
    .replace(LONG_DIGITS_RE, '[redacted-number]');
}
