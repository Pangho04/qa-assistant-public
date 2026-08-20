import type { ElementLocator } from '@qa-assistant/shared/types';

import {
  STABLE_DATA_ATTRIBUTES,
  attributeSelector,
  attributeValue,
  selectorFor,
  stableSelectorFor,
} from './selector';

import { textSnippet } from './dom-context';

export function elementLocators(element: Element): ElementLocator[] {
  const text = textSnippet(element, 120);
  const cssSelector = selectorFor(element);
  const component = attributeValue(element, 'data-component');
  const ariaLabel = attributeValue(element, 'aria-label');
  const role = attributeValue(element, 'role');
  const locators = [
    ...STABLE_DATA_ATTRIBUTES.map((name): ElementLocator | null => {
      const value = attributeValue(element, name);

      if (!value) return null;

      return {
        kind: 'testId',
        value,
        selector: attributeSelector(name, value),
        confidence: 'high',
      };
    }),
    element.id
      ? {
          kind: 'id',
          value: element.id,
          selector: `#${CSS.escape(element.id)}`,
          confidence: 'high',
        }
      : null,
    component
      ? {
          kind: 'component',
          value: component,
          selector: attributeSelector('data-component', component),
          confidence: 'medium',
        }
      : null,
    ariaLabel
      ? {
          kind: 'ariaLabel',
          value: ariaLabel,
          selector: attributeSelector('aria-label', ariaLabel),
          confidence: 'medium',
        }
      : null,
    role
      ? {
          kind: 'role',
          value: role,
          selector: attributeSelector('role', role),
          confidence: 'medium',
        }
      : null,
    text
      ? {
          kind: 'text',
          value: text,
          confidence: 'low',
        }
      : null,
    {
      kind: 'css',
      value: cssSelector,
      selector: cssSelector,
      confidence: stableSelectorFor(element) ? 'medium' : 'low',
    },
  ].filter((locator): locator is ElementLocator => Boolean(locator));
  const seen = new Set<string>();

  return locators.filter((locator) => {
    const key = `${locator.kind}:${locator.value}`;

    if (seen.has(key)) return false;

    seen.add(key);

    return true;
  });
}
