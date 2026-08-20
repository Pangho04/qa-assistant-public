import type { ReactFiberHint, UnknownRecord } from '@qa-assistant/shared/types';

import { SAFE_REACT_PROP_NAMES } from './constants';

type ReactFiberSource = {
  fileName?: unknown;
  lineNumber?: unknown;
  columnNumber?: unknown;
};

type ReactFiberNode = {
  key?: string | null;
  type?: unknown;
  elementType?: unknown;
  return?: ReactFiberNode | null;
  memoizedProps?: UnknownRecord | null;
  pendingProps?: UnknownRecord | null;
  _debugOwner?: ReactFiberNode | null;
  _debugSource?: ReactFiberSource | null;
};

function reactInternalValue(
  element: Element,
  keyPrefix: '__reactFiber$' | '__reactProps$',
): unknown {
  const record = element as unknown as Record<string, unknown>;
  const key = Object.keys(record).find((item) => item.startsWith(keyPrefix));

  return key ? record[key] : null;
}

function functionDisplayName(value: unknown): string | null {
  const record = value as unknown as UnknownRecord;
  const displayName = record.displayName || record.name;

  return typeof displayName === 'string' && displayName ? displayName : null;
}

function componentNameFromType(type: unknown, depth = 0): string | null {
  if (!type || depth > 3) return null;

  if (typeof type === 'function') {
    return functionDisplayName(type);
  }

  if (typeof type === 'string') return null;

  if (typeof type !== 'object') return null;

  const record = type as UnknownRecord;
  const displayName = record.displayName || record.name;

  if (typeof displayName === 'string' && displayName) return displayName;

  const { render } = record;

  if (typeof render === 'function') {
    return functionDisplayName(render);
  }

  return componentNameFromType(record.type, depth + 1);
}

function componentNameFromFiber(fiber: ReactFiberNode | null): string | null {
  if (!fiber) return null;

  return componentNameFromType(fiber.type) || componentNameFromType(fiber.elementType);
}

function safeReactProps(props: unknown): ReactFiberHint['props'] {
  if (!props || typeof props !== 'object') return {};

  return Object.fromEntries(
    Object.entries(props as UnknownRecord)
      .filter(([key, value]) => {
        const isSafeName = SAFE_REACT_PROP_NAMES.has(key) || key.startsWith('data-');
        const isSafeValue =
          value == null ||
          typeof value === 'string' ||
          typeof value === 'number' ||
          typeof value === 'boolean';

        return isSafeName && isSafeValue;
      })
      .slice(0, 12)
      .map(([key, value]): [string, string | number | boolean | null] => [
        key,
        value == null ? null : (value as string | number | boolean),
      ]),
  );
}

export function reactFiberHint(element: Element): ReactFiberHint | null {
  const fiber = reactInternalValue(element, '__reactFiber$') as ReactFiberNode | null;

  if (!fiber) return null;

  const props = reactInternalValue(element, '__reactProps$') || fiber.memoizedProps;
  const componentStack: string[] = [];
  let current: ReactFiberNode | null = fiber;
  let source: ReactFiberHint['source'] = null;

  while (current && componentStack.length < 8) {
    const componentName = componentNameFromFiber(current);

    if (componentName && !componentStack.includes(componentName)) {
      componentStack.push(componentName);
    }

    const debugSource = current._debugSource;

    if (!source && debugSource) {
      source = {
        fileName: typeof debugSource.fileName === 'string' ? debugSource.fileName : null,
        lineNumber:
          typeof debugSource.lineNumber === 'number' ? debugSource.lineNumber : null,
        columnNumber:
          typeof debugSource.columnNumber === 'number' ? debugSource.columnNumber : null,
      };
    }

    current = current.return || null;
  }

  return {
    nearestComponent: componentStack[0] || null,
    ownerComponent: componentNameFromFiber(fiber._debugOwner || null),
    componentStack,
    key: fiber.key || null,
    source,
    props: safeReactProps(props),
  };
}
