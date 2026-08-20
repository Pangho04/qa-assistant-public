import { afterEach, describe, expect, it, vi } from 'vitest';

import { apiUrl } from '../../../app/config/env';
import { fetchReportShare, fetchScreenshotBlob, revokeInstall } from './report-api';

describe('report API client', () => {
  afterEach(() => {
    vi.restoreAllMocks();
  });

  it('fetches report payloads with bearer auth', async () => {
    const fetchMock = vi.fn().mockResolvedValue(
      new Response(
        JSON.stringify({
          metadata: {
            reportId: 'report-1',
            schemaVersion: 1,
            hasScreenshot: false,
            createdAt: 1,
            expiresAt: 2,
          },
          packet: {
            page: {},
          },
          report: null,
        }),
        { status: 200 },
      ),
    );

    vi.stubGlobal('fetch', fetchMock);

    await expect(fetchReportShare('report-1', 'secret')).resolves.toMatchObject({
      metadata: {
        reportId: 'report-1',
      },
    });
    expect(fetchMock).toHaveBeenCalledWith(apiUrl('/api/reports/report-1'), {
      headers: {
        Authorization: 'Bearer secret',
      },
    });
  });

  it('builds API URLs from Vercel public API base url', () => {
    expect(apiUrl('/api/reports/report-1', 'https://worker.example.com')).toBe(
      'https://worker.example.com/api/reports/report-1',
    );
    expect(apiUrl('/api/reports/report-1', 'https://worker.example.com/api')).toBe(
      'https://worker.example.com/api/reports/report-1',
    );
    expect(apiUrl('/api/reports/report-1', 'notaurl')).toBe('/api/reports/report-1');
    expect(() =>
      apiUrl('/api/reports/report-1', 'notaurl', { requireBaseUrl: true }),
    ).toThrow('VITE_QA_API_BASE_URL');
  });

  it('fetches screenshot blobs with bearer auth', async () => {
    const fetchMock = vi.fn().mockResolvedValue(
      new Response(new Blob(['image'], { type: 'image/png' }), {
        status: 200,
      }),
    );

    vi.stubGlobal('fetch', fetchMock);

    await expect(fetchScreenshotBlob('report-1', 'secret')).resolves.toBeInstanceOf(Blob);
    expect(fetchMock).toHaveBeenCalledWith(apiUrl('/api/reports/report-1/screenshot'), {
      headers: {
        Authorization: 'Bearer secret',
      },
    });
  });

  it('revokes installs through the API', async () => {
    const fetchMock = vi.fn().mockResolvedValue(
      new Response(JSON.stringify({ ok: true }), {
        status: 200,
      }),
    );

    vi.stubGlobal('fetch', fetchMock);

    await expect(
      revokeInstall('install-1', 'token-1', 'https://worker.example.com'),
    ).resolves.toEqual({
      ok: true,
    });
    expect(fetchMock).toHaveBeenCalledWith(
      apiUrl('/api/installs/revoke', 'https://worker.example.com'),
      {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
        },
        body: JSON.stringify({
          installId: 'install-1',
          uninstallToken: 'token-1',
        }),
      },
    );
  });
});
