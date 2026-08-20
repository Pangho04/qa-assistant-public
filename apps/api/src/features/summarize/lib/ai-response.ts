export function aiResponsePayload(result: unknown): unknown {
  if (typeof result === 'string') return result;

  if (!result || typeof result !== 'object') return result;

  const body = result as {
    response?: unknown;
    result?: { response?: unknown };
    choices?: Array<{ message?: { content?: string } }>;
  };

  return (
    body?.response ||
    body?.result?.response ||
    body?.choices?.[0]?.message?.content ||
    result
  );
}

export function aiText(result: unknown): string {
  const payload = aiResponsePayload(result);

  if (typeof payload === 'string') return payload;

  if (payload && typeof payload === 'object') return JSON.stringify(payload);

  return '';
}
