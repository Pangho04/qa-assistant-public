# QA Assistant

QA가 발견한 UI 버그를 개발자에게 넘기는 과정을 자동화하는 개인 프로젝트입니다.

> 개발 방식 — Claude Code를 페어로 두고 만들었습니다. 설계·수용 기준·리뷰는 직접 정했고, AI 산출물을 그대로 믿지 않기 위해 스키마 강제·사람 검토·신뢰 불가 입력 격리를 코드와 절차 양쪽에 뒀습니다.

리뷰어가 문제 요소를 클릭하면 스크린샷·DOM 컨텍스트·재현 메모를 한 패킷으로 묶고,
Workers AI가 제목·요약·추정 원인·검증 기준을 붙인 리포트로 정리합니다.
결과는 Markdown이나 공유 URL로 개발자에게 그대로 전달됩니다.

AI를 쓸 수 없는 순간에도 같은 형식이 나오도록 결정론적 fallback을 항상 함께 둡니다.

## 목차

- [미리보기](#미리보기)
- [핵심 특징](#핵심-특징)
- [아키텍처](#아키텍처)
- [데이터 흐름](#데이터-흐름)
- [기술 스택](#기술-스택)
- [모노레포 구조](#모노레포-구조)
- [HTTP API](#http-api)
- [데이터 모델](#데이터-모델)
- [보안 모델](#보안-모델)
- [R2 비용 제어](#r2-비용-제어)
- [테스트 · 코드 품질](#테스트--코드-품질)
- [설계 제약 · 범위](#설계-제약--범위)
- [라이선스](#라이선스)

---

## 미리보기

| 요소 선택                                                 | 코멘트 누적                              | 생성된 리포트                        |
| --------------------------------------------------------- | ---------------------------------------- | ------------------------------------ |
| ![요소 선택 오버레이](docs/images/03-picking-overlay.png) | ![작성 단계](docs/images/06-compose.png) | ![리포트](docs/images/07-report.png) |

리뷰어는 페이지 위에서 요소를 클릭해 메모·심각도·기대/실제 결과를 누적하고,
**작성하기** 한 번으로 리포트와 공유 URL을 받습니다.

공유 URL을 연 리포트 맵 — 캡처 당시 화면 위에 번호 마커를 얹고, 오른쪽 카드에서 요소 selector와 리뷰 의견을 함께 봅니다.

![리포트 맵](docs/images/08-report-map.png)

---

## 핵심 특징

| 특징                     | 내용                                                                                                                   |
| ------------------------ | ---------------------------------------------------------------------------------------------------------------------- |
| 다중 요소 캡처 picker    | hover 박스·번호 오버레이를 그리고, 클릭할 때마다 메모·심각도·기대/실제 결과를 누적                                     |
| 풍부한 컨텍스트 패킷     | 안정적 CSS selector, 신뢰도 순위 locator 후보, React fiber 힌트(컴포넌트·소스·props), DOM 이웃, 계산된 스타일 부분집합 |
| AI + 결정론적 fallback   | Workers AI(JSON mode) 실패·부재 시 규칙 기반 리포트로 즉시 대체. `source`를 `ai \| fallback \| mixed`로 명시           |
| 프롬프트 인젝션 가드레일 | 페이지 텍스트를 신뢰 불가 입력으로 취급해 경계 마커로 격리, 위조 마커 제거, 모델 출력은 실행하지 않음                  |
| 무토큰 per-install 인증  | 공유 비밀 없이 설치마다 자격증명을 클라이언트가 생성, 서버는 HMAC 해시만 보관                                          |
| 15 슬롯 등록 정책        | D1 부분 unique 인덱스 + CHECK로 동시 활성 사용자를 1~15명으로 강제                                                     |
| R2 무료 티어 비용 제어   | 스토리지 soft limit·월간 Class A/B 한도를 애플리케이션 레벨에서 사전 차단, 초과 시 오래된 리포트부터 회수              |
| 두 경로의 동일 렌더      | 같은 `report-map` 컴포넌트를 확장 내장 뷰(네트워크 없이 즉시)와 호스팅 뷰어(공유·만료·인증) 양쪽에 사용                |

---

## 아키텍처

```mermaid
flowchart LR
    subgraph BROWSER["QA 리뷰어 브라우저"]
        POPUP["팝업<br/>워크플로 · 리포트"]
        CS["콘텐츠 스크립트<br/>요소 picker"]
        SW["서비스 워커<br/>메시지 · 스크린샷"]
    end

    subgraph CFW["Cloudflare Worker"]
        API["HTTP API<br/>인증 · 업로드 · 공유"]
        AI["Workers AI<br/>+ 결정론적 fallback"]
    end

    D1[("D1<br/>메타 · 회계")]
    R2[("R2<br/>패킷 · 리포트 · 스크린샷")]
    WEB["리포트 맵 뷰어<br/>React SPA"]
    DEV["개발자"]

    POPUP --> CS --> SW --> API
    API --> AI
    API --> D1
    API --> R2
    WEB --> API
    DEV --> WEB
```

---

## 데이터 흐름

```mermaid
sequenceDiagram
    participant P as 팝업 · 확장
    participant C as 콘텐츠 스크립트
    participant W as Worker
    participant V as 리포트 맵 뷰어
    participant D as 개발자

    P->>W: 설치 등록 (HMAC 해시만 저장 · 슬롯 1~15 배정)
    P->>C: 요소 선택 시작 (필요 시점에 주입)
    C-->>P: 요소 스냅샷 + 메모 · 심각도 · 기대/실제 결과
    P->>W: /summarize (캡처 패킷 + 스크린샷 제외 텍스트)
    W-->>P: QaReport (ai · fallback · mixed)
    P->>W: /api/reports (패킷 · 리포트 · 스크린샷 multipart)
    W-->>P: 공유 URL (#token=…)
    P-->>D: URL 전달
    D->>V: URL 열람
    V->>W: bearer shareToken 인증 fetch
    W-->>V: 리포트 + 스크린샷 (private, no-store)
```

설치 해제 시에는 확장 제거 URL이 해제 토큰을 전달해 슬롯을 반환하고, 이후 요청은 전부 거부됩니다.

---

## 기술 스택

| 영역       | 기술                                                               |
| ---------- | ------------------------------------------------------------------ |
| 언어       | TypeScript (strict, `moduleResolution: Bundler`)                   |
| 모노레포   | pnpm workspace + Turborepo                                         |
| 프론트엔드 | React 19, Vite, Tailwind CSS v4                                    |
| 확장       | Chrome Manifest V3 (service worker + programmatic content script)  |
| 백엔드     | Cloudflare Workers, D1 (SQLite), R2, Workers AI                    |
| 테스트     | Vitest                                                             |
| 품질       | ESLint (Airbnb + airbnb-typescript), Prettier, Husky + lint-staged |
| 배포       | Cloudflare (Wrangler), Vercel                                      |

---

## 모노레포 구조

| 패키지                | 역할                                                                                                                                                                                     |
| --------------------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `apps/extension`      | Chrome MV3 확장. content script를 manifest에 선언하지 않고 필요 시점에 `chrome.scripting.executeScript`로 주입하며, `manifest.json`의 `key`로 확장 ID를 고정해 서버 allowlist와 맞춥니다 |
| `apps/api`            | Cloudflare Worker. AI 초안 생성, 설치 인증, 리포트 업로드·공유, R2 비용 제어와 cron 작업을 담당합니다                                                                                    |
| `apps/web`            | React SPA. 호스팅 리포트 맵 뷰어와 등록 해제 라우트                                                                                                                                      |
| `packages/shared`     | 도메인 타입, 정규화·프롬프트·파싱·Markdown·fallback 빌더 등 확장과 서버가 공유하는 계약                                                                                                  |
| `packages/report-map` | 확장 내장 뷰와 호스팅 뷰어가 공유하는 리포트 맵 React UI                                                                                                                                 |

Turborepo 태스크 그래프는 `build`·`test`·`typecheck`가 `^build`에 의존하도록 구성해, 공유 패키지가 항상 먼저 빌드됩니다.

---

## HTTP API

| 메서드 | 경로                          | 인증                           | 설명                                                                     |
| ------ | ----------------------------- | ------------------------------ | ------------------------------------------------------------------------ |
| `POST` | `/summarize`                  | install HMAC + nonce           | 캡처 패킷 → AI/fallback 리포트. AI 실패 시에도 `200 { report, warning }` |
| `POST` | `/api/installs`               | 확장 ID allowlist + rate limit | 설치 등록, 슬롯 배정. `409 capacity_full` / `429 rate_limited`           |
| `POST` | `/api/installs/revoke`        | 해제 토큰 HMAC                 | 멱등 해제, 슬롯 반환                                                     |
| `POST` | `/api/reports`                | install HMAC + nonce           | multipart 업로드 → D1 메타 + R2 객체, 공유 URL 반환                      |
| `GET`  | `/api/reports/:id`            | bearer shareToken              | 리포트 페이로드                                                          |
| `GET`  | `/api/reports/:id/screenshot` | bearer shareToken              | 원본 이미지 (`private, no-store`)                                        |

오류 응답 봉투는 `{ error, message }`로 통일했고, 시계 오차 5분·nonce TTL 10분을 적용합니다.

---

## 데이터 모델

**D1** — 등록/이름 레지스트리(`installs`, 슬롯 1~15 CHECK + 부분 unique 인덱스), rate-limit 카운터, 재전송 방지 nonce, 공유 리포트 메타(`reports`), 그리고 R2 회계용 테이블 5종(객체 원장·사용량 게이지·월간 연산 카운터·보상 큐·적용 fence)과 backfill 커서로 구성됩니다.

**R2** — 리포트 하나당 3개 객체를 둡니다.

```txt
reports/<reportId>/packet.json       캡처 패킷
reports/<reportId>/report.json       AI/Markdown 리포트
reports/<reportId>/screenshot        스크린샷 (PNG/JPEG)
```

쓰기는 screenshot → packet → report 순서라 리포트가 보이면 나머지는 이미 존재합니다. 삭제는 키 부재에 멱등합니다.

---

## 보안 모델

| 항목                    | 구현                                                                                                                                   |
| ----------------------- | -------------------------------------------------------------------------------------------------------------------------------------- |
| 무토큰 per-install 인증 | 설치 자격증명을 클라이언트가 생성하고 서버는 HMAC-SHA-256 해시만 저장. 원본 비밀·토큰·IP는 저장하지 않고 비교는 전부 `timingSafeEqual` |
| pepper 분리             | 공유 토큰 · 설치 비밀 · IP 해싱에 각각 다른 pepper를 사용해 한 값이 다른 용도로 재사용되지 않게 분리                                   |
| 재전송 방지             | nonce를 `INSERT OR IGNORE`로 기록해 중복이면 `409`. TTL 경과분은 가지치기                                                              |
| 등록 rate limit         | IP 해시별 시간당 윈도 카운터. 멱등 재등록에는 소비되지 않음                                                                            |
| capacity 제어           | 활성 슬롯 1~15를 DB 제약으로 강제. 전부 차면 `409 capacity_full`, 해제 시 슬롯 재사용                                                  |
| 업로드 하드닝           | payload 2 MB · 스크린샷 4 MB 캡, 매직바이트 스니핑, 콘텐츠 해시 멱등성, fail-closed 바인딩 가드                                        |
| CORS · 보안 헤더        | origin allowlist를 라우팅 전에 검사(403). 모든 응답에 `no-store`·`nosniff`·`no-referrer`·CSP(`frame-ancestors 'none'`)                 |
| 프롬프트 인젝션 방어    | 페이지 데이터를 경계 마커로 격리하고 위조 마커 제거, 스크린샷은 프롬프트에 보내지 않으며 모델 출력은 실행하지 않음                     |
| 공유 URL 토큰           | 토큰을 query가 아닌 fragment로 전달해 서버 로그·Referer 유출을 줄이고, 뷰어가 즉시 `sessionStorage`로 옮긴 뒤 URL에서 제거             |

세부 위협 모델은 [`docs/security-and-limits.md`](docs/security-and-limits.md) 참고.

---

## R2 비용 제어

단일 테넌트 가정 하에 R2를 무료 티어 안에 유지하는 애플리케이션 레벨 제어입니다.

| 제어                | 동작                                                                                                                              |
| ------------------- | --------------------------------------------------------------------------------------------------------------------------------- |
| 스토리지 soft limit | 한도 근처에서 `put` 이전에 업로드를 거부하고, 오래된 리포트부터 목표치까지 회수                                                   |
| 월간 연산 한도      | Class A(put/delete)·Class B(get/head/list) 카운터를 호출 전에 확인해 초과분 차단                                                  |
| 보상 큐             | R2와 D1 회계가 어긋날 수 있는 지점을 내구성 큐에 적재하고 cron consumer가 지수 백오프로 재처리. `applied` fence로 정확히 1회 적용 |
| 재개 가능 backfill  | 기존 버킷을 walk 해 사용량을 시드하며, 진행 중에는 인증 이후 단계에서 `503`으로 유지보수 모드를 알림                              |
| cron                | 매분 backfill · 톰스톤 purge · 보상 consumer를 `waitUntil`로 격리 실행, 각 작업은 독립적으로 catch-log                            |

상세 스펙은 [`docs/r2-cost-controls-spec.md`](docs/r2-cost-controls-spec.md)에 있습니다.

---

## 테스트 · 코드 품질

Vitest로 단위·통합 테스트를 구성했고, 인증·업로드 게이팅·보상 소비자·backfill 같은 비용/보안 경로는 D1·R2 목을 세워 통합 수준에서 검증합니다. 커밋 훅에서 lint-staged, 푸시 전 `lint → typecheck → test → build`가 전부 통과해야 반영됩니다.

---

## 설계 제약 · 범위

작은 개인 도구로서 다음 제약을 유지합니다.

- 단일 테넌트, 동시 활성 사용자 15명 상한
- 서버는 원본 비밀을 보관하지 않으며 복구 경로도 두지 않음
- AI는 초안 생성 보조일 뿐이라, 실패해도 리포트 형식과 전달 흐름은 동일하게 유지
- 무료 티어 한도를 넘기지 않는 것을 기능보다 우선

---

## 라이선스

코드 열람용으로 공개한 저장소입니다. 라이선스를 부여하지 않았으므로 저작권은 전부 유보됩니다(All rights reserved) — 복제·재배포·2차 저작은 허용되지 않습니다.

직접 배포해 실행하는 것을 전제로 하지 않습니다. Cloudflare Workers AI·D1·R2와 웹 배포가 필요해 구동에 비용이 발생하므로, 동작은 위 [미리보기](#미리보기)로 확인해 주세요.
