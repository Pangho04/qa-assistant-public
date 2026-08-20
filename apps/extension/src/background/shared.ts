import type { QaCapturePacket, QaReport } from '@qa-assistant/shared/types';

import type { PendingShareInstall, ShareInstall } from '../registration';

export type TabWithId = chrome.tabs.Tab & { id: number };

export type WorkerResponse = { error?: string; report?: QaReport };

export type SummarizeResult = {
  report: QaReport;
  warning?: string;
};

export type StoredShareState = {
  pendingShareInstall?: PendingShareInstall;
  shareEndpoint?: string;
  shareInstall?: ShareInstall;
};

export function randomToken(bytes: number): string {
  const values = new Uint8Array(bytes);

  crypto.getRandomValues(values);

  return btoa(String.fromCharCode(...values))
    .replace(/\+/g, '-')
    .replace(/\//g, '_')
    .replace(/=+$/, '');
}

export function normalizeEndpoint(endpoint: string): string {
  const url = new URL(endpoint);

  url.hash = '';
  url.search = '';

  return url.toString().replace(/\/$/, '');
}

export async function getActiveTab(): Promise<TabWithId> {
  const [tab] = await chrome.tabs.query({ active: true, currentWindow: true });

  if (!tab?.id) throw new Error('활성 탭을 찾을 수 없습니다.');

  return tab as TabWithId;
}

export async function ensureContentScript(tabId: number): Promise<void> {
  try {
    await chrome.tabs.sendMessage(tabId, { type: 'QA_PING' });
  } catch {
    await chrome.scripting.executeScript({
      target: { tabId },
      files: ['assets/content-script.js'],
    });
  }
}

export async function openPopupIfAvailable(): Promise<void> {
  try {
    await chrome.action.openPopup();
  } catch {
    // Chrome versions before broad openPopup support may reject this call.
  }
}

export function packetWithoutScreenshot(packet: QaCapturePacket): QaCapturePacket {
  const rest = { ...packet };

  delete rest.screenshot;

  return rest;
}
