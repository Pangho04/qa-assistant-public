import type { QaSeverity } from '@qa-assistant/shared/types';

import {
  POPUP_CANCEL_STYLE,
  POPUP_FIELD_STYLE,
  POPUP_FORM_STYLE,
  POPUP_SUBMIT_STYLE,
  POPUP_TITLE_STYLE,
  bindFocusBorder,
  createPopupLabel,
} from '../../ui/popup-styles';

export type AnnotationInput = {
  memo: string;
  severity: QaSeverity;
  expectedResult: string;
  actualResult: string;
};

function buildAnnotationForm(index: number): HTMLFormElement {
  const form = document.createElement('form');
  form.style.cssText = POPUP_FORM_STYLE;

  const title = document.createElement('strong');
  title.textContent = `${index}번 요소 QA 코멘트`;
  title.style.cssText = POPUP_TITLE_STYLE;

  const memo = document.createElement('textarea');
  memo.name = 'memo';
  memo.rows = 2;
  memo.required = true;
  memo.style.cssText = `${POPUP_FIELD_STYLE};resize: vertical`;
  bindFocusBorder(memo);

  const severity = document.createElement('select');
  severity.name = 'severity';
  severity.style.cssText = POPUP_FIELD_STYLE;
  (['blocker', 'major', 'minor', 'trivial'] as const).forEach((value) => {
    const option = document.createElement('option');
    option.value = value;
    option.textContent = value;

    if (value === 'minor') option.selected = true;

    severity.append(option);
  });
  bindFocusBorder(severity);

  const expected = document.createElement('input');
  expected.name = 'expected';
  expected.style.cssText = POPUP_FIELD_STYLE;
  bindFocusBorder(expected);

  const actual = document.createElement('input');
  actual.name = 'actual';
  actual.style.cssText = POPUP_FIELD_STYLE;
  bindFocusBorder(actual);

  const actions = document.createElement('div');
  actions.style.cssText =
    'display: flex; gap: 8px; justify-content: flex-end; margin-top: 4px;';

  const cancel = document.createElement('button');
  cancel.type = 'button';
  cancel.dataset.act = 'cancel';
  cancel.textContent = '취소';
  cancel.style.cssText = POPUP_CANCEL_STYLE;
  cancel.addEventListener('mouseenter', () => {
    cancel.style.borderColor = '#3a4250';
    cancel.style.background = '#1b2027';
  });
  cancel.addEventListener('mouseleave', () => {
    cancel.style.borderColor = '#2a2f3a';
    cancel.style.background = 'transparent';
  });

  const submit = document.createElement('button');
  submit.type = 'submit';
  submit.textContent = '추가';
  submit.style.cssText = POPUP_SUBMIT_STYLE;
  submit.addEventListener('mouseenter', () => {
    submit.style.background = '#5aa5ff';
  });
  submit.addEventListener('mouseleave', () => {
    submit.style.background = '#2f8cff';
  });

  actions.append(cancel, submit);
  form.append(
    title,
    createPopupLabel('코멘트(필수)', memo),
    createPopupLabel('심각도', severity),
    createPopupLabel('기대 결과', expected),
    createPopupLabel('실제 결과', actual),
    actions,
  );

  return form;
}

export function promptAnnotationInput(
  index: number,
  markOverlay: <T extends HTMLElement>(el: T) => T,
): Promise<AnnotationInput | null> {
  return new Promise((resolve) => {
    const backdrop = markOverlay(document.createElement('div'));
    backdrop.style.cssText = [
      'position: fixed',
      'inset: 0',
      'background: rgba(0,0,0,0.5)',
      'z-index: 2147483647',
      'display: flex',
      'align-items: center',
      'justify-content: center',
    ].join(';');

    const form = markOverlay(buildAnnotationForm(index));

    function close(result: AnnotationInput | null): void {
      backdrop.remove();
      resolve(result);
    }

    form.addEventListener('submit', (event) => {
      event.preventDefault();

      const data = new FormData(form);
      const memo = String(data.get('memo') || '').trim();

      if (!memo) return;

      close({
        memo,
        severity: String(data.get('severity') || 'minor') as QaSeverity,
        expectedResult: String(data.get('expected') || '').trim(),
        actualResult: String(data.get('actual') || '').trim(),
      });
    });
    form
      .querySelector('[data-act="cancel"]')
      ?.addEventListener('click', () => close(null));
    backdrop.addEventListener('click', (event) => {
      if (event.target === backdrop) close(null);
    });
    backdrop.appendChild(form);
    document.documentElement.appendChild(backdrop);
    (form.querySelector('[name="memo"]') as HTMLTextAreaElement | null)?.focus();
  });
}
