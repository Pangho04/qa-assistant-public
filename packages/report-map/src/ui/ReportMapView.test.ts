import { describe, expect, it } from 'vitest';
import type { QaCapturePacket } from '@qa-assistant/shared/types';

import {
  annotationsFromState,
  annotationsFromPacket,
  emptyStateTitle,
  markerStyle,
  pageLabel,
  resolveRenderState,
  resolveScreenshotState,
  selectorLabel,
  titleLabel,
  viewportSize,
} from '../report-map-view';

const packet: QaCapturePacket = {
  memo: '메인 배너 확인',
  page: {
    url: 'https://example.com/path',
    title: 'Toggle',
  },
  viewport: {
    width: 1000,
    height: 500,
  },
  annotations: [
    {
      index: 1,
      memo: '색상 조정',
      element: {
        selector: 'button.cta',
        tag: 'button',
        rect: {
          x: 100,
          y: 50,
          width: 200,
          height: 100,
        },
      },
    },
  ],
};

describe('report map model helpers', () => {
  it('builds labels from capture packet data', () => {
    const annotation = annotationsFromPacket(packet)[0];

    expect(selectorLabel(annotation)).toBe('button.cta');
    expect(pageLabel(undefined, packet)).toBe('example.com/path');
    expect(titleLabel(null, packet)).toBe('QA: 메인 배너 확인');
  });

  it('falls back to packet annotations when shared report has no packet', () => {
    const annotations = annotationsFromState(
      {
        source: 'fallback',
        title: 'QA report',
        summary: 'summary',
        suspectedCause: 'cause',
        implementationHints: [],
        acceptanceCriteria: [],
        jiraMarkdown: 'markdown',
      },
      packet,
    );

    expect(annotations).toEqual(packet.annotations);
  });

  it('treats loading and idle as a distinct loading state, never empty', () => {
    expect(resolveRenderState('loading', 0)).toBe('loading');
    expect(resolveRenderState('loading', 3)).toBe('loading');
    expect(resolveRenderState('idle', 0)).toBe('loading');
  });

  it('maps error-like statuses to the empty state regardless of count', () => {
    expect(resolveRenderState('empty', 0)).toBe('empty');
    expect(resolveRenderState('error', 5)).toBe('empty');
    expect(resolveRenderState('expired', 5)).toBe('empty');
    expect(resolveRenderState('unauthorized', 5)).toBe('empty');
  });

  it('renders content only when ready with annotations, empty when ready with none', () => {
    expect(resolveRenderState('ready', 2)).toBe('content');
    expect(resolveRenderState('ready', 0)).toBe('empty');
  });

  it('gives each empty status a distinct, non-loading title', () => {
    expect(emptyStateTitle('expired')).toBe('만료된 리포트입니다.');
    expect(emptyStateTitle('unauthorized')).toBe('공유 권한을 확인할 수 없습니다.');
    expect(emptyStateTitle('error')).toBe('리포트를 불러오지 못했습니다.');
    expect(emptyStateTitle('empty')).toBe('표시할 리포트가 없습니다.');
    expect(emptyStateTitle('ready')).toBe('표시할 리포트가 없습니다.');
  });

  it('shows loading while a screenshot is pending, not the absent message', () => {
    expect(resolveScreenshotState(null, true)).toBe('loading');
    expect(resolveScreenshotState(undefined, true)).toBe('loading');
  });

  it('prefers a present screenshot url over any loading flag', () => {
    expect(resolveScreenshotState('blob:abc', true)).toBe('ready');
    expect(resolveScreenshotState('blob:abc', false)).toBe('ready');
  });

  it('treats a missing url with no pending load as genuinely absent', () => {
    expect(resolveScreenshotState(null, false)).toBe('absent');
    expect(resolveScreenshotState(null, undefined)).toBe('absent');
  });

  it('converts element rects into marker percentages', () => {
    const annotation = annotationsFromPacket(packet)[0];

    expect(viewportSize(undefined, packet)).toEqual({ width: 1000, height: 500 });
    expect(markerStyle(annotation, { width: 1000, height: 500 })).toEqual({
      left: '10%',
      top: '10%',
      width: '20%',
      height: '20%',
    });
  });
});
