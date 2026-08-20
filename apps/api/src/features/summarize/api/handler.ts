import type { QaCapturePacket, QaReport } from '@qa-assistant/shared/types';

import { aiOutputMaxLengthForCount } from '@qa-assistant/shared/report';

import {
  buildAiResponseFormat,
  buildFallbackReport,
  buildPromptMessages,
  parseAiReport,
} from '../../../report';
import type { Env } from '../../../shared/env';
import { errorJson, json } from '../../../shared/http/responses';
import { authenticateInstall } from '../../register-install';
import { DEFAULT_AI_MODEL } from '../config/model';
import { aiResponsePayload, aiText } from '../lib/ai-response';

export function aiOutputMaxLength(annotationCount: number): number {
  return aiOutputMaxLengthForCount(annotationCount);
}

export function aiMaxTokens(outputMaxLength: number): number {
  return Math.min(2048, Math.max(700, Math.ceil(outputMaxLength * 1.2)));
}

export async function runAi(packet: QaCapturePacket, env: Env): Promise<QaReport> {
  const model = env.MODEL_NAME || DEFAULT_AI_MODEL;
  const annotationCount = Math.max(
    packet.annotations?.length || (packet.element ? 1 : 0),
    1,
  );
  const outputMaxLength = aiOutputMaxLength(annotationCount);
  const maxTokens = aiMaxTokens(outputMaxLength);

  // eslint-disable-next-line no-console
  console.log('[qa-assistant] summarize ai start', {
    annotationCount,
    hasAiBinding: Boolean(env.AI),
    maxTokens,
    model,
    outputMaxLength,
    responseFormat: 'json_schema',
  });

  if (!env.AI) {
    // eslint-disable-next-line no-console
    console.warn('[qa-assistant] summarize fallback: missing AI binding');

    return buildFallbackReport(packet);
  }

  const messages = buildPromptMessages(packet);
  const responseFormat = buildAiResponseFormat(packet);
  let result: unknown;

  try {
    result = await env.AI.run(model, {
      messages,
      max_tokens: maxTokens,
      response_format: responseFormat,
      temperature: 0.2,
    });
  } catch (error) {
    // eslint-disable-next-line no-console
    console.warn('[qa-assistant] summarize fallback: workers ai run failed', {
      message: error instanceof Error ? error.message : String(error),
      name: error instanceof Error ? error.name : typeof error,
    });

    return buildFallbackReport(packet);
  }

  const payload = aiResponsePayload(result);
  const text = aiText(result);
  const trimmed = text.trim();
  const report = parseAiReport(payload || text, packet);

  // eslint-disable-next-line no-console
  console.log('[qa-assistant] workers ai response', {
    reportSource: report.source,
    resultType: typeof result,
    startsWithFence: trimmed.startsWith('```'),
    startsWithJson: trimmed.startsWith('{'),
    textLength: text.length,
    usage: (result as { usage?: unknown }).usage ?? null,
    promptChars: messages.reduce((sum, m) => sum + m.content.length, 0),
  });

  if (report.source === 'fallback') {
    // eslint-disable-next-line no-console
    console.warn('[qa-assistant] summarize fallback: ai response parse failed', {
      startsWithFence: trimmed.startsWith('```'),
      startsWithJson: trimmed.startsWith('{'),
      textLength: text.length,
    });
  }

  return report;
}

export async function handleSummarize(
  request: Request,
  env: Env,
  headers: Record<string, string>,
): Promise<Response> {
  if (request.method !== 'POST') {
    return json({ error: '허용되지 않은 메서드입니다.' }, 405, headers);
  }

  const auth = await authenticateInstall(request, env);

  if (!auth.ok) {
    return errorJson(
      auth.error || 'unauthorized',
      auth.responseCode,
      headers,
      auth.message || 'AI draft requires a registered install.',
    );
  }

  let body: { packet?: QaCapturePacket };

  try {
    body = (await request.json()) as { packet?: QaCapturePacket };
  } catch {
    return json({ error: 'JSON 형식이 올바르지 않습니다.' }, 400, headers);
  }

  const packet = body?.packet;

  if (!packet || typeof packet !== 'object') {
    return json({ error: 'packet이 없습니다.' }, 400, headers);
  }

  try {
    const report = await runAi(packet, env);

    return json({ report }, 200, headers);
  } catch (error) {
    const report = buildFallbackReport(packet);

    return json(
      {
        report,
        warning: error instanceof Error ? error.message : 'AI 호출이 실패했습니다.',
      },
      200,
      headers,
    );
  }
}
