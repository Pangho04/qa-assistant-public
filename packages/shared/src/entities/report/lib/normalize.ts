import type {
  DomContextNode,
  DomContextSnapshot,
  ElementLocator,
  NormalizedQaAnnotation,
  NormalizedQaPacket,
  QaAnnotation,
  QaCapturePacket,
  QaElementSnapshot,
  QaProjectContext,
  QaSeverity,
  ReactFiberHint,
  StyleSnapshot,
} from '../../../types';

import { isGeneratedClassName } from '../../../shared/lib/css';
import { clip } from '../../../shared/lib/sanitize';
import { redactPii } from '../../../shared/lib/redact';

const STYLE_ALLOWLIST = new Set([
  'display',
  'position',
  'width',
  'height',
  'marginTop',
  'marginRight',
  'marginBottom',
  'marginLeft',
  'paddingTop',
  'paddingRight',
  'paddingBottom',
  'paddingLeft',
  'fontSize',
  'fontWeight',
  'lineHeight',
  'color',
  'backgroundColor',
  'border',
  'borderRadius',
  'gap',
  'alignItems',
  'justifyContent',
  'flexDirection',
  'transform',
  'zIndex',
]);

const ATTRIBUTE_ALLOWLIST: ReadonlySet<string> = new Set([
  'id',
  'class',
  'role',
  'aria-label',
  'aria-labelledby',
  'aria-describedby',
  'data-testid',
  'data-test',
  'data-qa',
  'data-component',
  'name',
  'type',
  'href',
  'title',
  'alt',
  'placeholder',
]);

function textOr(value: unknown, fallback: string, max: number): string {
  const clipped = clip(value, max);

  return typeof clipped === 'string' && clipped ? clipped : fallback;
}

function filteredStyle(style: StyleSnapshot = {}): StyleSnapshot {
  return Object.fromEntries(
    Object.entries(style)
      .filter(([key]) => STYLE_ALLOWLIST.has(key))
      .map(([key, value]) => [key, clip(value, 120)]),
  );
}

function filteredAttributes(
  attributes: Record<string, string | null | undefined> = {},
): Record<string, string | null | undefined> {
  return Object.fromEntries(
    Object.entries(attributes)
      .filter(([key]) => ATTRIBUTE_ALLOWLIST.has(key))
      .map(([key, value]) => [key, redactPii(clip(value, 200))])
      .filter(([, value]) => value != null),
  );
}

function filteredClassNames(classNames: string[] = []): string[] {
  return classNames
    .map((className) => textOr(className, '', 180))
    .filter((className) => !isGeneratedClassName(className))
    .filter(Boolean)
    .slice(0, 80);
}

function filteredLocators(locators: ElementLocator[] = []): ElementLocator[] {
  return locators
    .filter((locator) => locator.kind !== 'css' && locator.kind !== 'text')
    .map((locator) => ({
      kind: locator.kind,
      value: textOr(locator.value, '', 240),
      selector: clip(locator.selector, 300),
      confidence: locator.confidence,
    }))
    .filter((locator) => locator.value)
    .slice(0, 8);
}

function filteredDomContextNode(node?: DomContextNode | null): DomContextNode | null {
  if (!node) return null;

  return {
    tag: clip(node.tag, 60),
    selector: clip(node.selector, 300),
    classNames: filteredClassNames(node.classNames),
    text: redactPii(clip(node.text, 180)),
    attributes: filteredAttributes(node.attributes),
  };
}

function filteredDomContext(context: DomContextSnapshot = {}): DomContextSnapshot {
  return {
    parent: filteredDomContextNode(context.parent),
    previousSibling: filteredDomContextNode(context.previousSibling),
    nextSibling: filteredDomContextNode(context.nextSibling),
    childIndex: typeof context.childIndex === 'number' ? context.childIndex : null,
    nthOfType: typeof context.nthOfType === 'number' ? context.nthOfType : null,
  };
}

