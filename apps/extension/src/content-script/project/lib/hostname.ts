import type { QaProjectEnvironment } from '@qa-assistant/shared/types';

export function isLocalHostname(hostname: string): boolean {
  return (
    hostname === 'localhost' ||
    hostname === '127.0.0.1' ||
    hostname === '0.0.0.0' ||
    hostname === '[::1]' ||
    hostname.endsWith('.localhost')
  );
}

export function urlPathMatches(currentPath: string, patternPath: string): boolean {
  const normalizedPattern =
    patternPath.endsWith('/') && patternPath !== '/'
      ? patternPath.slice(0, -1)
      : patternPath;

  if (normalizedPattern === '/') return true;

  return (
    currentPath === normalizedPattern || currentPath.startsWith(`${normalizedPattern}/`)
  );
}

export function normalizedProjectEnvironment(
  value?: string | null,
): QaProjectEnvironment {
  const text = value?.trim().toLowerCase();

  if (text === 'prod' || text === 'production') return 'production';

  if (text === 'dev' || text === 'development') return 'development';

  if (text === 'local' || text === 'localhost') return 'local';

  return 'unknown';
}
