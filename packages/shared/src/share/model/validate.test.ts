import { describe, expect, it } from 'vitest';

import { buildFallbackReport } from '../../entities/report/lib/fallback';
import {
  MAX_OBJECT_DEPTH,
  MAX_STRING_LENGTH,
  REPORT_SHARE_SCHEMA_VERSION,
  buildReportWebUrl,
  isReportExpired,
  parseBearerToken,
  reportExpiresAt,
  safeHttpUrl,
  timingSafeEqual,
  validateCreateReportPayload,
} from './validate';

describe('share contract helpers', () => {
  const clientUploadId = 'abcdefghijklmnop';
  const shareToken = 'abcdefghijklmnopqrstuvwxyzABCDEF';

  it('builds report URLs with fragment bearer token', () => {
    expect(
      buildReportWebUrl('https://qa-report.example.com', 'abc 123', 'secret token'),
    ).toBe('https://qa-report.example.com/reports/abc%20123#token=secret%20token');
  });

  it('validates create report payloads', () => {
    expect(
      validateCreateReportPayload({
        schemaVersion: REPORT_SHARE_SCHEMA_VERSION,
        clientUploadId,
        shareToken,
        packet: {
          page: {
            url: 'https://example.com/',
          },
          annotations: [],
        },
        report: null,
      }),
    ).toBe(true);

    expect(
      validateCreateReportPayload({
        schemaVersion: REPORT_SHARE_SCHEMA_VERSION,
        clientUploadId,
        shareToken,
        packet: {
          annotations: new Array(31).fill(null).map((_, index) => ({
            index,
            memo: 'too many',
            element: {},
          })),
        },
        report: null,
      }),
    ).toBe(false);
  });

  it('rejects weak upload ids and share tokens', () => {
    expect(
      validateCreateReportPayload({
        schemaVersion: REPORT_SHARE_SCHEMA_VERSION,
        clientUploadId: 'short',
        shareToken,
        packet: {
          annotations: [],
        },
        report: null,
      }),
    ).toBe(false);

    expect(
      validateCreateReportPayload({
        schemaVersion: REPORT_SHARE_SCHEMA_VERSION,
        clientUploadId,
        shareToken: 'short',
        packet: {
          annotations: [],
        },
        report: null,
      }),
    ).toBe(false);
  });

  it('rejects unsafe external URLs', () => {
    const unsafeProtocol = 'javascript';

    expect(safeHttpUrl('https://example.com/path')).toBe('https://example.com/path');
    expect(safeHttpUrl(`${unsafeProtocol}:alert(1)`)).toBeNull();
  });

  it('parses bearer tokens and compares fixed length strings', () => {
    expect(parseBearerToken('Bearer abc')).toBe('abc');
    expect(parseBearerToken('Basic abc')).toBeNull();
    expect(timingSafeEqual('abc', 'abc')).toBe(true);
    expect(timingSafeEqual('abc', 'abd')).toBe(false);
    expect(timingSafeEqual('abc', 'abcd')).toBe(false);
  });

  it('computes expiration windows', () => {
    const now = 1_000;
    const expiresAt = reportExpiresAt(now);

    expect(isReportExpired(expiresAt, now)).toBe(false);
    expect(isReportExpired(expiresAt, expiresAt)).toBe(true);
  });
});

describe('validateCreateReportPayload — depth/length guard regression', () => {
  const clientUploadId = 'B'.repeat(20);
  const shareToken = 'A'.repeat(40);

  function makeRealisticPacket() {
    const annotations = Array.from({ length: 30 }, (_, i) => ({
      index: i + 1,
      memo: `리뷰어 코멘트 번호 ${i + 1}: 이 요소의 스타일, 간격, 문구, 동작을 면밀히 검토하고 디자인 기준과 비교하여 개선 사항을 제안합니다. 충분히 긴 메모로 jiraMarkdown 길이를 늘립니다.`,
      element: {
        selector: `#element-${i}`,
        tag: 'div',
        text: `요소 텍스트 ${i}`,
        rect: { x: i * 10, y: i * 20, width: 100, height: 50 },
        attributes: { id: `el-${i}`, role: 'region' },
        domContext: {
          parent: {
            tag: 'section',
            selector: `#parent-${i}`,
            classNames: ['layout', 'container'],
            text: `부모 텍스트 ${i}`,
            attributes: { id: `parent-${i}`, role: 'main' },
          },
        },
      },
    }));

    return {
      capturedAt: new Date().toISOString(),
      memo: '30개 annotation이 있는 실제 캡처 패킷입니다.',
      page: { url: 'https://example.com/dashboard', title: '대시보드' },
      annotations,
    };
  }

  it('(regression) full QaReport with packet and 30 annotations passes validation', () => {
    const packet = makeRealisticPacket();
    const report = buildFallbackReport(packet);
    const payload = {
      schemaVersion: REPORT_SHARE_SCHEMA_VERSION,
      clientUploadId,
      shareToken,
      packet,
      report,
    };

    expect(validateCreateReportPayload(payload)).toBe(true);
    expect(report.jiraMarkdown.length).toBeGreaterThan(5_000);
    expect('packet' in report).toBe(true);
  });

  it('(guard) depth exceeding MAX_OBJECT_DEPTH is still rejected', () => {
    function deepNest(depth: number): unknown {
      if (depth === 0) return 'x';

      return { a: deepNest(depth - 1) };
    }

    const payload = {
      schemaVersion: REPORT_SHARE_SCHEMA_VERSION,
      clientUploadId,
      shareToken,
      packet: { annotations: [] },
      report: deepNest(MAX_OBJECT_DEPTH + 2),
    };

    expect(validateCreateReportPayload(payload)).toBe(false);
  });

  it('(guard) string exceeding MAX_STRING_LENGTH is still rejected', () => {
    const payload = {
      schemaVersion: REPORT_SHARE_SCHEMA_VERSION,
      clientUploadId,
      shareToken,
      packet: { annotations: [] },
      report: 'x'.repeat(MAX_STRING_LENGTH + 1),
    };

    expect(validateCreateReportPayload(payload)).toBe(false);
  });
});
