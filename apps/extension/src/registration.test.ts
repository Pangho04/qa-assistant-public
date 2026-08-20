import { describe, expect, it } from 'vitest';

import {
  buildInstallRequest,
  buildUninstallUrl,
  completeInstall,
  isRegisteredInstall,
} from './registration';
import type { PendingShareInstall } from './registration';

const pending: PendingShareInstall = {
  clientRegistrationId: 'client-registration-id',
  displayName: 'Reviewer One',
  endpoint: 'https://worker.example.com',
  installId: 'install-id',
  installSecret: 'install-secret',
  uninstallToken: 'uninstall-token',
};

describe('extension registration helpers', () => {
  it('builds install requests without exposing server-generated secrets', () => {
    expect(buildInstallRequest(pending, 'extension-id', 'test-agent')).toEqual({
      clientRegistrationId: 'client-registration-id',
      displayName: 'Reviewer One',
      extensionId: 'extension-id',
      installId: 'install-id',
      installLabel: 'test-agent',
      installSecret: 'install-secret',
      uninstallToken: 'uninstall-token',
    });
  });

  it('keeps pending identity when completing a registration response', () => {
    const install = completeInstall(pending, {
      createdAt: 1,
      installId: 'install-id',
      reportWebBaseUrl: 'https://web.example.com',
      slotNo: 3,
    });

    expect(install).toMatchObject({
      clientRegistrationId: 'client-registration-id',
      displayName: 'Reviewer One',
      endpoint: 'https://worker.example.com',
      installSecret: 'install-secret',
      reportWebBaseUrl: 'https://web.example.com',
      slotNo: 3,
      uninstallToken: 'uninstall-token',
    });
    expect(isRegisteredInstall(install)).toBe(true);
  });

  it('builds uninstall URLs with web base and original API endpoint', () => {
    const install = completeInstall(pending, {
      createdAt: 1,
      installId: 'install-id',
      reportWebBaseUrl: 'https://web.example.com',
      slotNo: 1,
    });
    const url = new URL(buildUninstallUrl(install, 'https://fallback.example.com'));
    const params = new URLSearchParams(url.hash.replace(/^#/, ''));

    expect(url.origin).toBe('https://web.example.com');
    expect(params.get('apiEndpoint')).toBe('https://worker.example.com');
    expect(params.get('installId')).toBe('install-id');
    expect(params.get('name')).toBe('Reviewer One');
    expect(params.get('token')).toBe('uninstall-token');
  });

  it('rejects incomplete registered install data', () => {
    expect(isRegisteredInstall(undefined)).toBe(false);
    expect(
      isRegisteredInstall({
        ...completeInstall(pending, {
          createdAt: 1,
          installId: 'install-id',
          slotNo: 1,
        }),
        uninstallToken: '',
      }),
    ).toBe(false);
  });
});
