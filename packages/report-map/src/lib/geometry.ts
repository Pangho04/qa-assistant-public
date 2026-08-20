import type { CSSProperties } from 'react';
import type { NormalizedQaPacket, QaCapturePacket } from '@qa-assistant/shared/types';

import type { DisplayAnnotation } from '../model/types';

function numberFromRecord(
  record: Record<string, unknown> | undefined,
  key: string,
): number {
  const value = record?.[key];
  const numberValue = typeof value === 'number' ? value : Number(value);

  return Number.isFinite(numberValue) && numberValue > 0 ? numberValue : 0;
}

export function viewportSize(
  packet?: NormalizedQaPacket,
  rawPacket?: QaCapturePacket,
): { width: number; height: number } {
  const width =
    numberFromRecord(packet?.viewport, 'width') ||
    numberFromRecord(rawPacket?.viewport, 'width') ||
    1440;
  const height =
    numberFromRecord(packet?.viewport, 'height') ||
    numberFromRecord(rawPacket?.viewport, 'height') ||
    900;

  return { width, height };
}

function clampPercent(value: number): number {
  if (!Number.isFinite(value)) return 0;
  if (value < 0) return 0;
  if (value > 100) return 100;

  return value;
}

export function markerStyle(
  annotation: DisplayAnnotation,
  viewport: { width: number; height: number },
): CSSProperties {
  const rect = annotation.element.rect || {};
  const left = clampPercent(((rect.x || 0) / viewport.width) * 100);
  const top = clampPercent(((rect.y || 0) / viewport.height) * 100);
  const width = clampPercent(((rect.width || 0) / viewport.width) * 100);
  const height = clampPercent(((rect.height || 0) / viewport.height) * 100);

  return {
    left: `${left}%`,
    top: `${top}%`,
    width: `${Math.max(width, 1.8)}%`,
    height: `${Math.max(height, 1.8)}%`,
  };
}

export function selectorLabel(annotation: DisplayAnnotation): string {
  const locator = annotation.element.locators?.[0];

  if (locator) return `[${locator.kind}="${locator.value}"]`;

  return (
    annotation.element.selector ||
    annotation.element.reactFiber?.nearestComponent ||
    annotation.element.componentHint?.component ||
    annotation.element.tag ||
    '알 수 없는 요소'
  );
}
