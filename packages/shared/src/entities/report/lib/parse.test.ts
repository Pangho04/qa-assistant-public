import { describe, expect, it } from 'vitest';

import { buildFallbackReport } from './fallback';
import { parseAiReport } from './parse';

describe('parseAiReport Tracked mixed/positional', () => {
  const twoAnnotationPacket = {
    annotations: [
      { index: 1, memo: 'memo1', element: { selector: '#a' } },
      { index: 2, memo: 'memo2', element: { selector: '#b' } },
    ],
  };

  it('AI가 hints 2개 모두 반환하면 source=ai', () => {
    const report = parseAiReport(
      JSON.stringify({
        title: '제목',
        summary: '요약',
        suspectedCause: '원인 가능성',
        implementationHints: ['hint1', 'hint2'],
        acceptanceCriteria: ['ac1'],
      }),
      twoAnnotationPacket,
    );

    expect(report.source).toBe('ai');
    expect(report.implementationHints).toEqual(['hint1', 'hint2']);
  });

  it('AI가 hints 1개만 반환하면 source=mixed, 2번째는 fallback으로 채움', () => {
    const report = parseAiReport(
      JSON.stringify({
        title: '제목',
        summary: '요약',
        implementationHints: ['hint1'],
        acceptanceCriteria: ['ac1'],
      }),
      twoAnnotationPacket,
    );

    expect(report.source).toBe('mixed');
    expect(report.implementationHints[0]).toBe('hint1');
    expect(report.implementationHints[1]).toBeTruthy();
    expect(report.implementationHints).toHaveLength(2);
  });

  it('AC는 가변 — AI가 3개 반환하면 3개 유지', () => {
    const report = parseAiReport(
      JSON.stringify({
        title: '제목',
        summary: '요약',
        suspectedCause: '원인 가능성',
        implementationHints: ['h1', 'h2'],
        acceptanceCriteria: ['ac1', 'ac2', 'ac3'],
      }),
      twoAnnotationPacket,
    );

    expect(report.source).toBe('ai');
    expect(report.acceptanceCriteria).toHaveLength(3);
  });

  it('AI AC가 null/빈 배열이면 fallback AC로 채우고 source=mixed', () => {
    const report = parseAiReport(
      JSON.stringify({
        title: '제목',
        summary: '요약',
        implementationHints: ['h1', 'h2'],
        acceptanceCriteria: [],
      }),
      twoAnnotationPacket,
    );

    expect(report.source).toBe('mixed');
    expect(report.acceptanceCriteria.length).toBeGreaterThan(0);
  });

  it('AI가 suspectedCause만 누락하면 source=mixed', () => {
    const report = parseAiReport(
      JSON.stringify({
        title: '제목',
        summary: '요약',
        implementationHints: ['hint1', 'hint2'],
        acceptanceCriteria: ['ac1'],
      }),
      twoAnnotationPacket,
    );

    expect(report.source).toBe('mixed');
    expect(report.suspectedCause.length).toBeGreaterThan(0);
  });

  it('AC에 비-string 원소가 섞여도 문자열만 채택한다', () => {
    const report = parseAiReport(
      JSON.stringify({
        title: '제목',
        summary: '요약',
        suspectedCause: '원인 가능성',
        implementationHints: ['hint1', 'hint2'],
        acceptanceCriteria: ['realAc', 42, { a: 1 }],
      }),
      twoAnnotationPacket,
    );

    expect(report.acceptanceCriteria).toEqual(['realAc']);
  });

  it('접두 [#N]가 역순이어도 index대로 정렬한다', () => {
    const report = parseAiReport(
      {
        title: '제목',
        summary: '요약',
        implementationHints: ['[#2] 그래프로 채움', '[#1] 아이콘 변경'],
        acceptanceCriteria: ['ac1'],
      },
      {
        annotations: [
          { index: 1, memo: '아이콘 이슈', element: { selector: '#a' } },
          { index: 2, memo: '대시보드 비어있음', element: { selector: '#b' } },
        ],
      },
    );

    expect(report.implementationHints).toEqual(['아이콘 변경', '그래프로 채움']);
  });
});

