# R2 Cost Controls — 프로덕션 활성화 가이드

**상태:** 기능 코드 머지 완료 + 배선 갭 2건 해소 완료 (223 tests pass / typecheck 0 / lint 0).

**갭 해소 (2026-06-04):**

- **Gap-2** — `42b073e fix(r2): Gap-2 — seed backfill_state pending row + isBackfillInProgress covers pending`: migration `0003`이 `backfill_state` `status='pending'` row를 seed하고, `isBackfillInProgress`가 `status IN ('running','pending')`로 확장됨 → migration apply 즉시 503 maintenance 진입.
- **Gap-1** — `d1c951d feat(r2): Gap-1 — wire runBackfill into scheduled() via guarded waitUntil`: `scheduled()`가 매 cron tick마다 `runBackfill` 실행(`done`이면 즉시 self-return), `REPORTS_BUCKET` 가드 + `waitUntil`로 실패 격리.

이 문서는 (1) 해소된 배선 갭의 배경, (2) 안전한 활성화 순서를 기록한다. 아래 §1~§3은 갭의 원래 배경 설명으로 보존(historical), 실제 해소 내용은 위 요약 참조.

대상 환경 (단일 = 프로덕션):

- Worker: `qa-assistant`
- D1: `qa-assistant` (`database_id`는 로컬 `wrangler.toml`에 둔다)
- R2 bucket: `qa-assistant-reports` (기존 리포트 객체 다수 적재됨 — 사용 이력 존재)

---

## 1. 핵심 위험 — 게이트는 always-on, 카운터는 0에서 시작

- 업로드/읽기 게이트는 **기능 플래그 없이 always-on**이다. `handleCreateReport`가 `reserveStorage`/`reserveClassA`를 무조건 호출한다 (`apps/api/src/index.ts:976` 부근).
- 저장량 회계는 D1 `r2_storage_usage.used_bytes`로 추적한다. migration `0003`은 이 카운터를 **0으로 생성**한다.
- 실제 버킷에는 이미 GB 단위 데이터가 있다. 따라서 배포 직후 시스템은 "0 byte 사용 중"으로 착각하고 soft limit(8 GiB) 판정·cleanup 타이밍이 전부 틀어진다 → 비용 통제 무력화.

이 위험을 막는 유일한 내장 장치는 **backfill 중 503 maintenance** (`isBackfillInProgress` → upload/read 503)인데, 아래 Gap-2 때문에 기본 상태에서 동작하지 않는다.

---

## 2. 배선 갭 2건 (배포 전 필수 해소)

### Gap-1 — `runBackfill` 트리거 미배선

- `runBackfill`(`apps/api/src/r2-cost/backfill.ts:90`)은 완성·테스트되어 있다. 동작: `backfill_state` seed → status=`running`(503 ON) → 버킷 페이지 walk(resumable) → D1 `SUM(size_bytes)` 검증 → `r2_storage_usage.used_bytes` 실측 기록 → status=`done`(503 OFF).
- 그러나 **어떤 HTTP 라우트에도, `scheduled()`에도 호출 배선이 없다**. `apps/api/src/index.ts`에는 `isBackfillInProgress`(503 가드)만 연결돼 있고 `runBackfill` 호출처가 없다.
- 결과: 배포해도 backfill을 실행할 진입점 자체가 없다 → 카운터가 영원히 0.

### Gap-2 — `backfill_state` seed 누락 → 배포 즉시 게이트 오작동

- migration `0003`은 `backfill_state` 테이블만 생성하고 **seed row를 INSERT 하지 않는다** (`apps/api/migrations/0003_r2_cost_controls.sql:56` 부근, `status TEXT NOT NULL DEFAULT 'pending'`).
- `isBackfillInProgress`는 `SELECT status FROM backfill_state WHERE id = 1 AND status = 'running'`로 판정한다. 빈 테이블 → row 없음 → `false` → 503 안 걸림.
- 결과: migration+배포 직후 maintenance 보호 없이 **always-on 게이트가 counter=0으로 즉시 활성**.

추가 주의: `isBackfillInProgress`는 `status='running'`에만 503을 건다. `'pending'`은 503을 걸지 않으므로, 단순히 `'pending'` row를 seed하는 것만으로는 보호되지 않는다. 보호하려면 `'running'`으로 seed하거나 가드를 `'pending'`까지 확장해야 한다.

---

## 3. 필요한 후속 작업 (구현 = sonnet 서브 + opus 리뷰)

다음 두 변경을 합치면 안전 배포가 가능해진다.

### 3-A. 배포 시작 시점부터 maintenance 503 보장

다음 중 하나:

- **(권장) 운영 절차로 seed**: migration 적용 직후, backfill 시작 전 수동으로 `INSERT INTO backfill_state (id, status, ...) VALUES (1, 'running', ...)` 실행. 코드 변경 없음.
- 또는 migration이 `status='running'` row를 seed (단, 이후 모든 배포/재적용 환경에서 항상 503로 시작하게 되므로 backfill 완료(`done`) 전제와 묶어 관리).
- 또는 `isBackfillInProgress`를 `status IN ('running','pending')`로 확장 + migration이 `'pending'` seed.

### 3-B. `runBackfill` 트리거 배선

**미결정 (운영자 선택).** 후보:

