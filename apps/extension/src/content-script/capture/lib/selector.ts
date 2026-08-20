export const STABLE_DATA_ATTRIBUTES = ['data-testid', 'data-test', 'data-qa'] as const;

export function cssAttributeValue(value: string): string {
  return value.replace(/\\/g, '\\\\').replace(/"/g, '\\"');
}

export function attributeSelector(name: string, value: string): string {
  return `[${name}="${cssAttributeValue(value)}"]`;
}

export function attributeValue(element: Element, name: string): string | null {
  const value = element.getAttribute(name);

  return value && value.trim() ? value.trim() : null;
}

// 의도된 중복: @qa-assistant/shared/lib/css.ts 에도 동일 함수 존재.
// Task 6.4 dedup 보류 — shared/report subpath에 isGeneratedClassName 미노출(Phase1 선행 조건 미충족).
// Phase1에서 /report barrel 노출 후 dedup 가능.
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

export function stableSelectorFor(element: Element): string | null {
  const stableDataSelector = STABLE_DATA_ATTRIBUTES.map((name) => {
    const value = attributeValue(element, name);

    return value ? attributeSelector(name, value) : null;
  }).find((selector): selector is string => Boolean(selector));

  if (stableDataSelector) return stableDataSelector;

  if (element.id) return `#${CSS.escape(element.id)}`;

  const component = attributeValue(element, 'data-component');

  if (component) return attributeSelector('data-component', component);

  const role = attributeValue(element, 'role');
  const label = attributeValue(element, 'aria-label');

  if (role && label) {
    return `${attributeSelector('role', role)}${attributeSelector('aria-label', label)}`;
  }

  if (label) return attributeSelector('aria-label', label);

  return null;
}

export function structuralSelectorFor(element: Element): string {
  const parts: string[] = [];
  let current: Element | null = element;

  while (current && current.nodeType === Node.ELEMENT_NODE && parts.length < 5) {
    let part = current.tagName.toLowerCase();
    const className = Array.from(current.classList || [])
      .filter((name) => !/^\d/.test(name))
      .filter((name) => !isGeneratedClassName(name))
      .slice(0, 2)
      .map((name) => `.${CSS.escape(name)}`)
      .join('');
    part += className;

    const parent: Element | null = current.parentElement;

    if (parent) {
      const currentTag = current.tagName;
      const siblings = Array.from(parent.children).filter(
        (child): child is Element =>
          child instanceof Element && child.tagName === currentTag,
      );

      if (siblings.length > 1) {
        part += `:nth-of-type(${siblings.indexOf(current) + 1})`;
      }
    }

    parts.unshift(part);
    current = parent;
  }

  return parts.join(' > ');
}

export function selectorFor(element: Element): string {
  return stableSelectorFor(element) || structuralSelectorFor(element);
}
