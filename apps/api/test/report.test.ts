import { describe, expect, it } from 'vitest';

import type { QaCapturePacket } from '@qa-assistant/shared/types';

import { aiMaxTokens, aiOutputMaxLength, runAi } from '../src/index';
import {
  buildAiResponseFormat,
  buildClaudeCodeMarkdown,
  buildFallbackReport,
  buildPromptMessages,
  normalizePacket,
  parseAiReport,
} from '../src/report';

const packet: QaCapturePacket = {
  memo: '검색 영역과 추천 상품 영역을 함께 확인해야 합니다.',
  page: {
    url: 'https://internal.example/dashboard',
    title: 'Dashboard',
  },
  projectContext: {
    projectName: 'B2C',
    repository: 'B2C',
    environment: 'production',
    source: 'urlMapping',
    matchedUrl: 'https://example.com/',
    urlPattern: 'https://example.com/',
  },
  viewport: {
    width: 1280,
    height: 720,
    devicePixelRatio: 1,
  },
  annotations: [
    {
      index: 1,
      memo: 'placeholder color가 디자인 기준보다 흐립니다.',
      element: {
        selector: '[data-testid="search-input"]',
        tag: 'input',
        text: '',
        rect: { x: 10, y: 20, width: 360, height: 36 },
        style: {
          display: 'block',
          marginTop: '16px',
          unknown: 'drop-me',
        },
      },
    },
    {
      index: 2,
      memo: '상품 카드 간격이 4px 정도 좁아 보입니다.',
      element: {
        selector: '[data-testid="product-grid"]',
        tag: 'section',
        text: '인기 상품',
        rect: { x: 10, y: 80, width: 900, height: 180 },
        style: {
          display: 'grid',
          gap: '4px',
        },
      },
    },
  ],
};

function reportTextLength(report: ReturnType<typeof parseAiReport>): number {
  return [
    report.title,
    report.summary,
    report.suspectedCause,
    ...report.implementationHints,
    ...report.acceptanceCriteria,
  ].join('').length;
}

type CapturedAiOptions = {
  max_tokens: number;
  response_format: ReturnType<typeof buildAiResponseFormat>;
};

