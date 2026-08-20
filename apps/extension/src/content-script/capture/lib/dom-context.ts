import type { DomContextNode, DomContextSnapshot } from '@qa-assistant/shared/types';

import { SAFE_ATTRIBUTE_NAMES } from './constants';
import { attributeValue, stableSelectorFor } from './selector';

export function textSnippet(element: Element, max = 160): string {
  return (element.textContent || '').replace(/\s+/g, ' ').trim().slice(0, max);
}

export function attributeSnapshot(element: Element): Record<string, string | null> {
  return Object.fromEntries(
    SAFE_ATTRIBUTE_NAMES.map((name) => {
      if (name === 'id') return [name, element.id || null];

      return [name, attributeValue(element, name)];
    }).filter(([, value]) => value != null),
  );
}

export function classNamesFor(element: Element): string[] {
  return Array.from(element.classList || [])
    .map((name) => name.trim())
    .filter(Boolean)
    .slice(0, 80);
}

export function nthOfType(element: Element): number {
  const parent = element.parentElement;

  if (!parent) return 1;

  return (
    Array.from(parent.children)
      .filter((child) => child instanceof Element && child.tagName === element.tagName)
      .indexOf(element) + 1
  );
}

export function domContextNode(element: Element | null): DomContextNode | null {
  if (!element) return null;

  return {
    tag: element.tagName.toLowerCase(),
    selector: stableSelectorFor(element),
    classNames: classNamesFor(element),
    text: textSnippet(element, 120),
    attributes: attributeSnapshot(element),
  };
}

export function domContext(element: Element): DomContextSnapshot {
  const parent = element.parentElement;
  const siblings = parent ? Array.from(parent.children) : [];
  const childIndex = parent ? siblings.indexOf(element) + 1 : null;
  const previousSibling = element.previousElementSibling;
  const nextSibling = element.nextElementSibling;

  return {
    parent: domContextNode(parent),
    previousSibling: domContextNode(previousSibling),
    nextSibling: domContextNode(nextSibling),
    childIndex,
    nthOfType: nthOfType(element),
  };
}
