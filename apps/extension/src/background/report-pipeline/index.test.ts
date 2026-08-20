import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import type { ShareInstall } from '../../registration';
import { registeredInstall } from '../install-lifecycle';
import { summarize } from './index';

// Mock registeredInstall before importing summarize
vi.mock('../install-lifecycle', () => ({
  registeredInstall: vi.fn(),
}));

// Mock buildFallbackReport
vi.mock('@qa-assistant/shared/report', () => ({
  buildFallbackReport: vi.fn(() => ({ type: 'fallback' })),
}));

const mockInstall: ShareInstall = {
  clientRegistrationId: 'crid',
  displayName: 'Tester',
  endpoint: 'https://worker.example.com',
  installId: 'iid',
  installSecret: 'secret',
  uninstallToken: 'ut',
  createdAt: 1,
  slotNo: 1,
};

const mockPacket = {
  url: 'https://example.com',
  title: 'Test Page',
  elements: [],
  capturedAt: '2026-01-01T00:00:00.000Z',
} as Parameters<typeof summarize>[0];

beforeEach(() => {
  vi.clearAllMocks();
  vi.useFakeTimers();
  vi.mocked(registeredInstall).mockResolvedValue({
    install: mockInstall,
    endpoint: 'https://worker.example.com',
  });
});

afterEach(() => {
  vi.useRealTimers();
});

describe('summarize — 5xx 재시도', () => {
  it('첫 시도 500 → 재시도 200 시 성공 report 반환 (fallback 아님)', async () => {
    const reportFromServer = { title: 'Server Report', sections: [] };
    const capturedNonces: string[] = [];

    let callCount = 0;
    const mockFetch = vi.fn((_url: string, init?: RequestInit) => {
      const nonce = (init?.headers as Record<string, string>)?.['X-QA-Nonce'];

      if (nonce) capturedNonces.push(nonce);
      callCount += 1;

      if (callCount === 1) {
        return Promise.resolve({
          ok: false,
          status: 500,
          json: () => Promise.resolve({ error: 'server_error' }),
        } as Response);
      }

      return Promise.resolve({
        ok: true,
        status: 200,
        json: () => Promise.resolve({ report: reportFromServer }),
      } as Response);
    });

    vi.stubGlobal('fetch', mockFetch);

    const pending = summarize(mockPacket);

    // 1차 시도(500) 처리 후 400ms 백오프를 fake timer로 즉시 진행
    await vi.advanceTimersByTimeAsync(400);

    const result = await pending;

    expect(mockFetch).toHaveBeenCalledTimes(2);
    expect(result.report).toEqual(reportFromServer);
    expect(result.warning).toBeUndefined();

    // 두 시도의 nonce가 달라야 함 (replay 보호)
    expect(capturedNonces).toHaveLength(2);
    expect(capturedNonces[0]).not.toEqual(capturedNonces[1]);
  });

  it('첫 시도 503 → 재시도도 503 → fallback + warning 반환', async () => {
    const mockFetch = vi.fn(() =>
      Promise.resolve({
        ok: false,
        status: 503,
        json: () => Promise.resolve({ error: 'unavailable' }),
      } as Response),
    );

    vi.stubGlobal('fetch', mockFetch);

    const pending = summarize(mockPacket);

    await vi.advanceTimersByTimeAsync(400);

    const result = await pending;

    expect(mockFetch).toHaveBeenCalledTimes(2);
    expect(result.warning).toBeDefined();
    expect(result.report).toEqual({ type: 'fallback' });
  });

  it('네트워크 오류 throw → 재시도 후 성공 시 report 반환', async () => {
    const reportFromServer = { title: 'Recovered', sections: [] };
    let callCount = 0;
    const mockFetch = vi.fn(() => {
      callCount += 1;

      if (callCount === 1) {
        return Promise.reject(new Error('network failure'));
      }

      return Promise.resolve({
        ok: true,
        status: 200,
        json: () => Promise.resolve({ report: reportFromServer }),
      } as Response);
    });

    vi.stubGlobal('fetch', mockFetch);

    const pending = summarize(mockPacket);

    await vi.advanceTimersByTimeAsync(400);

    const result = await pending;

    expect(mockFetch).toHaveBeenCalledTimes(2);
    expect(result.report).toEqual(reportFromServer);
    expect(result.warning).toBeUndefined();
  });

  it('4xx는 재시도 금지 — 1회만 호출 후 fallback 반환', async () => {
    const mockFetch = vi.fn(() =>
      Promise.resolve({
        ok: false,
        status: 401,
        json: () => Promise.resolve({ error: 'unauthorized' }),
      } as Response),
    );

    vi.stubGlobal('fetch', mockFetch);

    const result = await summarize(mockPacket);

    expect(mockFetch).toHaveBeenCalledTimes(1);
    expect(result.warning).toBeDefined();
    expect(result.report).toEqual({ type: 'fallback' });
  });

  it('첫 시도 성공 — 1회만 호출', async () => {
    const reportFromServer = { title: 'Immediate', sections: [] };
    const mockFetch = vi.fn(() =>
      Promise.resolve({
        ok: true,
        status: 200,
        json: () => Promise.resolve({ report: reportFromServer }),
      } as Response),
    );

    vi.stubGlobal('fetch', mockFetch);

    const result = await summarize(mockPacket);

    expect(mockFetch).toHaveBeenCalledTimes(1);
    expect(result.report).toEqual(reportFromServer);
  });
});