describe('리포트 헬퍼', () => {
  it('AI 출력 문자 제한과 max token 상한을 맞춘다', () => {
    expect(aiOutputMaxLength(2)).toBe(1140);
    expect(aiMaxTokens(1140)).toBe(1368);
    expect(aiOutputMaxLength(30)).toBe(3200);
    expect(aiMaxTokens(3200)).toBe(2048);
  });

  it('runAi가 annotation 수에 맞춘 max token을 전달한다', async () => {
    let capturedModel = '';
    let capturedOptions: CapturedAiOptions | null = null;
    const env = {
      AI: {
        run: async (model: string, options: CapturedAiOptions) => {
          capturedModel = model;
          capturedOptions = options;

          return {
            response: {
              title: 'AI 응답',
              summary: 'AI 응답 요약입니다.',
              suspectedCause: '스타일 차이가 원인일 수 있습니다.',
              implementationHints: [
                '검색 input 스타일을 확인합니다.',
                '상품 카드 간격을 확인합니다.',
              ],
              acceptanceCriteria: [
                '검색 input이 기준과 일치합니다.',
                '상품 카드 간격이 기준과 일치합니다.',
              ],
            },
          };
        },
      },
    } as unknown as Parameters<typeof runAi>[1];

    const report = await runAi(packet, env);
    const options = capturedOptions as unknown as CapturedAiOptions;

    expect(capturedModel).toBe('@cf/meta/llama-3.1-8b-instruct-fast');
    expect(options.max_tokens).toBe(1368);
    expect(options.response_format.type).toBe('json_schema');
    expect(
      options.response_format.json_schema.properties.implementationHints,
    ).toMatchObject({
      maxItems: 2,
      minItems: 2,
      type: 'array',
    });
    expect(report.source).toBe('ai');
  });

  it('runAi는 Workers AI JSON Mode 실패 시 fallback을 반환한다', async () => {
    const env = {
      AI: {
        run: async () => {
          throw new Error("JSON Mode couldn't be met");
        },
      },
    } as unknown as Parameters<typeof runAi>[1];

    const report = await runAi(packet, env);

    expect(report.source).toBe('fallback');
    expect(report.jiraMarkdown).toContain('## 개요');
  });

  it('buildAiResponseFormat creates fixed-size JSON schema arrays', () => {
    const format = buildAiResponseFormat(packet);

    expect(format.type).toBe('json_schema');
    expect(format.json_schema.additionalProperties).toBe(false);
    expect(format.json_schema.required).toEqual([
      'title',
      'summary',
      'implementationHints',
      'acceptanceCriteria',
    ]);
    expect(format.json_schema.properties.implementationHints).toMatchObject({
      maxItems: 2,
      minItems: 2,
      type: 'array',
      items: { type: 'string', maxLength: expect.any(Number) },
    });
    expect(format.json_schema.properties.acceptanceCriteria).toMatchObject({
      minItems: 1,
      type: 'array',
      items: { type: 'string', maxLength: expect.any(Number) },
    });
    expect(
      (format.json_schema.properties.acceptanceCriteria as { maxItems?: number })
        .maxItems,
    ).toBeUndefined();
  });

  it('parseAiReport parses Workers AI JSON Mode object responses', () => {
    const report = parseAiReport(
      {
        response: {
          title: 'JSON mode report',
          summary: 'The selected areas need visual adjustment.',
          suspectedCause: 'The captured styles differ from the expected design.',
          implementationHints: [
            'Adjust the search input style from the first memo.',
            'Adjust the product grid spacing from the second memo.',
          ],
          acceptanceCriteria: [
            'The first selected element matches the requested feedback.',
            'The second selected element matches the requested feedback.',
          ],
        },
      },
      packet,
    );

    expect(report.source).toBe('ai');
    expect(report.title).toBe('JSON mode report');
  });

  it('여러 annotation을 순서대로 normalize한다', () => {
    const normalized = normalizePacket(packet);

    expect(normalized.annotations).toHaveLength(2);
    expect(normalized.annotations[0].index).toBe(1);
    expect(normalized.annotations[1].memo).toMatch(/상품 카드/);
    expect(normalized.projectContext.projectName).toBe('B2C');
    expect(normalized.projectContext.environment).toBe('production');
  });

  it('허용된 style key만 유지한다', () => {
    const normalized = normalizePacket(packet);

    expect(normalized.annotations[0].element.style.display).toBe('block');
    expect(normalized.annotations[0].element.style.marginTop).toBe('16px');
    expect(normalized.annotations[0].element.style.unknown).toBeUndefined();
  });

  it('locator, DOM context, React Fiber hints are normalized', () => {
    const normalized = normalizePacket({
      annotations: [
        {
          index: 1,
          memo: 'button alignment',
          element: {
            selector: 'button.primary',
            classNames: [
              'layout_background___oAs2',
              'sc-47e8ab11-0',
              'hOPkf',
              'cursor-pointer',
              'flex',
              'items-center',
              'gap-2',
              'text-sm',
            ],
            locators: [
              {
                kind: 'testId',
                value: 'submit-button',
                selector: '[data-testid="submit-button"]',
                confidence: 'high',
              },
              {
                kind: 'css',
                value: 'button.primary',
                selector: 'button.primary',
                confidence: 'low',
              },
              {
                kind: 'text',
                value: 'Submit',
                confidence: 'low',
              },
            ],
            domContext: {
              parent: {
                tag: 'section',
                selector: '[data-testid="form"]',
                classNames: ['layout_container__MZMDi', 'grid', 'gap-4'],
                text: 'Submit form',
              },
              childIndex: 2,
              nthOfType: 1,
            },
            reactFiber: {
              nearestComponent: 'SubmitButton',
              componentStack: ['SubmitButton', 'FormSection'],
              props: {
                'data-testid': 'submit-button',
              },
            },
          },
        },
      ],
    });

    expect(normalized.annotations[0].element.locators[0].value).toBe('submit-button');
    expect(normalized.annotations[0].element.locators).toHaveLength(1);
    expect(normalized.annotations[0].element.classNames).toContain('items-center');
    expect(normalized.annotations[0].element.classNames).toContain('cursor-pointer');
    expect(normalized.annotations[0].element.classNames).not.toContain(
      'layout_background___oAs2',
    );
    expect(normalized.annotations[0].element.classNames).not.toContain('hOPkf');
    expect(normalized.annotations[0].element.domContext.parent?.tag).toBe('section');
    expect(normalized.annotations[0].element.domContext.parent?.classNames).toContain(
      'gap-4',
    );
    expect(normalized.annotations[0].element.domContext.parent?.classNames).not.toContain(
      'layout_container__MZMDi',
    );
    expect(normalized.annotations[0].element.reactFiber?.nearestComponent).toBe(
      'SubmitButton',
    );
  });

  it('여러 annotation을 포함한 한국어 fallback Markdown을 생성한다', () => {
    const report = buildFallbackReport(packet);

    expect(report.source).toBe('fallback');
    expect(report.jiraMarkdown).toContain('## 개요');
    expect(report.jiraMarkdown).toMatch(
      /B2C \/ production 환경의 internal\.example\/dashboard \(Dashboard\)에서 수집된 피드백입니다\./,
    );
    expect(report.jiraMarkdown).toMatch(/### 1\. \[data-testid="search-input"\]/);
    expect(report.jiraMarkdown).toMatch(/이슈: placeholder color/);
    expect(report.jiraMarkdown).toMatch(/제안:/);
    expect(report.jiraMarkdown).not.toMatch(/완료 기준/);
    expect(report.jiraMarkdown).not.toMatch(/프로젝트 정보:/);
    expect(report.jiraMarkdown).not.toMatch(/레포: B2C/);
    expect(report.jiraMarkdown).not.toMatch(/식별 방식/);
    expect(report.jiraMarkdown).not.toMatch(/매핑 기준/);
  });

  it('fallback Markdown hides duplicate locators and generated classes', () => {
    const report = buildFallbackReport({
      annotations: [
        {
          index: 1,
          memo: 'background issue',
          element: {
            selector:
              'html > body > div:nth-of-type(1) > section.layout_layout__qgwj9 > div.layout_background___oAs2',
            classNames: ['layout_background___oAs2', 'cursor-pointer'],
            locators: [
              {
                kind: 'css',
                value:
                  'html > body > div:nth-of-type(1) > section.layout_layout__qgwj9 > div.layout_background___oAs2',
                selector:
                  'html > body > div:nth-of-type(1) > section.layout_layout__qgwj9 > div.layout_background___oAs2',
                confidence: 'low',
              },
              {
                kind: 'text',
                value: 'long text',
                confidence: 'low',
              },
            ],
          },
        },
      ],
    });

    expect(report.jiraMarkdown).not.toMatch(/locator: css=/);
    expect(report.jiraMarkdown).not.toMatch(/locator: text=/);
    expect(report.jiraMarkdown).not.toMatch(/classNames: layout_background___oAs2/);
    expect(report.jiraMarkdown).toContain('## 개요');
  });

  it('AI 프롬프트 Markdown에 개발 컨텍스트를 묶는다', () => {
    const report = buildFallbackReport(packet);
    const markdown = buildClaudeCodeMarkdown(report, {
      ...packet,
      screenshot: {
        dataUrl: 'data:image/png;base64,secret',
        capturedAt: '2026-06-03T00:00:00.000Z',
      },
    });

    expect(markdown).toMatch(/^# Claude Code QA Context/);
    expect(markdown).toContain('- URL: https://internal.example/dashboard');
    expect(markdown).toContain('- 프로젝트: B2C');
    expect(markdown).toContain('- 환경: production');
    expect(markdown).toContain('디자이너 메모: placeholder color');
    expect(markdown).toContain('- selector: [data-testid="search-input"]');
    expect(markdown).toContain('위치(rect): x=10, y=20, width=360, height=36');
    expect(markdown).toContain('"display": "block"');
    expect(markdown).toContain('"marginTop": "16px"');
    expect(markdown).toContain('- replay 영상 링크: 미제공 (1차 범위)');
    expect(markdown).not.toContain('data:image/png');

    const updatedMarkdown = buildClaudeCodeMarkdown(report, {
      ...packet,
      memo: '수정된 추가 메모',
      annotations: [
        {
          ...packet.annotations![0],
          memo: '수정된 디자이너 메모',
        },
      ],
    });

    expect(updatedMarkdown).toContain('- 추가 메모: 수정된 추가 메모');
    expect(updatedMarkdown).toContain('디자이너 메모: 수정된 디자이너 메모');

    const singleAnnotationMarkdown = buildClaudeCodeMarkdown(report, packet, {
      annotationIndex: 2,
    });

    expect(singleAnnotationMarkdown).toContain('### 2.');
    expect(singleAnnotationMarkdown).toContain('[data-testid="product-grid"]');
    expect(singleAnnotationMarkdown).not.toContain('### 1.');
    expect(singleAnnotationMarkdown).not.toContain('[data-testid="search-input"]');
  });

  it('packet을 신뢰할 수 없는 증거로 감싼다', () => {
    const messages = buildPromptMessages(packet);

    expect(messages).toHaveLength(2);
    expect(messages[0].role).toBe('system');
    expect(messages[0].content).toContain('경계');
    expect(messages[1].content).toContain('<<UNTRUSTED_PAGE_DATA>>');
    expect(messages[1].content).toContain('<<END_UNTRUSTED_PAGE_DATA>>');
    // system에 지시 존재, user에 memo/selector 포함 확인
    expect(messages[1].content).toContain('placeholder color');
    // JSON 직렬화로 selector는 이스케이프된 형태로 포함됨
    expect(messages[1].content).toContain('search-input');
    // system에 annotation 수(2개) 포함 확인
    expect(messages[0].content).toContain('2개');

    const screenshotMessages = buildPromptMessages({
      ...packet,
      screenshot: {
        dataUrl: 'data:image/png;base64,secret',
        capturedAt: '2026-06-03T00:00:00.000Z',
      },
    });

    expect(screenshotMessages[1].content).not.toContain('data:image/png');
  });

  it('엄격한 JSON AI 응답을 파싱한다', () => {
    const report = parseAiReport(
      JSON.stringify({
        title: '검색/상품 영역 QA 수정',
        summary: '검색 입력과 상품 카드 영역에서 시각 차이가 확인됩니다.',
        suspectedCause: '색상 토큰과 grid gap 설정 차이가 의심됩니다.',
        implementationHints: [
          '검색 input placeholder token을 확인합니다.',
          '상품 카드 간격 token을 확인합니다.',
        ],
        acceptanceCriteria: [
          '1번 요소가 디자인 기준과 일치합니다.',
          '2번 요소가 디자인 기준과 일치합니다.',
        ],
      }),
      packet,
    );

    expect(report.source).toBe('ai');
    expect(report.title).toBe('검색/상품 영역 QA 수정');
    expect(report.jiraMarkdown).toContain('## 개요');
    expect(report.jiraMarkdown).toMatch(
      /제안: 검색 input placeholder token을 확인합니다\./,
    );
  });

  it('설명이 붙은 JSON AI 응답에서도 JSON object만 추출한다', () => {
    const report = parseAiReport(
      [
        '아래는 요청하신 초안입니다. 참고 {이 부분은 JSON이 아닙니다}.',
        JSON.stringify({ note: '이 object는 리포트 schema가 아닙니다.' }),
        JSON.stringify({
          title: '잘못된 schema',
          summary: '필수 필드는 있지만 배열 item이 잘못됐습니다.',
          suspectedCause: 'schema 검증에서 제외되어야 합니다.',
          implementationHints: [123],
          acceptanceCriteria: [null],
        }),
        JSON.stringify({
          title: '추천 영역 간격 조정',
          summary: '선택된 두 영역의 시각 피드백을 반영합니다.',
          suspectedCause: '디자인 토큰과 실제 스타일 값 차이가 원인일 수 있습니다.',
          implementationHints: [
            '검색 input placeholder 색상 토큰을 디자인 기준으로 맞춥니다.',
            '상품 카드 grid gap을 디자인 기준에 맞게 조정합니다.',
          ],
          acceptanceCriteria: [
            '검색 input placeholder 색상이 기준과 일치합니다.',
            '상품 카드 간격이 기준 viewport에서 일치합니다.',
          ],
        }),
        '감사합니다.',
      ].join('\n'),
      packet,
    );

    expect(report.source).toBe('ai');
    expect(report.implementationHints).toHaveLength(2);
    expect(report.acceptanceCriteria).toHaveLength(2);
    expect(report.title).toBe('추천 영역 간격 조정');
  });

  it('JSON 코드블록 AI 응답을 파싱한다', () => {
    const report = parseAiReport(
      [
        '```json',
        JSON.stringify({
          title: '코드블록 응답',
          summary: 'JSON fence로 감싼 응답입니다.',
          suspectedCause: '모델이 코드블록으로 응답했습니다.',
          implementationHints: [
            '검색 input 스타일을 확인합니다.',
            '상품 카드 간격을 확인합니다.',
          ],
          acceptanceCriteria: [
            '검색 input이 기준과 일치합니다.',
            '상품 카드 간격이 기준과 일치합니다.',
          ],
        }),
        '```',
      ].join('\n'),
      packet,
    );

    expect(report.source).toBe('ai');
    expect(report.title).toBe('코드블록 응답');
  });

  it('긴 AI 필드를 제한한다', () => {
    const longText = '가'.repeat(500);
    const report = parseAiReport(
      JSON.stringify({
        title: longText,
        summary: longText,
        suspectedCause: longText,
        implementationHints: [longText, longText],
        acceptanceCriteria: [longText, longText],
      }),
      packet,
    );

    expect(report.source).toBe('ai');
    expect(report.title.length).toBeLessThanOrEqual(90);
    expect(report.summary.length).toBeLessThanOrEqual(273);
    expect(report.suspectedCause.length).toBeLessThanOrEqual(193);
    expect(report.implementationHints).toHaveLength(2);
    expect(report.implementationHints[0].length).toBeLessThanOrEqual(169);
    expect(report.acceptanceCriteria).toHaveLength(2);
    expect(report.acceptanceCriteria[0].length).toBeLessThanOrEqual(122);
    expect(reportTextLength(report)).toBeLessThanOrEqual(1140);
  });

  it('annotation이 많으면 항목별 제한을 줄여 전체 길이를 유지한다', () => {
    const manyAnnotationsPacket: QaCapturePacket = {
      ...packet,
      annotations: Array.from({ length: 30 }, (_, index) => ({
        index: index + 1,
        memo: `${index + 1}번 코멘트`,
        element: {
          selector: `[data-testid="item-${index + 1}"]`,
          tag: 'div',
          text: `항목 ${index + 1}`,
          rect: { x: 0, y: index * 10, width: 100, height: 20 },
        },
      })),
    };
    const messages = buildPromptMessages(manyAnnotationsPacket);
    const report = parseAiReport(
      JSON.stringify({
        title: '많은 annotation 리포트',
        summary: '가'.repeat(1000),
        suspectedCause: '나'.repeat(1000),
        implementationHints: Array.from({ length: 30 }, () => '다'.repeat(500)),
        acceptanceCriteria: Array.from({ length: 30 }, () => '라'.repeat(500)),
      }),
      manyAnnotationsPacket,
    );

    // 신규 구조: <<UNTRUSTED_PAGE_DATA>> 경계 포함, memo/selector 내용 포함
    expect(messages[1].content).toContain('<<UNTRUSTED_PAGE_DATA>>');
    expect(messages[1].content).toContain('<<END_UNTRUSTED_PAGE_DATA>>');
    expect(messages[0].content).toContain('30개');
    expect(messages[1].content).toContain('1번 코멘트');
    expect(messages[1].content).toContain('item-1');
    expect(report.source).toBe('ai');
    expect(report.implementationHints).toHaveLength(30);
    expect(report.acceptanceCriteria).toHaveLength(12);
    expect(report.implementationHints[0].length).toBeLessThanOrEqual(48);
    expect(report.acceptanceCriteria[0].length).toBeLessThanOrEqual(35);
    expect(reportTextLength(report)).toBeLessThanOrEqual(3200);
  });

  it('JSON object가 없으면 fallback을 유지한다', () => {
    const report = parseAiReport('JSON 없이 작성된 설명입니다.', packet);

    expect(report.source).toBe('fallback');
  });

  it('runAi는 역순 [#index] hint를 annotation index대로 정렬한다', async () => {
    const env = {
      AI: {
        run: async () => ({
          response: {
            title: 'AI 응답',
            summary: 'AI 응답 요약입니다.',
            suspectedCause: '스타일 차이가 원인일 수 있습니다.',
            implementationHints: [
              '[#2] 상품 카드 간격 조정',
              '[#1] 검색 input 색상 상향',
            ],
            acceptanceCriteria: ['검증1'],
          },
        }),
      },
    } as unknown as Parameters<typeof runAi>[1];

    const report = await runAi(packet, env);

    expect(report.implementationHints).toEqual([
      '검색 input 색상 상향',
      '상품 카드 간격 조정',
    ]);
    expect(report.implementationHints.join('')).not.toMatch(/\[#\d+\]/);
    expect(report.source).toBe('ai');
  });
});
