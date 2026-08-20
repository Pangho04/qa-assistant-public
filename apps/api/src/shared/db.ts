export function changedRows(result: D1Result<unknown>): number {
  const changes = result.meta?.changes;

  return typeof changes === 'number' ? changes : 0;
}

export function isUniqueError(error: unknown): boolean {
  return error instanceof Error && /unique|constraint/i.test(error.message);
}
