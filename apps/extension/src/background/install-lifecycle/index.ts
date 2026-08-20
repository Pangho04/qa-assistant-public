import {
  CLIENT_REGISTRATION_ID_BYTES,
  INSTALL_SECRET_BYTES,
  REGISTRATION_REQUIRED_MESSAGE,
  UNINSTALL_TOKEN_BYTES,
} from '@qa-assistant/shared/share';
import type { CreateInstallResponse } from '@qa-assistant/shared/share';

import { DEFAULT_REPORT_SHARE_ENDPOINT, DEFAULT_REPORT_WEB_URL } from '../../config';
import {
  buildInstallRequest,
  buildUninstallUrl,
  completeInstall,
  isRegisteredInstall,
} from '../../registration';
import type { PendingShareInstall, ShareInstall } from '../../registration';
import { normalizeEndpoint, randomToken, type StoredShareState } from '../shared';

export async function registeredInstall(
  endpoint = DEFAULT_REPORT_SHARE_ENDPOINT,
): Promise<{ install: ShareInstall; endpoint: string }> {
  const stored = (await chrome.storage.local.get([
    'shareEndpoint',
    'shareInstall',
  ])) as StoredShareState;
  const targetEndpoint = normalizeEndpoint(
    endpoint || stored.shareEndpoint || DEFAULT_REPORT_SHARE_ENDPOINT,
  );

  if (!isRegisteredInstall(stored.shareInstall)) {
    throw new Error(REGISTRATION_REQUIRED_MESSAGE);
  }

  if (stored.shareInstall.endpoint !== targetEndpoint) {
    throw new Error(
      '등록된 공유 서버 정보가 현재 설정과 다릅니다. 이름을 다시 등록해 주세요.',
    );
  }

  return { install: stored.shareInstall, endpoint: targetEndpoint };
}

export async function setExtensionUninstallUrl(install: ShareInstall): Promise<boolean> {
  const reportWebBaseUrl = install.reportWebBaseUrl || DEFAULT_REPORT_WEB_URL;

  if (!reportWebBaseUrl || reportWebBaseUrl.includes('example.')) return true;

  try {
    await chrome.runtime.setUninstallURL(buildUninstallUrl(install, reportWebBaseUrl));

    return false;
  } catch {
    return true;
  }
}

export function createPendingShareInstall(
  displayName: string,
  endpoint: string,
): PendingShareInstall {
  return {
    clientRegistrationId: randomToken(CLIENT_REGISTRATION_ID_BYTES),
    displayName,
    endpoint,
    installId: crypto.randomUUID(),
    installSecret: randomToken(INSTALL_SECRET_BYTES),
    uninstallToken: randomToken(UNINSTALL_TOKEN_BYTES),
  };
}

export async function pendingShareInstall(
  displayName: string,
  endpoint: string,
): Promise<PendingShareInstall> {
  const stored = (await chrome.storage.local.get([
    'pendingShareInstall',
  ])) as StoredShareState;
  const pending = stored.pendingShareInstall;

  if (
    pending?.displayName === displayName &&
    pending.endpoint === endpoint &&
    pending.installId &&
    pending.installSecret &&
    pending.uninstallToken &&
    pending.clientRegistrationId
  ) {
    return pending;
  }

  const nextPending = createPendingShareInstall(displayName, endpoint);

  await chrome.storage.local.set({
    pendingShareInstall: nextPending,
    shareEndpoint: endpoint,
  });

  return nextPending;
}

export async function postInstall(
  pending: PendingShareInstall,
  targetEndpoint: string,
  attemptIndex: number,
): Promise<ShareInstall> {
  const url = new URL('/api/installs', targetEndpoint);
  const payload = buildInstallRequest(
    pending,
    chrome.runtime.id || 'development',
    navigator.userAgent,
  );
  const response = await fetch(url.toString(), {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify(payload),
  });
  const body = (await response.json().catch(() => ({}))) as
    | CreateInstallResponse
    | { error?: string; message?: string };

  if (!response.ok) {
    const message =
      'message' in body && body.message
        ? body.message
        : `사용자 등록 실패 (${response.status})`;

    if ('error' in body && body.error === 'conflict' && attemptIndex < 2) {
      throw new Error('retryable-conflict');
    }

    throw new Error(message);
  }

  if (!('installId' in body) || !body.installId || !body.slotNo) {
    throw new Error('사용자 등록 응답이 올바르지 않습니다.');
  }

  return completeInstall(pending, body);
}

export async function createInstall(
  displayName: string,
  endpoint = DEFAULT_REPORT_SHARE_ENDPOINT,
): Promise<ShareInstall> {
  const targetEndpoint = normalizeEndpoint(endpoint);
  const pending = await pendingShareInstall(displayName, targetEndpoint);

  let install: ShareInstall;

  try {
    install = await postInstall(pending, targetEndpoint, 1);
  } catch (error) {
    if (!(error instanceof Error) || error.message !== 'retryable-conflict') {
      throw error;
    }

    const nextPending = createPendingShareInstall(displayName, targetEndpoint);

    await chrome.storage.local.set({
      pendingShareInstall: nextPending,
      shareEndpoint: targetEndpoint,
    });

    install = await postInstall(nextPending, targetEndpoint, 2);
  }

  const uninstallWarning = await setExtensionUninstallUrl(install);
  const storedInstall = { ...install, uninstallWarning };

  await chrome.storage.local.set({
    shareEndpoint: targetEndpoint,
    shareInstall: storedInstall,
  });
  await chrome.storage.local.remove('pendingShareInstall');

  return storedInstall;
}
