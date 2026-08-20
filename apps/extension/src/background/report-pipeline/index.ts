import { buildFallbackReport } from '@qa-assistant/shared/report';
import type {
  CreateReportRequestPayload,
  CreateReportResponse,
} from '@qa-assistant/shared/share';
import {
  CLIENT_UPLOAD_ID_BYTES,
  REPORT_SHARE_SCHEMA_VERSION,
  SHARE_TOKEN_BYTES,
} from '@qa-assistant/shared/share';
import type { QaCapturePacket, QaReport } from '@qa-assistant/shared/types';

import { DEFAULT_API_ENDPOINT, DEFAULT_REPORT_SHARE_ENDPOINT } from '../../config';
import { registeredInstall } from '../install-lifecycle';
import {
  ensureContentScript,
  getActiveTab,
  openPopupIfAvailable,
  packetWithoutScreenshot,
  randomToken,
  type SummarizeResult,
  type WorkerResponse,
} from '../shared';

export async function startPick(): Promise<void> {
  await registeredInstall();

  const tab = await getActiveTab();

  await ensureContentScript(tab.id);
  await chrome.tabs.sendMessage(tab.id, { type: 'QA_START_PICK' });
}

export async function packetWithScreenshot(
  packet: QaCapturePacket,
  sender: chrome.runtime.MessageSender,
): Promise<QaCapturePacket> {
  const windowId = sender.tab?.windowId;

  if (typeof windowId !== 'number') return packet;

  try {
    const dataUrl = await chrome.tabs.captureVisibleTab(windowId, {
      format: 'png',
    });

    return {
      ...packet,
      screenshot: {
        dataUrl,
        capturedAt: new Date().toISOString(),
      },
    };
  } catch {
    return packet;
  }
}

export async function screenshotBlob(packet: QaCapturePacket): Promise<Blob | null> {
  const dataUrl = packet.screenshot?.dataUrl;

  if (!dataUrl) return null;

  try {
    const response = await fetch(dataUrl);

    return await response.blob();
  } catch {
    return null;
  }
}

export async function shareReport(
  packet: QaCapturePacket,
  report: QaReport | string | null,
  endpoint = DEFAULT_REPORT_SHARE_ENDPOINT,
): Promise<CreateReportResponse> {
  const { install, endpoint: targetEndpoint } = await registeredInstall(endpoint);
  const shareToken = randomToken(SHARE_TOKEN_BYTES);
  const payload: CreateReportRequestPayload = {
    schemaVersion: REPORT_SHARE_SCHEMA_VERSION,
    clientUploadId: randomToken(CLIENT_UPLOAD_ID_BYTES),
    shareToken,
    packet: packetWithoutScreenshot(packet),
    report,
  };
  const form = new FormData();
  const screenshot = await screenshotBlob(packet);
  const timestamp = Date.now();
  const url = new URL('/api/reports', targetEndpoint);

  form.append('payload', JSON.stringify(payload));

  if (screenshot) {
    form.append('screenshot', screenshot, 'screenshot.png');
  }

  const response = await fetch(url.toString(), {
    method: 'POST',
    headers: {
      Authorization: `Bearer ${install.installSecret}`,
      'X-QA-Install-Id': install.installId,
      'X-QA-Timestamp': String(timestamp),
      'X-QA-Nonce': randomToken(16),
    },
    body: form,
  });
  const body = (await response.json().catch(() => ({}))) as
    | CreateReportResponse
    | { error?: string; message?: string };

  if (!response.ok) {
    throw new Error(
      'message' in body && body.message
        ? body.message
        : `리포트 공유 실패 (${response.status})`,
    );
  }

  if (!('webUrl' in body) || !body.webUrl) {
    throw new Error('공유 URL 응답이 올바르지 않습니다.');
  }

  await chrome.storage.local.set({
    shareEndpoint: targetEndpoint,
    lastShare: {
      reportId: body.reportId,
      webUrl: body.webUrl,
      expiresAt: body.expiresAt,
      createdAt: timestamp,
    },
  });

  return body;
}

async function attemptSummarize(
  url: string,
  install: { installSecret: string; installId: string },
  requestPacket: unknown,
): Promise<{ response: Response; body: WorkerResponse }> {
  const response = await fetch(url, {
    method: 'POST',
    headers: {
      Authorization: `Bearer ${install.installSecret}`,
      'Content-Type': 'application/json',
      'X-QA-Install-Id': install.installId,
      'X-QA-Timestamp': String(Date.now()),
      'X-QA-Nonce': randomToken(16),
    },
    body: JSON.stringify({ packet: requestPacket }),
  });
  const body = (await response.json().catch(() => ({}))) as WorkerResponse;

  return { response, body };
}

function isTransient(status: number): boolean {
  return status >= 500;
}

function toError(error: unknown): Error {
  return error instanceof Error ? error : new Error('AI 드래프트 호출이 실패했습니다.');
}

function sleep400(): Promise<void> {
  return new Promise((resolve) => {
    setTimeout(resolve, 400);
  });
}

export async function summarize(
  packet: QaCapturePacket,
  endpoint?: string,
): Promise<SummarizeResult> {
  const { install, endpoint: targetEndpoint } = await registeredInstall(endpoint);

  const requestPacket = packetWithoutScreenshot(packet);
  const url = new URL('/summarize', targetEndpoint || DEFAULT_API_ENDPOINT).toString();

  // 1차 시도
  let firstError: Error;

  try {
    const { response, body } = await attemptSummarize(url, install, requestPacket);

    if (response.ok) {
      return { report: body.report || (body as QaReport) };
    }

    const message = body.error || `Worker가 ${response.status} 상태를 반환했습니다.`;

    // 4xx는 재시도 금지 — 결정론적 오류
    if (!isTransient(response.status)) {
      firstError = new Error(message);

      const warning = `AI 드래프트 호출 실패: ${firstError.message}`;

      return { report: buildFallbackReport(requestPacket), warning };
    }

    firstError = new Error(message);
  } catch (error) {
    firstError = toError(error);
  }

  // 2차 시도 (5xx 또는 네트워크 오류 후 400ms 백오프)
  await sleep400();

  try {
    const { response, body } = await attemptSummarize(url, install, requestPacket);

    if (response.ok) {
      return { report: body.report || (body as QaReport) };
    }

    const message = body.error || `Worker가 ${response.status} 상태를 반환했습니다.`;

    firstError = new Error(message);
  } catch (error) {
    firstError = toError(error);
  }

  return {
    report: buildFallbackReport(requestPacket),
    warning: `AI 드래프트 호출 실패: ${firstError.message}`,
  };
}

export { openPopupIfAvailable };
