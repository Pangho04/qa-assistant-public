import type {
  NormalizedQaAnnotation,
  QaAnnotation,
  QaCapturePacket,
  ShareableQaReport,
} from '@qa-assistant/shared/types';

import type { DisplayAnnotation } from '../model/types';

function isQaReport(
  report: ShareableQaReport | string | null | undefined,
): report is ShareableQaReport {
  return Boolean(report && typeof report !== 'string' && 'jiraMarkdown' in report);
}

export function annotationsFromPacket(packet?: QaCapturePacket): QaAnnotation[] {
  if (packet?.annotations?.length) return packet.annotations;

  if (packet?.element) {
    return [
      {
        index: 1,
        memo: packet.memo || '',
        element: packet.element,
      },
    ];
  }

  return [];
}

export function annotationsFromState(
  report: ShareableQaReport | string | null | undefined,
  packet?: QaCapturePacket,
): DisplayAnnotation[] {
  if (isQaReport(report) && report.packet?.annotations.length) {
    return report.packet.annotations;
  }

  return annotationsFromPacket(packet);
}

export type { DisplayAnnotation, NormalizedQaAnnotation, QaAnnotation };
