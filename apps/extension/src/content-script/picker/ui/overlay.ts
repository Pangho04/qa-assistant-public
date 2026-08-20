import type { QaAnnotation } from '@qa-assistant/shared/types';

const OVERLAY_ATTR = 'data-qa-assistant-overlay';

export function markOverlay<T extends HTMLElement>(element: T): T {
  element.setAttribute(OVERLAY_ATTR, 'true');

  return element;
}

export function isOverlayTarget(target: EventTarget | null): boolean {
  return target instanceof Element && Boolean(target.closest(`[${OVERLAY_ATTR}]`));
}

export function ensureHoverBox(hoverBox: HTMLDivElement | null): HTMLDivElement {
  if (hoverBox) return hoverBox;

  const box = markOverlay(document.createElement('div'));
  box.style.cssText = [
    'position: fixed',
    'pointer-events: none',
    'z-index: 2147483645',
    'border: 2px solid #00d084',
    'background: rgba(0, 208, 132, 0.08)',
    'box-shadow: 0 0 0 99999px rgba(15, 23, 42, 0.14)',
    'display: none',
  ].join(';');
  document.documentElement.appendChild(box);

  return box;
}

export function ensureAnnotationLayer(
  annotationLayer: HTMLDivElement | null,
): HTMLDivElement {
  if (annotationLayer) return annotationLayer;

  const layer = markOverlay(document.createElement('div'));
  layer.style.cssText = [
    'position: fixed',
    'inset: 0',
    'pointer-events: none',
    'z-index: 2147483646',
  ].join(';');
  document.documentElement.appendChild(layer);

  return layer;
}

export function button(
  label: string,
  variant: 'primary' | 'ghost' = 'ghost',
): HTMLButtonElement {
  const element = markOverlay(document.createElement('button'));
  const palette =
    variant === 'primary'
      ? {
          base: '#2f8cff',
          hover: '#5aa5ff',
          active: '#1d6fd8',
          color: '#fff',
        }
      : {
          base: '#20242b',
          hover: '#303743',
          active: '#141821',
          color: '#d6d9df',
        };

  element.type = 'button';
  element.textContent = label;
  element.style.cssText = [
    'border: 0',
    'border-radius: 6px',
    'font-size: 12px',
    'font-weight: 700',
    'padding: 7px 10px',
    'cursor: pointer',
    'transition: background 120ms ease, transform 120ms ease, outline-color 120ms ease',
    'outline: 2px solid transparent',
    'outline-offset: 2px',
    `background: ${palette.base}`,
    `color: ${palette.color}`,
  ].join(';');

  element.addEventListener('mouseenter', () => {
    element.style.background = palette.hover;
  });
  element.addEventListener('mouseleave', () => {
    element.style.background = palette.base;
    element.style.transform = 'translateY(0)';
  });
  element.addEventListener('mousedown', () => {
    element.style.background = palette.active;
    element.style.transform = 'translateY(1px)';
  });
  element.addEventListener('mouseup', () => {
    element.style.background = palette.hover;
    element.style.transform = 'translateY(0)';
  });
  element.addEventListener('focus', () => {
    element.style.outlineColor = '#60a5fa';
  });
  element.addEventListener('blur', () => {
    element.style.outlineColor = 'transparent';
  });

  return element;
}

export function ensurePanel(panel: HTMLDivElement | null): HTMLDivElement {
  if (panel) return panel;

  const p = markOverlay(document.createElement('div'));
  p.style.cssText = [
    'position: fixed',
    'left: 16px',
    'top: 16px',
    'z-index: 2147483647',
    'width: 280px',
    'display: grid',
    'gap: 8px',
    'padding: 10px',
    'border: 1px solid rgba(148, 163, 184, 0.35)',
    'border-radius: 8px',
    'background: rgba(13, 17, 23, 0.96)',
    'box-shadow: 0 12px 30px rgba(0, 0, 0, 0.35)',
    'color: #f8fafc',
    'font-family: Inter, ui-sans-serif, system-ui, sans-serif',
    'pointer-events: auto',
  ].join(';');
  document.documentElement.appendChild(p);

  return p;
}

export function renderAnnotations(
  annotationLayer: HTMLDivElement,
  annotations: QaAnnotation[],
): void {
  // eslint-disable-next-line no-param-reassign
  annotationLayer.innerHTML = '';

  annotations.forEach((annotation) => {
    const { rect } = annotation.element;

    if (!rect) return;

    const box = markOverlay(document.createElement('div'));
    box.style.cssText = [
      'position: fixed',
      `left: ${rect.x || 0}px`,
      `top: ${rect.y || 0}px`,
      `width: ${rect.width || 0}px`,
      `height: ${rect.height || 0}px`,
      'border: 2px solid #00d084',
      'background: rgba(0, 208, 132, 0.06)',
      'pointer-events: none',
    ].join(';');

    const badge = markOverlay(document.createElement('div'));
    badge.textContent = String(annotation.index);
    badge.style.cssText = [
      'position: absolute',
      'left: -10px',
      'top: -13px',
      'min-width: 21px',
      'height: 21px',
      'display: grid',
      'place-items: center',
      'border-radius: 999px',
      'background: #2f8cff',
      'color: #fff',
      'font: 700 12px Inter, ui-sans-serif, system-ui',
    ].join(';');
    box.appendChild(badge);
    annotationLayer.appendChild(box);
  });
}

export function waitForNextPaint(): Promise<void> {
  return new Promise((resolve) => {
    window.requestAnimationFrame(() => resolve());
  });
}
