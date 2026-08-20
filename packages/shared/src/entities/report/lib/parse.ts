import type { QaCapturePacket, QaReport } from '../../../types';

import { normalizePacket } from './normalize';
import { aiLengthBudget, annotationCount } from './budget';
import { buildFallbackReport } from './fallback';
import { buildMarkdownReport } from './markdown';
import type { MarkdownReportInput } from './markdown';
import { clip } from '../../../shared/lib/sanitize';

const HINT_INDEX_PREFIX = /^\s*\[#(\d+)\]\s*/;

type Tracked<T> = { value: T; usedFallback: boolean };

function trackedTextOr(value: unknown, fallback: string, max: number): Tracked<string> {
  const clipped = clip(value, max);
  const isAi = typeof clipped === 'string' && clipped.length > 0;

  return { value: isAi ? clipped : fallback, usedFallback: !isAi };
}

function trackedHintsByIndex(
  value: unknown,
  fallback: string[],
  itemMaxLength: number,
  expectedLength: number,
): Tracked<string[]> {
  const keyed = new Map<number, string>();
  const positionalQueue: string[] = [];

  if (Array.isArray(value)) {
    value.forEach((item: unknown) => {
      if (typeof item !== 'string') return;

      const match = item.match(HINT_INDEX_PREFIX);

      if (match) {
        const n = Number(match[1]);
        const stripped = clip(item.replace(HINT_INDEX_PREFIX, ''), itemMaxLength);

        if (
          Number.isInteger(n) &&
          n >= 1 &&
          n <= expectedLength &&
          typeof stripped === 'string' &&
          stripped.length > 0 &&
          !keyed.has(n)
        ) {
          keyed.set(n, stripped);
        }

        // 접두가 있었으면(유효·무효·중복·빈본문·범위밖 무관) 원문을 positionalQueue로
        // 넣지 않는다 — 접두 포함 원문이 다른 슬롯을 오염시키는 것 방지.
        // 무효 접두 항목은 그냥 버려지고 해당 슬롯은 뒤에서 fallback.
        return;
      }

      const clipped = clip(item, itemMaxLength);

      if (typeof clipped === 'string' && clipped.length > 0) {
        positionalQueue.push(clipped);
      }
    });
  }

  let usedFallback = false;
  const result: string[] = [];

  Array.from({ length: expectedLength }).forEach((_, i) => {
    const keyedHint = keyed.get(i + 1);

    if (typeof keyedHint === 'string') {
      result.push(keyedHint);
    } else if (positionalQueue.length > 0) {
      result.push(positionalQueue.shift() as string);
    } else {
      result.push(fallback[i] ?? fallback[fallback.length - 1] ?? '');
      usedFallback = true;
    }
  });

  return { value: result, usedFallback };
}

function trackedList(
  value: unknown,
  fallback: string[],
  itemMaxLength: number,
  fixedLength: number | null,
): Tracked<string[]> {
  const validItems = Array.isArray(value)
    ? value
        .filter((item): item is string => typeof item === 'string')
        .map((item) => clip(item, itemMaxLength))
        .filter((item): item is string => typeof item === 'string' && item.length > 0)
    : [];

  if (fixedLength !== null) {
    const paddedFallback = fallback.slice(0, fixedLength);
    const merged = [
      ...validItems.slice(0, fixedLength),
      ...paddedFallback.slice(validItems.length),
    ].slice(0, fixedLength);
    const usedFallback = validItems.length < fixedLength;

    return { value: merged, usedFallback };
  }

  const AC_MAX = 12;

  if (validItems.length > 0) {
    return { value: validItems.slice(0, AC_MAX), usedFallback: false };
  }

  return { value: fallback, usedFallback: true };
}

export function extractJsonObjectCandidates(text: string): string[] {
  const trimmed = text.trim();

  if (!trimmed) return [];

  const withoutFence = trimmed.startsWith('```')
    ? trimmed
        .replace(/^```(?:json)?/i, '')
        .replace(/```$/i, '')
        .trim()
    : trimmed;
  const candidates: string[] = [];

  for (let start = 0; start < withoutFence.length; start += 1) {
    if (withoutFence[start] === '{') {
      let depth = 0;
      let escaped = false;
      let inString = false;

      for (let index = start; index < withoutFence.length; index += 1) {
        const char = withoutFence[index];

        if (inString && escaped) {
          escaped = false;
        } else if (inString && char === '\\') {
          escaped = true;
        } else if (inString && char === '"') {
          inString = false;
        } else if (!inString && char === '"') {
          inString = true;
        } else if (!inString && char === '{') {
          depth += 1;
        } else if (!inString && char === '}') {
          depth -= 1;

          if (depth === 0) {
            candidates.push(withoutFence.slice(start, index + 1));

            break;
          }
        }
      }
    }
  }

  return candidates;
}

export function isNonEmptyStringArray(value: unknown): boolean {
  return (
    Array.isArray(value) &&
    value.length > 0 &&
    value.every((item) => typeof item === 'string' && item.trim().length > 0)
  );
}

export function isRecord(value: unknown): value is Record<string, unknown> {
  return Boolean(value) && typeof value === 'object' && !Array.isArray(value);
}

function firstChoiceMessageContent(value: Record<string, unknown>): unknown {
  if (!Array.isArray(value.choices)) return null;

  const firstChoice = value.choices[0];

  if (!isRecord(firstChoice) || !isRecord(firstChoice.message)) return null;

  return firstChoice.message.content;
}

function isAiReportPayload(value: Record<string, unknown>): boolean {
  return (
    typeof value.title === 'string' &&
    value.title.trim().length > 0 &&
    typeof value.summary === 'string' &&
    value.summary.trim().length > 0 &&
    isNonEmptyStringArray(value.implementationHints) &&
    Array.isArray(value.acceptanceCriteria)
  );
}

export function findAiReportPayload(value: unknown): Record<string, unknown> | null {
  if (isRecord(value)) {
    if (isAiReportPayload(value)) return value;

    const nestedValues = [
      value.response,
      isRecord(value.result) ? value.result.response : null,
      firstChoiceMessageContent(value),
    ];
    let nestedReport: Record<string, unknown> | null = null;

    nestedValues.some((nestedValue) => {
      nestedReport = findAiReportPayload(nestedValue);

      return Boolean(nestedReport);
    });

    if (nestedReport) return nestedReport;
  }

  if (typeof value === 'string') {
    let parsedReport: Record<string, unknown> | null = null;

    extractJsonObjectCandidates(value).some((jsonText) => {
      try {
        const parsed = JSON.parse(jsonText) as unknown;
        parsedReport = findAiReportPayload(parsed);

        return Boolean(parsedReport);
      } catch {
        return false;
      }
    });

    if (parsedReport) return parsedReport;
  }

  return null;
}

export function parseAiReport(text: unknown, packet: QaCapturePacket): QaReport {
  const fallback = buildFallbackReport(packet);
  const normalized = normalizePacket(packet);
  const expectedLength = annotationCount(normalized);
  const budget = aiLengthBudget(normalized);

  if (!text) return fallback;

  const parsed = findAiReportPayload(text);

  if (!parsed) return fallback;

  const trackedTitle = trackedTextOr(parsed.title, fallback.title, budget.titleMaxLength);
  const trackedSummary = trackedTextOr(
    parsed.summary,
    fallback.summary,
    budget.summaryMaxLength,
  );
  const trackedCause = trackedTextOr(
    parsed.suspectedCause,
    fallback.suspectedCause,
    budget.suspectedCauseMaxLength,
  );
  const trackedHints = trackedHintsByIndex(
    parsed.implementationHints,
    fallback.implementationHints,
    budget.hintMaxLength,
    expectedLength,
  );
  const trackedAc = trackedList(
    parsed.acceptanceCriteria,
    fallback.acceptanceCriteria,
    budget.acceptanceMaxLength,
    null,
  );

  const usedFallback =
    trackedTitle.usedFallback ||
    trackedSummary.usedFallback ||
    trackedCause.usedFallback ||
    trackedHints.usedFallback ||
    trackedAc.usedFallback;

  const report: MarkdownReportInput = {
    source: usedFallback ? 'mixed' : 'ai',
    title: trackedTitle.value,
    summary: trackedSummary.value,
    suspectedCause: trackedCause.value,
    implementationHints: trackedHints.value,
    acceptanceCriteria: trackedAc.value,
  };

  return {
    ...report,
    jiraMarkdown: buildMarkdownReport(report, normalized),
    packet: normalized,
  };
}
