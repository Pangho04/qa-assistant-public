export function isGeneratedClassName(className: string): boolean {
  if (/__+[A-Za-z0-9_-]{4,}$/.test(className)) return true;

  if (/^sc-[A-Za-z0-9]+-\d+$/.test(className)) return true;

  if (/^css-[A-Za-z0-9_-]{4,}$/.test(className)) return true;

  if (
    /^[A-Za-z]{5,8}$/.test(className) &&
    /[a-z]/.test(className) &&
    /[A-Z]/.test(className)
  ) {
    return true;
  }

  return false;
}