function filteredReactFiber(hint?: ReactFiberHint | null): ReactFiberHint | null {
  if (!hint) return null;

  return {
    nearestComponent: clip(hint.nearestComponent, 120),
    ownerComponent: clip(hint.ownerComponent, 120),
    componentStack: Array.isArray(hint.componentStack)
      ? hint.componentStack
          .map((item) => textOr(item, '', 120))
          .filter(Boolean)
          .slice(0, 8)
      : [],
    key: clip(hint.key, 120),
    source: hint.source
      ? {
          fileName: clip(hint.source.fileName, 300),
          lineNumber:
            typeof hint.source.lineNumber === 'number' ? hint.source.lineNumber : null,
          columnNumber:
            typeof hint.source.columnNumber === 'number'
              ? hint.source.columnNumber
              : null,
        }
      : null,
    props: Object.fromEntries(
      Object.entries(hint.props || {})
        .map(([key, value]) => [
          key,
          typeof value === 'string' ? redactPii(textOr(value, '', 200)) : value,
        ])
        .slice(0, 12),
    ),
  };
}

function filteredProjectMeta(
  meta: Record<string, string | null | undefined> = {},
): Record<string, string | null | undefined> {
  return Object.fromEntries(
    Object.entries(meta)
      .map(([key, value]) => [key, clip(value, 300)])
      .filter(([, value]) => value != null),
  );
}

function normalizeProjectContext(context: QaProjectContext = {}): QaProjectContext {
  return {
    projectName: clip(context.projectName, 120),
    repository: clip(context.repository, 160),
    repositoryUrl: clip(context.repositoryUrl, 500),
    environment: context.environment || 'unknown',
    source: context.source || 'unknown',
    matchedUrl: clip(context.matchedUrl, 500),
    urlPattern: clip(context.urlPattern, 500),
    commit: clip(context.commit, 120),
    branch: clip(context.branch, 120),
    meta: filteredProjectMeta(context.meta),
  };
}

function normalizeElement(
  element: QaElementSnapshot = {},
): NormalizedQaAnnotation['element'] {
  return {
    selector: textOr(element.selector, '', 500),
    locators: filteredLocators(element.locators),
    classNames: filteredClassNames(element.classNames),
    tag: textOr(element.tag, '', 60),
    text: redactPii(textOr(element.text, '', 300)) as string,
    rect: element.rect || {},
    attributes: filteredAttributes(element.attributes),
    domContext: filteredDomContext(element.domContext),
    componentHint: element.componentHint || null,
    reactFiber: filteredReactFiber(element.reactFiber),
    style: filteredStyle(element.style),
  };
}

const SEVERITY_VALUES: ReadonlySet<string> = new Set([
  'blocker',
  'major',
  'minor',
  'trivial',
]);

function normalizeSeverity(value: unknown): QaSeverity | null {
  return typeof value === 'string' && SEVERITY_VALUES.has(value)
    ? (value as QaSeverity)
    : null;
}

function normalizeAnnotations(packet: QaCapturePacket): NormalizedQaAnnotation[] {
  let sourceAnnotations: QaAnnotation[] = [];

  if (packet.annotations && packet.annotations.length > 0) {
    sourceAnnotations = packet.annotations;
  } else if (packet.element) {
    sourceAnnotations = [{ index: 1, memo: packet.memo || '', element: packet.element }];
  }

  return sourceAnnotations.map((annotation: QaAnnotation, position) => ({
    index: position + 1,
    memo: redactPii(textOr(annotation.memo, '', 1000)) as string,
    severity: normalizeSeverity(annotation.severity),
    expectedResult: redactPii(textOr(annotation.expectedResult, '', 600)) as string,
    actualResult: redactPii(textOr(annotation.actualResult, '', 600)) as string,
    element: normalizeElement(annotation.element),
  }));
}

export function normalizePacket(packet: QaCapturePacket = {}): NormalizedQaPacket {
  const annotations = normalizeAnnotations(packet);
  const firstElement = annotations[0]?.element || normalizeElement(packet.element);

  return {
    capturedAt: clip(packet.capturedAt, 80),
    memo: redactPii(textOr(packet.memo, '', 1200)) as string,
    page: {
      url: textOr(packet.page?.url, '', 500),
      title: textOr(packet.page?.title, '', 200),
    },
    projectContext: normalizeProjectContext(packet.projectContext),
    viewport: packet.viewport || {},
    element: firstElement,
    annotations,
  };
}
