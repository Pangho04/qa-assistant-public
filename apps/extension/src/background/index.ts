import type { QaCapturePacket, QaReport } from '@qa-assistant/shared/types';

import { createInstall, registeredInstall } from './install-lifecycle';
import {
  openPopupIfAvailable,
  packetWithScreenshot,
  shareReport,
  startPick,
  summarize,
} from './report-pipeline';

type QaMessage =
  | { type: 'QA_PING' }
  | { type: 'QA_START_PICK' }
  | { type: 'QA_CAPTURED'; packet: QaCapturePacket }
  | {
      type: 'QA_SUMMARIZE';
      packet: QaCapturePacket;
      endpoint?: string;
    }
  | {
      type: 'QA_CREATE_INSTALL';
      endpoint?: string;
      displayName: string;
    }
  | {
      type: 'QA_SHARE_REPORT';
      endpoint?: string;
      packet: QaCapturePacket;
      report: QaReport | string | null;
    };

chrome.runtime.onMessage.addListener((message: QaMessage, sender, sendResponse) => {
  if (message?.type === 'QA_PING') {
    sendResponse({ ok: true });

    return false;
  }

  if (message?.type === 'QA_START_PICK') {
    startPick()
      .then(() => sendResponse({ ok: true }))
      .catch((error: Error) => sendResponse({ error: error.message }));

    return true;
  }

  if (message?.type === 'QA_CAPTURED') {
    registeredInstall()
      .then(() => packetWithScreenshot(message.packet, sender))
      .then(async (packet) => {
        await chrome.storage.local.set({ lastPacket: packet, lastReport: null });
      })
      .then(async () => {
        await openPopupIfAvailable();
        sendResponse({ ok: true });
      })
      .catch((error: Error) => sendResponse({ error: error.message }));

    return true;
  }

  if (message?.type === 'QA_SUMMARIZE') {
    summarize(message.packet, message.endpoint)
      .then(async ({ report, warning }) => {
        await chrome.storage.local.set({ lastReport: report });
        sendResponse({ report, warning });
      })
      .catch((error: Error) => sendResponse({ error: error.message }));

    return true;
  }

  if (message?.type === 'QA_CREATE_INSTALL') {
    createInstall(message.displayName, message.endpoint)
      .then((install) => sendResponse({ install }))
      .catch((error: Error) => sendResponse({ error: error.message }));

    return true;
  }

  if (message?.type === 'QA_SHARE_REPORT') {
    shareReport(message.packet, message.report, message.endpoint)
      .then((share) => sendResponse({ share }))
      .catch((error: Error) => sendResponse({ error: error.message }));

    return true;
  }

  return false;
});
