import type { QaElementSnapshot } from '@qa-assistant/shared/types';

import { attributeSnapshot, classNamesFor, domContext, textSnippet } from './dom-context';
import { reactFiberHint } from './react-fiber';
import { elementLocators } from './locators';
import { componentHint, styleSubset } from './style';
import { selectorFor } from './selector';

export function captureElement(element: Element): QaElementSnapshot {
  const rect = element.getBoundingClientRect();

  return {
    selector: selectorFor(element),
    locators: elementLocators(element),
    classNames: classNamesFor(element),
    tag: element.tagName.toLowerCase(),
    text: textSnippet(element, 300),
    rect: {
      x: Math.round(rect.x),
      y: Math.round(rect.y),
      width: Math.round(rect.width),
      height: Math.round(rect.height),
    },
    attributes: attributeSnapshot(element),
    domContext: domContext(element),
    componentHint: componentHint(element),
    reactFiber: reactFiberHint(element),
    style: styleSubset(element),
  };
}
