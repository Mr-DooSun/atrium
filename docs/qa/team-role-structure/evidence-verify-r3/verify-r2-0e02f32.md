## PR #105 독립 재검증 — 조건부 (0e02f32)

1차 지적 4건은 당시의 재현 조건에서 해소됐다. 옛 요청 ID를 새 리드가 사용하면 `request-conflict`를 반환하는 정책은 수용할 만하다. 요청 ID에 연결된 업무와 요청자를 보존하며, 원 리드의 일을 새 리드가 명시적으로 새 ID로 맡길 수 있기 때문이다. 다만 새 ID로도 진행할 수 없는 두 경우에서 도구가 실제 가능한 복구 절차를 안내해야 한다. 실제 데몬·브라우저 검증은 리드 지시에 따라 대기 중이다.

| 독립 실행 | 결과 |
|---|---|
| 지정 체크아웃 `npm test` | 종료 0. Atrium 1,084/1,084, Toolbox 307/307 |
| `npm run typecheck`, `npm run typecheck:tests` | 각각 종료 0. 두 패키지 모두 통과 |
| 1차 재현 파일 그대로 10건 | 6 통과, 4 실패. 실패한 4건은 이전 결함이 계속 발생할 것을 기대했던 단언이다. 아래에서 수정 동작을 끝까지 다시 검증했다. |
| 같은 10개 시나리오에 새 기대값 적용 + 추가 경계 4건 | 14/14. 경계 사례는 아래 남은 문제의 **실제값**도 단언한다. |

### 수정 대조

| 항목 | 판정 |
|---|---|
| failed인 A를 B로 교체한 뒤 A에 메시지 전송 | **재현함.** role-has-member, running 1명. A가 missing 뒤 idle로 돌아와도 B가 우선. B를 보관하면 다시 A가 점유하고 A에게 전송 성공. 반대로 pool 역할 A는 B가 running이어도 failed에서 깨울 수 있음. `shared/team/model.ts:455,463`, `server/team/operations.ts:654` |
| queued single을 만든 리드 교체 | **재현함.** 동시 한도 1에서 기존 작업을 idle로 돌리면 고아 예약이 queued인 채 새 ID는 running. 옛 ID의 재요청은 request-conflict, 원 예약의 retry는 parent-unavailable. 동시 슬롯을 점유하지 않음. 누적 한도는 아래 참조. `shared/team/model.ts:378,446`, `server/team/operations.ts:398,590,605` |
| 점유자가 2명인 pool을 single로 전환 | **재현함.** role-has-member로 실패하고 저장된 구성은 pool 유지. 기본 테스트에서는 한 명 보관 뒤 전환 성공까지 확인. `server/team/operations.ts:378`, `tests/team-role-structure.test.ts:367` |
| 아직 세션이 없는 점유자에 대한 응답 | **재현함.** 원 리드가 유효하면 queued·creation-failed에 pendingRequestId가 반환된다. creation-failed는 원래 요청으로 복구 가능. 일반 queued는 자리가 비면 실행됨. 리드가 바뀐 경우의 안내는 아래 참조. `server/team/tools.ts:51,143,164` |
| 나머지 1차 경로 | **재현함.** failed 반장에게 하위 보고 성공·missing이면 거절, 옛 판의 single 파일 전체 storage-corrupt, 다른 팀 UUID 거절·전송 0건, 한도 해소 후 같은 messageId 성공, removed 레코드 후 새 요청 성공, 새 리드가 이미 떠 있는 담당자에게 메시지 전송 성공. removed는 저장 레코드를 주입한 단위 시험이다. |

### 남은 문제와 통과 조건

1. **중간 · 고아 queued 예약이 누적 한도의 마지막 자리를 차지하고, 기다리라는 안내가 복구를 지연시킨다 — 재현함.** 동시 한도 1, 누적 한도 2에서 pool A 실행 → single B 대기 → 리드 교체 → A idle → resume → 새 리드가 새 ID C로 재배정. 실제로는 total-limit다. B에 team_message를 보내면 session-unavailable과 함께 자리가 나면 스스로 시작한다고 안내한다. B의 옛 ID로 재요청하면 request-conflict다. 사용자가 B를 취소한 뒤 같은 C 요청을 하면 running이 된다. 원인은 모든 queued를 누적 예약 수에 더하는 검사와, 부모 유효성을 확인하지 않는 메시지 안내다. `server/team/operations.ts:398,610`, `server/team/tools.ts:54,164`. **통과 조건:** 시작 불가능한 예약을 누적 예약 수에서 제외하거나, 이 정책을 유지한다면 한도 오류와 옛 예약에 대한 메시지에서 사용자 취소 후 새 ID 재배정을 안내하고 설계에도 이 예외를 명시할 것.

2. **중간 · creation-failed 예약의 요청자가 교체되면 새 리드에게 실행 불가능한 재시도를 안내한다 — 재현함.** single A 생성에서 SDK 오류를 주입하고 실제 세션이 없음을 확인 → 리드 교체·resume → 새 리드가 새 ID B 요청. role-has-member와 pendingRequestId A, 같은 ID와 과제로 다시 요청하라는 안내가 온다. 지시대로 하면 request-conflict, 세션 retry는 parent-unavailable다. 사용자 측에서 A 보관으로 불확실한 생성을 대조·취소한 뒤 B 요청은 성공한다. `shared/team/model.ts:440,446`, `server/team/operations.ts:408,413,590`, `server/team/tools.ts:55,143`. **통과 조건:** 불확실한 생성을 계속 예약해도 좋다. 현재 요청자가 실제로 수행할 수 있는 복구 절차를 반환해야 한다. 단순히 점유를 풀면 SDK에서 이미 생성된 세션과 중복될 수 있다(**추정**, 이번 fixture에서는 실제 세션 없음).

### 재현 자료

```sh
cd /tmp/atrium-pr105-r2.v0zNJx
# 이전 실제값을 고정했던 원본. 수정된 네 사례에서 단언 실패가 예상된다.
node --import tsx --test --test-name-pattern='review:' tests/review.test.ts
# 수정된 기대값 10건과 추가 경계 사례 4건
node --import tsx --test --test-name-pattern='review:|edge:' tests/review-r2.test.ts
# 미해결 두 경로만
node --import tsx --test --test-name-pattern="edge: orphan|edge: replaced leader" tests/review-r2.test.ts
```

별도 사본의 SDK fixture와 실제 operations·store·도구를 사용했다. 실행 로그는 같은 디렉터리의 `raw.log`와 `r2.log`에 있다. 지정 체크아웃에서 실행한 세 검사 로그는 `/tmp/atrium-pr105-r2-{0,1,2}.log`에 있다. 시험 팀·서비스·잔여 백그라운드 명령은 없다.
