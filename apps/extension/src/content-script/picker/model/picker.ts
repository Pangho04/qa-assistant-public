import type { QaAnnotation } from '@qa-assistant/shared/types';

import { captureElement } from '../../capture/lib/element';
import { projectContextForPage } from '../../project/lib/context';
import { promptAnnotationInput } from '../ui/annotation-form';
import {
  button,
  ensureAnnotationLayer,
  ensureHoverBox,
  ensurePanel,
  isOverlayTarget,
  markOverlay,
  renderAnnotations,
  waitForNextPaint,
} from '../ui/overlay';
import { packetFromAnnotations } from './packet';

export function createPicker() {
  let picking = false;
  let hoverBox: HTMLDivElement | null = null;
  let panel: HTMLDivElement | null = null;
  let annotationLayer: HTMLDivElement | null = null;
  let annotations: QaAnnotation[] = [];

  function renderPanel(): void {
    panel = ensurePanel(panel);
    const root = panel;
    root.innerHTML = '';

    const title = markOverlay(document.createElement('div'));
    title.textContent = 'QA 요소 선택';
    title.style.cssText = 'font-size: 13px; font-weight: 800;';
    root.appendChild(title);

    const help = markOverlay(document.createElement('div'));
    help.textContent =
      '요소를 클릭해 코멘트를 추가하세요. 완료하면 확장 화면이 다시 열립니다.';
    help.style.cssText = 'font-size: 11px; line-height: 1.45; color: #9ca3af;';
    root.appendChild(help);

    const list = markOverlay(document.createElement('div'));
    list.style.cssText = 'display: grid; gap: 6px; max-height: 180px; overflow: auto;';

    if (annotations.length === 0) {
      const empty = markOverlay(document.createElement('div'));
      empty.textContent = '아직 선택한 요소가 없습니다.';
      empty.style.cssText = 'font-size: 12px; color: #cbd5e1;';
      list.appendChild(empty);
    }

    annotations.forEach((annotation) => {
      const item = markOverlay(document.createElement('div'));
      item.textContent = `${annotation.index}. [${annotation.severity || '-'}] ${annotation.memo || '코멘트 없음'}`;
      item.style.cssText = [
        'padding: 7px',
        'border-radius: 6px',
        'background: #151a21',
        'font-size: 12px',
        'line-height: 1.35',
        'color: #e5e7eb',
      ].join(';');
      list.appendChild(item);
    });

    root.appendChild(list);

    const actions = markOverlay(document.createElement('div'));
    actions.style.cssText = 'display: flex; gap: 6px;';

    const doneButton = button('완료', 'primary');
    doneButton.addEventListener('click', () => {
      void finishPicking();
    });
    actions.appendChild(doneButton);

    const resetButton = button('초기화');
    resetButton.addEventListener('click', () => {
      annotations = [];
      annotationLayer = ensureAnnotationLayer(annotationLayer);
      renderAnnotations(annotationLayer, annotations);
      renderPanel();
    });
    actions.appendChild(resetButton);

    const cancelButton = button('취소');
    cancelButton.addEventListener('click', stopPicking);
    actions.appendChild(cancelButton);

    root.appendChild(actions);
  }

  function stopPicking(): void {
    picking = false;
    document.removeEventListener('mousemove', onMouseMove, true);
    document.removeEventListener('click', onClickHandler, true);
    document.removeEventListener('keydown', onKeyDown, true);

    hoverBox?.remove();
    panel?.remove();
    annotationLayer?.remove();
    hoverBox = null;
    panel = null;
    annotationLayer = null;
  }

  async function finishPicking(): Promise<void> {
    if (annotations.length === 0) {
      stopPicking();

      return;
    }

    const projectContext = projectContextForPage();
    const packet = packetFromAnnotations(annotations, projectContext);

    stopPicking();

    await waitForNextPaint();
    await waitForNextPaint();

    void chrome.runtime.sendMessage({ type: 'QA_CAPTURED', packet });
  }

  function onMouseMove(event: MouseEvent): void {
    if (!picking || !(event.target instanceof Element) || isOverlayTarget(event.target)) {
      return;
    }

    hoverBox = ensureHoverBox(hoverBox);
    const rect = event.target.getBoundingClientRect();
    hoverBox.style.display = 'block';
    hoverBox.style.left = `${rect.left}px`;
    hoverBox.style.top = `${rect.top}px`;
    hoverBox.style.width = `${rect.width}px`;
    hoverBox.style.height = `${rect.height}px`;
  }

  async function onClick(event: MouseEvent): Promise<void> {
    if (!picking || !(event.target instanceof Element) || isOverlayTarget(event.target)) {
      return;
    }

    event.preventDefault();
    event.stopPropagation();

    const { target } = event;
    const input = await promptAnnotationInput(annotations.length + 1, markOverlay);

    if (!input) return;

    annotations = [
      ...annotations,
      {
        index: annotations.length + 1,
        memo: input.memo,
        severity: input.severity,
        expectedResult: input.expectedResult,
        actualResult: input.actualResult,
        element: captureElement(target),
      },
    ];
    annotationLayer = ensureAnnotationLayer(annotationLayer);
    renderAnnotations(annotationLayer, annotations);
    renderPanel();
  }

  // 리스너 참조 동일성 보장: 팩토리 인스턴스 내 단일 함수 보관(매번 새 화살표 금지)
  function onClickHandler(event: MouseEvent): void {
    void onClick(event);
  }

  function onKeyDown(event: KeyboardEvent): void {
    if (!picking) return;

    if (event.key === 'Escape') {
      event.preventDefault();
      stopPicking();
    }

    if ((event.ctrlKey || event.metaKey) && event.key === 'Enter') {
      event.preventDefault();
      void finishPicking();
    }
  }

  function startPicking(): void {
    annotations = [];
    picking = true;
    hoverBox = ensureHoverBox(hoverBox);
    annotationLayer = ensureAnnotationLayer(annotationLayer);
    renderPanel();
    document.addEventListener('mousemove', onMouseMove, true);
    document.addEventListener('click', onClickHandler, true);
    document.addEventListener('keydown', onKeyDown, true);
  }

  return { startPicking, stopPicking };
}