describe('parseAiReport hint binding edge cases', () => {
  const twoAnno = {
    annotations: [
      { index: 1, memo: 'A', element: { selector: '#a' } },
      { index: 2, memo: 'B', element: { selector: '#b' } },
    ],
  };
  const base = {
    title: '제목',
    summary: '요약',
    suspectedCause: '원인 가능성',
    acceptanceCriteria: ['ac1'],
  };

  it('일부 index 누락 시 그 슬롯만 fallback, 나머지 정확', () => {
    const report = parseAiReport(
      { ...base, implementationHints: ['[#1] 아이콘 변경'] },
      twoAnno,
    );

    expect(report.implementationHints[0]).toBe('아이콘 변경');
    expect(report.implementationHints[1]).toBe(
      buildFallbackReport(twoAnno).implementationHints[1],
    ); // 빈 슬롯은 정확히 index2의 fallback (인접 슬롯과 안 바뀜)
    expect(report.implementationHints).toHaveLength(2);
    expect(report.source).toBe('mixed'); // 슬롯 fallback 발생
  });

  it('접두 없는 string[]은 기존 위치 기반으로 동작(회귀 0)', () => {
    const report = parseAiReport(
      { ...base, implementationHints: ['hintA', 'hintB'] },
      twoAnno,
    );

    expect(report.implementationHints).toEqual(['hintA', 'hintB']);
    expect(report.source).toBe('ai'); // 전부 채움 → fallback 아님
  });

  it('정상 접두 입력은 [#N]을 strip해 저장한다', () => {
    const report = parseAiReport(
      { ...base, implementationHints: ['[#1] 아이콘 변경', '[#2] 그래프로 채움'] },
      twoAnno,
    );

    expect(report.implementationHints).toEqual(['아이콘 변경', '그래프로 채움']);
    expect(report.implementationHints.join('')).not.toMatch(/\[#\d+\]/);
    expect(report.jiraMarkdown).not.toMatch(/\[#\d+\]/); // 렌더 산출물에도 접두 미노출(회귀 차단)
    expect(report.source).toBe('ai');
  });

  it('중복 index는 첫 항목만 채택하고 둘째는 폐기(슬롯 fallback)', () => {
    const report = parseAiReport(
      { ...base, implementationHints: ['[#1] A수정', '[#1] 중복'] },
      twoAnno,
    );

    expect(report.implementationHints[0]).toBe('A수정');
    expect(report.implementationHints[1]).toBeTruthy(); // index2 미제공 → fallback
    expect(report.implementationHints).toHaveLength(2);
    expect(report.implementationHints[1]).not.toContain('중복');
    expect(report.source).toBe('mixed');
  });

  it('범위 밖 index([#3], expectedLength=2)는 폐기한다', () => {
    const report = parseAiReport(
      { ...base, implementationHints: ['[#3] 엉뚱', '[#1] A수정'] },
      twoAnno,
    );

    expect(report.implementationHints[0]).toBe('A수정');
    expect(report.implementationHints[1]).toBeTruthy();
    expect(report.implementationHints.join('')).not.toContain('엉뚱'); // 미배치
    expect(report.source).toBe('mixed');
  });

  it('접두만 있고 본문이 빈 항목은 폐기하고 슬롯은 fallback', () => {
    const report = parseAiReport(
      { ...base, implementationHints: ['[#1] ', '[#2] B수정'] },
      twoAnno,
    );

    expect(report.implementationHints[1]).toBe('B수정');
    expect(report.implementationHints[0]).toBeTruthy(); // index1 폐기 → fallback
    expect(report.implementationHints.join('')).not.toContain('[#'); // 원문 미노출
    expect(report.source).toBe('mixed');
  });

  it('혼합 입력: 접두는 index로, 무접두는 남은 슬롯을 순서대로 채운다', () => {
    const report = parseAiReport(
      { ...base, implementationHints: ['[#2] B수정', 'A수정'] },
      twoAnno,
    );

    expect(report.implementationHints).toEqual(['A수정', 'B수정']);
    expect(report.source).toBe('ai'); // 두 슬롯 모두 채움
  });
});
