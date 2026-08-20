import { createPicker } from './picker/model/picker';

declare global {
  interface Window {
    __qaAiDraftContentLoaded?: boolean;
  }
}

(() => {
  if (typeof window === 'undefined') return;
  if (window.__qaAiDraftContentLoaded) return;
  window.__qaAiDraftContentLoaded = true;

  const picker = createPicker();

  chrome.runtime.onMessage.addListener((message, _sender, sendResponse) => {
    if (message?.type === 'QA_PING') {
      sendResponse({ ok: true });

      return;
    }

    if (message?.type === 'QA_START_PICK') {
      picker.startPicking();
      sendResponse({ ok: true });
    }
  });
})();
