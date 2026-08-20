import type { ComponentHint, StyleSnapshot } from '@qa-assistant/shared/types';

import { STYLE_KEYS } from './constants';

export function styleSubset(element: Element): StyleSnapshot {
  const computed = window.getComputedStyle(element) as unknown as Record<string, string>;

  return Object.fromEntries(STYLE_KEYS.map((key) => [key, computed[key] || '']));
}

export function componentHint(element: Element): ComponentHint | null {
  const candidate = element.closest(
    '[data-component], [data-testid], [aria-label], [role]',
  );

  if (!candidate) return null;

  return {
    tag: candidate.tagName.toLowerCase(),
    component: candidate.getAttribute('data-component'),
    testId: candidate.getAttribute('data-testid'),
    ariaLabel: candidate.getAttribute('aria-label'),
    role: candidate.getAttribute('role'),
  };
}
