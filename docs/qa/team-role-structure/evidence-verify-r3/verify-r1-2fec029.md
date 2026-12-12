## 독립 검증 결과 — 불통과 (2fec029)

기준은 d5afeed..2fec029와 설계 9.3·9.5·9.6이다. 기본 테스트는 전부 통과했으나, 실패 복구와 리드 교체에서 single의 동작이 깨진다. 아래의 ‘재현함’은 명시한 단위·저장소·컴포넌트 환경에서 직접 실행했다는 뜻이다. 실제 데몬과 브라우저 검증은 실행 허가 대기 중이다.

| 직접 실행한 명령 | 결과 |
|---|---|
| npm test | 종료 0. Atrium 1,079/1,079, Toolbox 307/307 |
| npm run typecheck | 종료 0. Atrium과 Toolbox 모두 통과 |
| npm run typecheck:tests | 종료 0. 두 패키지의 테스트 타입 검사 통과 |

### 발견한 문제

**1. 높음 · 실패한 single 팀원과 교체 팀원이 동시에 실행됨 — 재현함.** `shared/team/model.ts:440`, `shared/team/model.ts:450`, `server/team/operations.ts:647`. single 역할 A를 띄우고 SDK 관찰 상태를 failed로 바꾼다. 같은 역할에 새 ID로 B를 띄운 다음 리드가 A에 team_message를 보낸다. 기대값은 B가 점유한 동안 A의 재가동이 거절되고 살아 있는 담당자가 1명인 것이다. 실제값은 전송 saved, A·B 모두 running이다. 반장에게 하위 팀원이 뒤늦게 보고하는 경우에도 쓰이는 경로다.

**2. 높음 · 리드 교체 뒤 queued single 예약 때문에 새 리드가 배정할 수 없음 — 재현함.** `server/team/operations.ts:393`, `:451`, `:585`, `:600`, `:641`. 동시 한도를 1로 둔다. pool 팀원 busy를 실행한 뒤 single 역할 waiting을 요청해 queued로 만든다. 리드를 교체하고 busy를 idle로 바꾼 뒤 resume한다. 기대값은 자리가 비면 waiting이 실행되거나 새 리드가 명시적으로 재배정할 수 있는 것이다. 실제로 waiting은 계속 queued이며 같은 요청 ID는 request-conflict, 새 ID는 role-has-member, 안내받은 waiting에 보내면 session-unavailable, 세션 retry는 parent-unavailable이다. 일반 팀원 도구로 자체 복구되지 않는다. 사용자 측에서 예약을 보관해 취소하는 별도 경로는 있다(`operations.ts:281`).

**3. 중간 · 사용 중인 pool을 single로 변경해도 여러 담당자가 남음 — 재현함.** `server/team/operations.ts:373`, `shared/team/model.ts:446`. 같은 pool 역할 A·B를 실행한 뒤 updateComposition으로 single 전환을 저장한다. 기대값은 한 명만 남은 상태에서 전환을 허용하거나 기존 팀원 처리 정책을 명시하는 것이다. 실제로 saved가 반환되고 두 명 모두 running이며 후속 요청은 배열의 첫 점유자만 가리킨다.

**4. 중간 · 아직 연락할 수 없는 점유자에게 메시지를 보내도록 안내함 — 재현함.** `server/team/tools.ts:47`, `:134`, `server/team/operations.ts:641`. queued이거나 createSession 실패로 creation-failed가 된 single을 새 ID로 재요청한다. 응답은 예약의 sessionId와 즉시 team_message하라는 안내다. agentId가 없는 동안 그대로 보내면 session-unavailable이다. creation-failed 원 요청은 원래 ID와 과제를 재사용하면 실제로 복구된다. 상태에 맞게 실행 대기 또는 원 요청 재시도를 안내해야 한다.

**독립 재현 파일과 실행 명령.** 로컬 파일은 `/tmp/atrium-pr105-review.ZJ6Upd/tests/team-role-structure.test.ts`다. PR 소스 사본에서 실제 operations·store·도구를 사용하고 SDK 관찰/전송만 fixture로 대체했다. 현재 동작을 기록하는 10개 테스트라서 아래 명령의 통과는 결함 재현을 포함한다.

```sh
cd /tmp/atrium-pr105-review.ZJ6Upd
node --import tsx --test --test-name-pattern='review:' tests/team-role-structure.test.ts
# 차단 1, 2만
node --import tsx --test --test-name-pattern='review: failed owner|review: queued owner' tests/team-role-structure.test.ts
```

### 설계 대조 및 나머지 경로

