export function clip(value: unknown, max = 500): string | null | undefined {
  if (value == null) return value;

  const text = String(value);

  if (text.length <= max) return text;

  if (max <= 0) return '';

  if (max <= 3) return text.slice(0, max);

  return `${text.slice(0, max - 3)}...`;
}

export function sanitizeMarkdownText(value: string): string {
  return value
    .replace(/`/g, 'ˋ')
    .replace(/^(\s*)([#>]+)/gm, '$1\\$2')
    .replace(/javascript:/gi, 'javascript_')
    .replace(/data:/gi, 'data_');
}

export function markdownJson(value: unknown): string {
  const body = JSON.stringify(value, null, 2).replace(/`/g, 'ˋ');

  return ['```json', body, '```'].join('\n');
}
