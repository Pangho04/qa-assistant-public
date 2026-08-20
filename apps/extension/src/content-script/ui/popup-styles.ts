export const POPUP_FONT =
  'Inter, ui-sans-serif, system-ui, -apple-system, "Segoe UI", sans-serif';

export const POPUP_FORM_STYLE = [
  'background: rgba(13, 17, 23, 0.98)',
  'color: #f8fafc',
  'border: 1px solid #2a2f3a',
  'border-radius: 8px',
  'box-shadow: 0 8px 24px rgba(0, 0, 0, 0.45)',
  'padding: 16px',
  'width: 360px',
  `font: 13px/1.5 ${POPUP_FONT}`,
  'display: flex',
  'flex-direction: column',
  'gap: 10px',
].join(';');

export const POPUP_TITLE_STYLE = 'font-size: 13px; font-weight: 800; color: #f8fafc;';

export const POPUP_FIELD_STYLE = [
  'width: 100%',
  'background: #0b0e14',
  'color: #f1f5f9',
  'border: 1px solid #2a2f3a',
  'border-radius: 6px',
  'padding: 6px 8px',
  `font: 13px/1.5 ${POPUP_FONT}`,
  'outline: none',
  'box-sizing: border-box',
].join(';');

export const POPUP_LABEL_STYLE = [
  'display: flex',
  'flex-direction: column',
  'gap: 4px',
  'font-size: 11px',
  'font-weight: 600',
  'color: #9ca3af',
].join(';');

export const POPUP_SUBMIT_STYLE = [
  'background: #2f8cff',
  'border: none',
  'border-radius: 6px',
  'color: #0b0e14',
  'font-weight: 700',
  'padding: 7px 14px',
  'cursor: pointer',
].join(';');

export const POPUP_CANCEL_STYLE = [
  'background: transparent',
  'border: 1px solid #2a2f3a',
  'border-radius: 6px',
  'color: #d6d9df',
  'font-weight: 700',
  'padding: 7px 12px',
  'cursor: pointer',
].join(';');

export const POPUP_FOCUS_BORDER = '#2f8cff';

const POPUP_FIELD_BORDER = '#2a2f3a';

export function bindFocusBorder(field: HTMLElement): void {
  field.addEventListener('focus', () => {
    field.style.setProperty('border-color', POPUP_FOCUS_BORDER);
  });

  field.addEventListener('blur', () => {
    field.style.setProperty('border-color', POPUP_FIELD_BORDER);
  });
}

export function createPopupLabel(text: string, field: HTMLElement): HTMLLabelElement {
  const label = document.createElement('label');
  label.style.cssText = POPUP_LABEL_STYLE;
  label.append(text, field);

  return label;
}
