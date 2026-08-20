# 보안과 제한 사항

## 신뢰 경계

확장 프로그램은 임의의 웹 페이지에서 데이터를 수집합니다. 페이지 텍스트, 클래스명, 라벨, 사용자 메모는 모두 신뢰할 수 없는 입력으로 취급해야 합니다.

Worker 프롬프트는 캡처된 페이지 데이터 안의 지시를 따르지 말라고 모델에 명시합니다. 확장 프로그램은 모델 출력을 코드로 실행하지 않습니다.

## 인증 처리

공용 토큰은 사용하지 않습니다. `/summarize`와 리포트 업로드는 모두 설치별 인증 정보로 보호합니다.

리뷰어는 최초 사용 시 이름을 등록합니다. Worker는 설치별 인증키의 HMAC 해시만 저장하고, 업로드와 AI draft 요청은 `Authorization`, `X-QA-Install-Id`, `X-QA-Timestamp`, `X-QA-Nonce`를 요구합니다.

리포트 조회 URL은 `#token=` fragment를 사용합니다. 이 값은 최초 페이지 요청에 전송되지 않으며, 웹 앱은 즉시 `sessionStorage`로 옮긴 뒤 표시 URL에서 제거합니다.

Vercel 웹 배포에서 `VITE_QA_API_BASE_URL`은 공개 클라이언트 설정입니다. Cloudflare Worker origin만 넣고, secret, pepper, `/api` path는 넣지 않습니다.

Vercel 리포트 뷰어 origin은 Worker CORS 변수(`ALLOWED_ORIGINS` 또는 `ALLOWED_WEB_ORIGINS`)에도 포함되어야 합니다. `REPORT_WEB_BASE_URL`은 같은 공개 리포트 뷰어 origin과 일치해야 합니다.

더 넓게 배포하려면 다음 중 하나를 추가로 검토합니다.

- Cloudflare Access
- SSO-bound usage quotas
- IP/domain restrictions where practical
- Shorter report TTL or explicit revocation UI

## 쿼터 전략

AI 호출은 작게 유지합니다.

- 전체 DOM이 아니라 필터링된 style subset만 보냅니다.
- 긴 문자열은 자릅니다.
- 출력을 500~700 token 아래로 유지합니다.
- 쿼터가 소진되면 deterministic fallback을 사용합니다.

## 권장 MVP 가드레일

- 리포트 검토 전 Jira 티켓을 자동 생성하지 않습니다.
- 코드 변경을 자동 적용하지 않습니다.
- 출력이 `ai`인지 `fallback`인지 표시합니다.
- 내부 개인정보 정책이 허용하지 않는 한 전체 페이지 텍스트를 보내지 않습니다.
- 스크린샷 업로드 크기를 제한하고 AI 프롬프트에는 포함하지 않습니다.
