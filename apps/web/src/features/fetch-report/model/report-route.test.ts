import { describe, expect, it, vi } from 'vitest';

import {
  consumeShareToken,
  isUninstallRoute,
  readReportRoute,
  readShareTokenFromHash,
  readUninstallParams,
  reportPath,
  tokenStorageKey,
} from './report-route';

describe('report route helpers', () => {
  it('builds encoded report routes', () => {
    expect(reportPath('abc 123')).toBe('/reports/abc%20123');
  });

  it('reads report ids from report routes', () => {
    expect(readReportRoute('/reports/abc%20123')).toEqual({ reportId: 'abc 123' });
    expect(readReportRoute('/')).toBeNull();
  });

  it('reads fragment tokens', () => {
    expect(readShareTokenFromHash('#token=secret%20123')).toBe('secret 123');
    expect(readShareTokenFromHash('#other=value')).toBeNull();
  });

  it('reads uninstall route params from fragments', () => {
    expect(isUninstallRoute('/uninstall')).toBe(true);
    expect(isUninstallRoute('/reports/report-1')).toBe(false);
    expect(
      readUninstallParams(
        '#installId=install-1&token=uninstall-token&name=%ED%99%8D%EA%B8%B8%EB%8F%99&apiEndpoint=https%3A%2F%2Fworker.example.com',
      ),
    ).toEqual({
      apiEndpoint: 'https://worker.example.com',
      displayName: '홍길동',
      installId: 'install-1',
      uninstallToken: 'uninstall-token',
    });
    expect(readUninstallParams('#installId=install-1')).toBeNull();
  });

  it('builds stable session storage keys', () => {
    expect(tokenStorageKey('report-1')).toBe('qa-report-token:report-1');
  });

  it('moves fragment token into storage and calls cleanup', () => {
    const values = new Map<string, string>();
    const cleanup = vi.fn();
    const storage = {
      getItem: (key: string) => values.get(key) || null,
      setItem: (key: string, value: string) => {
        values.set(key, value);
      },
    };

    expect(consumeShareToken('report-1', '#token=secret', storage, cleanup)).toBe(
      'secret',
    );
    expect(values.get('qa-report-token:report-1')).toBe('secret');
    expect(cleanup).toHaveBeenCalledTimes(1);
    expect(consumeShareToken('report-1', '', storage, cleanup)).toBe('secret');
  });
});