| 항목 | 확인 결과 및 근거 (2fec029) |
|---|---|
| 역할 정의·저장·복제 | **확인함/재현함.** optional pool/single, 누락 시 pool, 저장 시 pool 생략. 새 저장소 인스턴스로 기존 형식 읽기→pool 저장→다시 읽기→single 저장 왕복 통과. 복제는 composition을 복사한다. `shared/team/model.ts:29,40,44,49`, `server/team/store.ts:85,115,163`, `shared/team/lifecycle.ts:72` |
| 옛 판으로 복귀 | **재현함.** d5afeed의 실제 createTeamStore로 single 팀과 일반 팀이 같은 파일에 있는 상태에서 일반 팀을 get해도 storage-corrupt. 파일 전체의 strict 검증이 원인이다. `d5afeed:server/team/store.ts:70`. 9.6의 릴리스 노트 고지는 배포 전 남은 일이다. |
| 새 요청·재시도·종료 | **재현함.** 같은 ID·같은 과제는 중복 생성 없음. pool의 다른 ID는 별도 실행. single의 queued·creating·creation-failed·running·blocked·idle은 점유. failed·missing·archived·removed·cancelled는 점유 해제. 실제 보관 후 새 ID 생성 성공. removed는 삭제 완료 레코드를 fixture에 주입한 뒤 새 요청 성공(실제 삭제 UI는 미실행). `server/team/operations.ts:579,589,600`, `shared/team/model.ts:440`, `server/team/cleanup.ts:416`. creation-failed 처리와 failed 재가동은 위 문제 참고. |
| 도구 응답·동시 한도 | **재현함.** role-has-member에 sessionId·guidance, roster에 staffing. 한도 1에서 idle 대상 메시지는 concurrent-limit와 재시도 안내, 자리가 빈 뒤 같은 messageId 성공. `shared/team/operations-rpc.ts:17`, `server/team/tools.ts:44,48,58,119,130,139,142` |
| 메시지의 팀 경계 | **확인함/재현함.** 현재 팀 sessionEntries에서만 alias를 찾고 같은 팀 레코드로 전달한다. 팀원·리드 UUID 전달 성공. fixture에서 다른 teamId로 계산한 UUID는 session-unavailable이고 어댑터 전송 호출은 0건. 자기 UUID는 invalid-state. `server/team/operations.ts:640,665` |
| 계획·리드·팀원 프롬프트 | **확인함/재현함.** 계획 시 독립·병렬 pool, 연속 작업 single, 위임과 하위 역할 포함 지시. 리드는 후속 메시지와 거절 sessionId 사용. 팀원은 부모 역할·ID 또는 roster의 현재 리드, single 후속 세션 안내를 받는다. `server/team/operations.ts:135,145,150,396`, `server/team/tools.ts:107`. 교체 리드가 이미 실행된 single 담당자의 ID를 받아 메시지 전송에 성공했다. |
| 반장 실패·부재 | **재현함.** 하위 팀원의 보고가 failed 반장을 다시 깨운다. 반장이 missing이면 member-unavailable. 자동으로 리드에게 전달되지는 않는다. `server/team/operations.ts:644`, `shared/team/model.ts:454`. 반장이 single이고 대체 인원이 있으면 문제 1 해당. |
| 승인·관리 화면 | **확인함/컴포넌트 재현함.** 새 역할 기본 pool, 승인 카드의 스위치와 읽기 표시, 해제 시 기본값 복원. 관리·대기 역할 인원 표시와 9개 언어 문구 확인. `client/team/form.ts:17`, `client/team/proposal-overview.tsx:90,104,159`, `client/team/management-panel.tsx:83,376`, `client/team/strings.ts:220,502`. 실제 모델이 독립 역할을 pool로 고르는지는 미검증. |
| 사이드바·보관 | **확인함/컴포넌트 재현함.** 같은 표시 부모·팀·역할의 형제 2개 이상을 역할명 ×N으로 묶고 요청 ID 및 과제 첫 비어 있지 않은 줄을 표시한다. running·blocked·creating과 idle을 각각 실행·끝남으로 세고 사용자의 선택이 없으면 실행 0일 때 접힌다. 원본 트리를 그대로 두며 묶음 머리는 접기만 제공하고 긴급 상태를 표시한다. `client/team/sidebar-logic.ts:94,99,117,144,152`, `client/team/sidebar.tsx:97,150`, `client/nested-sidebar.tsx:1810,1876`. **추정:** 실제 화면에서 보관·삭제 개수와 빈 작업공간 계산은 원본 트리 기준으로 유지된다. 새 묶음과 실제 삭제/드래그를 함께 시험한 브라우저 증거는 아직 없다. |

직접 띄운 데몬·시험 팀은 없다. 위 판정은 2fec029에 한정한다.