- **scheduled 자동 실행**: `scheduled()`에서 `status != 'done'`이면 `runCompensationConsumer`/`purgeTombstones`보다 **먼저** `runBackfill(env.DB, env.REPORTS_BUCKET, cfg)` 실행. resumable이므로 cron tick마다 이어서 진행, `done` 시 자동 종료 + 503 해제. self-driving, 운영자 수동개입 0. 단점: cron 주기만큼 지연.
- **가드된 admin 라우트**: `POST /admin/r2-backfill` (토큰 auth) → 운영자가 직접 1회 호출, 큰 버킷이면 `done`까지 재호출. 즉시 제어. 단점: 인증 라우트 추가 + 수동 호출.

> Worker 실행 한도(CPU/subrequest) 때문에 대용량 버킷은 1회 호출로 완주하지 못할 수 있으나, `runBackfill`은 cursor 체크포인트로 **resumable**이라 재호출/다음 tick에서 이어진다.

---

## 4. 안전한 프로덕션 활성화 순서 (후속 작업 완료 후)

1. migration `0003`을 원격 D1에 적용: `wrangler d1 migrations apply qa-assistant --remote`
2. `backfill_state`를 `status='running'`으로 보장 (§3-A) → 이 순간부터 upload/read 503 maintenance 진입.
3. Worker 배포: `wrangler deploy` (게이트 코드는 503 뒤에서 dark 상태).
4. backfill 실행 (§3-B 트리거) → 버킷 전수 walk → 검증 통과 시 `used_bytes` 실측 기록 + `status='done'`.
5. `done` 확인 → 503 해제 → 게이트가 **올바른 실측 카운터**로 정상 활성.
6. Cron 트리거(`scheduled`) 동작 확인: compensation consumer + tombstone purge.

검증 포인트:

- backfill 완료 후 `r2_storage_usage.used_bytes`가 버킷 실제 용량과 일치하는지.
- `r2_backfill_mismatch` 이벤트가 로그에 없는지 (있으면 walk_sum ≠ D1 SUM → used_bytes 미기록, 재실행 필요).
- orphan key(리포트 매핑 안 되는 객체)에 대해 `reconcile_usage` 보상 잡이 큐잉됐는지.

---

## 5. 환경변수 (wrangler.toml 현재값)

| 변수                              | 값         | 의미                           |
| --------------------------------- | ---------- | ------------------------------ |
| `R2_STORAGE_SOFT_LIMIT_BYTES`     | 8589934592 | 8 GiB soft limit               |
| `R2_STORAGE_CLEAN_TARGET_BYTES`   | 8053063680 | cleanup 목표(약 7.5 GiB)       |
| `R2_CLASS_A_MONTHLY_LIMIT`        | 900000     | Class A(put/delete) 월 상한    |
| `R2_CLASS_B_MONTHLY_LIMIT`        | 9000000    | Class B(get/head/list) 월 상한 |
| `R2_CLEANUP_BATCH_REPORTS`        | 3          | cleanup 1회 처리 리포트 수     |
| `R2_RESERVATION_RETRY_MAX`        | 1          | 예약 재시도 횟수               |
| `R2_CLAIM_TTL_SECONDS`            | 300        | cleanup claim TTL              |
| `R2_COMPENSATION_RUNNING_TTL_SEC` | 300        | 보상 잡 running TTL            |
| `R2_COMPENSATION_MAX_ATTEMPTS`    | 10         | 보상 잡 최대 시도              |
| `R2_TOMBSTONE_RETENTION_DAYS`     | 30         | tombstone 보존일               |
| `BILLING_PERIOD_START_DAY`        | 1          | 청구 주기 시작일               |

---

## 6. 알려진 수용 한계 (스펙 결정 D-1~D-7, 비차단)

상세는 `docs/r2-cost-controls-spec.md` 참조. 요약:

- `rebuild_from_r2` 재구축 TOCTOU — 단일 Cron + 잡 claim lock + quiesce runbook으로 완화 (문서화된 한계).
- put~finalize 사이 catch 불가한 isolate 사망 시 reserved 누수 → rollback rebuild로만 복구.
- reconcile = alert-only (자동 보정 아님), cleanup = inline-only, 청구주기 = 캘린더월, pinned 리포트 무시, 단일 테넌트.

후속 Minor (비차단): aggregate-subtract no-op 텔레메트리(m-2), config 명명 `_FREE/_PAID` vs `_BATCH_REPORTS`(m-4), reconcile Class B >1000객체 과소예약.

---

## 7. 체크리스트 (배포 담당자용)

- [x] §3-B 트리거 배선 구현 + 리뷰 + 머지 — `scheduled()` 자동 실행 채택 (`d1c951d`)
- [x] §3-A maintenance seed 절차/코드 확정 — migration `pending` seed + `isBackfillInProgress` pending 커버 (`42b073e`)
- [ ] 스테이징 부재 인지 — 프로덕션이 곧 첫 실행 환경
- [ ] backfill 실행 시 사용자向 503 maintenance window 발생 — 일정 공지
- [ ] migration apply → deploy → (cron tick) backfill → done → 503 해제 순서 준수 (§4). seed는 migration이 자동 수행하므로 수동 seed 단계 불필요
- [ ] backfill 완료 후 used_bytes 실측 일치 검증

> **배선 해소 후 활성화 흐름 변화:** §4의 "2. seed running" 수동 단계는 더 이상 필요 없다. migration이 `pending` row를 seed → migration apply 즉시 503 ON. deploy 후 첫 cron tick에서 `scheduled()`가 `runBackfill`을 실행, `pending → running → done` 전이 후 503 자동 해제. 운영자 수동 개입 0 (단, 대용량 버킷은 여러 cron tick에 걸쳐 resumable 진행).
