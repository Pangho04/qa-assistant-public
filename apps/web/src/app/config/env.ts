const rawApiBaseUrl = import.meta.env.VITE_QA_API_BASE_URL?.trim() || '';
const shouldRequireApiBaseUrl = import.meta.env.PROD;

type ApiUrlOptions = {
  requireBaseUrl?: boolean;
};

function normalizeApiBaseUrl(value: string): string {
  if (!value) return '';

  try {
    const url = new URL(value);

    if (url.protocol !== 'http:' && url.protocol !== 'https:') return '';

    url.hash = '';
    url.search = '';

    const normalizedPath = url.pathname.replace(/\/+$/, '');

    url.pathname = normalizedPath === '/api' ? '' : normalizedPath;

    return url.toString().replace(/\/$/, '');
  } catch {
    return '';
  }
}

export const WEB_API_BASE_URL = normalizeApiBaseUrl(rawApiBaseUrl);

export function apiUrl(
  path: string,
  baseUrl = WEB_API_BASE_URL,
  options: ApiUrlOptions = {},
): string {
  const normalizedBaseUrl = normalizeApiBaseUrl(baseUrl);

  if (!normalizedBaseUrl) {
    if (options.requireBaseUrl ?? shouldRequireApiBaseUrl) {
      throw new Error(
        'VITE_QA_API_BASE_URL is required for hosted report web deployments.',
      );
    }

    return path;
  }

  return new URL(path.replace(/^\//, ''), `${normalizedBaseUrl}/`).toString();
}
