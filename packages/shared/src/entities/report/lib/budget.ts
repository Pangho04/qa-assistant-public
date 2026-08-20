import type { NormalizedQaPacket } from '../../../types';

export const AI_TITLE_MAX_LENGTH = 90;
export const AI_SUMMARY_MAX_LENGTH = 360;
export const AI_SUSPECTED_CAUSE_MAX_LENGTH = 240;
export const AI_HINT_MAX_LENGTH = 180;
export const AI_ACCEPTANCE_MAX_LENGTH = 140;
const AI_OUTPUT_BASE_LENGTH = 700;
const AI_OUTPUT_PER_ANNOTATION_LENGTH = 220;
const AI_OUTPUT_MAX_LENGTH = 3200;

export type AiLengthBudget = {
  acceptanceMaxLength: number;
  hintMaxLength: number;
  outputMaxLength: number;
  summaryMaxLength: number;
  suspectedCauseMaxLength: number;
  titleMaxLength: number;
};

export function annotationCount(packet: NormalizedQaPacket): number {
  return Math.max(packet.annotations.length || (packet.element.selector ? 1 : 0), 1);
}

export function aiOutputMaxLengthForCount(count: number): number {
  return Math.min(
    AI_OUTPUT_MAX_LENGTH,
    AI_OUTPUT_BASE_LENGTH + Math.max(count, 1) * AI_OUTPUT_PER_ANNOTATION_LENGTH,
  );
}

export function aiOutputMaxLength(packet: NormalizedQaPacket): number {
  return aiOutputMaxLengthForCount(annotationCount(packet));
}

export function aiLengthBudget(packet: NormalizedQaPacket): AiLengthBudget {
  const count = annotationCount(packet);
  const outputMaxLength = aiOutputMaxLength(packet);
  const titleMaxLength = Math.min(
    AI_TITLE_MAX_LENGTH,
    Math.max(40, Math.floor(outputMaxLength * 0.09)),
  );
  const summaryMaxLength = Math.min(
    AI_SUMMARY_MAX_LENGTH,
    Math.max(120, Math.floor(outputMaxLength * 0.24)),
  );
  const suspectedCauseMaxLength = Math.min(
    AI_SUSPECTED_CAUSE_MAX_LENGTH,
    Math.max(100, Math.floor(outputMaxLength * 0.17)),
  );
  const remainingLength = Math.max(
    outputMaxLength - titleMaxLength - summaryMaxLength - suspectedCauseMaxLength,
    count * 2,
  );
  const hintMaxLength = Math.min(
    AI_HINT_MAX_LENGTH,
    Math.max(30, Math.floor((remainingLength * 0.58) / count)),
  );
  const acceptanceMaxLength = Math.min(
    AI_ACCEPTANCE_MAX_LENGTH,
    Math.max(30, Math.floor((remainingLength * 0.42) / count)),
  );

  return {
    acceptanceMaxLength,
    hintMaxLength,
    outputMaxLength,
    summaryMaxLength,
    suspectedCauseMaxLength,
    titleMaxLength,
  };
}
