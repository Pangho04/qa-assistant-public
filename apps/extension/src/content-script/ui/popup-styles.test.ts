import { describe, expect, it } from 'vitest';

import {
  POPUP_CANCEL_STYLE,
  POPUP_FIELD_STYLE,
  POPUP_FOCUS_BORDER,
  POPUP_FONT,
  POPUP_FORM_STYLE,
  POPUP_LABEL_STYLE,
  POPUP_SUBMIT_STYLE,
  POPUP_TITLE_STYLE,
} from './popup-styles';

describe('comment popup design tokens', () => {
  it('폼·필드 표면이 다크 팔레트 + Inter를 쓴다', () => {
    expect(POPUP_FONT.toLowerCase()).toContain('inter');
    expect(POPUP_FORM_STYLE).toContain('rgba(13, 17, 23, 0.98)'); // 패널과 동일 표면
    expect(POPUP_FORM_STYLE).toContain('#f8fafc'); // 텍스트
    expect(POPUP_FORM_STYLE).toContain('border-radius: 8px');
    expect(POPUP_FIELD_STYLE).toContain('#0b0e14'); // 입력 배경
    expect(POPUP_FIELD_STYLE).toContain('#f1f5f9'); // 입력 텍스트
    expect(POPUP_FIELD_STYLE).toContain('1px solid #2a2f3a'); // slate border
    expect(POPUP_FIELD_STYLE).toContain('width: 100%');
  });

  it('label·title이 디자인시스템 색을 쓴다', () => {
    expect(POPUP_LABEL_STYLE).toContain('#9ca3af');
    expect(POPUP_TITLE_STYLE).toContain('font-weight: 800');
  });

  it('버튼: 추가=primary blue, 취소=secondary slate', () => {
    expect(POPUP_SUBMIT_STYLE).toContain('#2f8cff'); // primary
    expect(POPUP_SUBMIT_STYLE).toContain('color: #0b0e14'); // 어두운 텍스트
    expect(POPUP_CANCEL_STYLE).toContain('transparent');
    expect(POPUP_CANCEL_STYLE).toContain('#2a2f3a');
  });

  it('focus border가 패널 accent blue다', () => {
    expect(POPUP_FOCUS_BORDER).toBe('#2f8cff');
  });
});
