## 요약

`docs/agent-team-plan.md` 9절(승인된 9.3 결정)을 구현한다. 같은 역할을 여러 번 띄울 때 사이드바에 같은 제목 줄이
쌓이고, 후속 일까지 새 에이전트가 되던 문제를 고친다.

- **사이드바 묶기(A 고친 판)**: 같은 부모 밑 같은 역할 팀원을 `역할명 ×N` 한 줄로 묶는다. 묶음 안 줄은 역할명 대신
  **요청 ID**를 제목으로, **맡은 일 첫 줄**을 메타로 보인다. 실행 중인 팀원이 없으면 접힌 채 시작한다.
- **역할별 인원 칸 `staffing`**: `"pool"`(기본, 지금 동작) / `"single"`(한 명, 후속 일은 메시지). `single` 역할에
  살아 있는 팀원이 있으면 새 요청은 `role-has-member`로 거절되고, 도구 응답에 그 팀원의 `sessionId`와 안내가 실린다.
- **메시지 경로 정리**: `team_message`가 같은 팀 세션의 에이전트 UUID도 받는다(3회 재현한 `session-unavailable` 제거).
  `team_request_member` 설명에서 "맡기는 일마다 새 요청 ID"를 없애고 후속 일은 `team_message`로 안내한다.
- **프롬프트**: 계획 에이전트(staffing 고르기, 위임 역할이면 하위 역할도 넣기), 리드(후속 일은 메시지로), 팀원(보고 대상
  `Report to:` 줄, `single`이면 같은 세션에서 후속 일을 받는다는 문장).
- 설계 문서 9절과 조사·실험 근거(`docs/qa/team-role-structure/`)를 함께 담는다.

## 바뀐 동작 (file:line)

**스키마·저장**
- `shared/team/model.ts:29` `TeamRoleStaffingSchema`(`pool`·`single`), `:40` `TeamRoleSchema.staffing` optional
- `shared/team/model.ts:44` `roleStaffing()` — 칸이 없으면 `pool`
- `shared/team/model.ts:49` `withoutDefaultStaffing()` — `pool`은 저장하지 않음
- `server/team/store.ts:85, 115, 163` 쓰기·생성·변경 시 `pool` 칸 제거(옛 판 strict 스키마가 파일을 계속 읽을 수 있게)
- `shared/team/model.ts:443` `liveSingleRoleMember()` — `queued·creating·creation-failed·running·blocked·idle`이면 역할을 잡고 있음.
  `failed·missing·archived·removed·cancelled`이면 새로 띄울 수 있음

**도구·서버 동작**
- `server/team/operations.ts:600` `requestMember` 새 요청 분기에서 `single` 검사 → `role-has-member`. 같은 요청 ID 재시도 분기는 그대로
- `shared/team/operations-rpc.ts:17` 오류 코드 `role-has-member`
- `server/team/tools.ts:37-48` 오류 응답에 `sessionId`·`guidance`를 실을 수 있게 함
- `server/team/tools.ts:119` `team_request_member` 새 설명, `:129-134` 거절 시 살아 있는 팀원 `sessionId` + 안내
- `server/team/tools.ts:138-143` `team_message` 설명(에이전트 ID도 받음), `concurrent-limit`일 때 "같은 messageId로 재시도" 안내
- `server/team/tools.ts:58` `team_roster` 역할에 `staffing`
- `server/team/operations.ts:669` `communicate`가 같은 팀 세션의 `agentId`를 세션 ID로 바꿈(자기 자신은 여전히 `invalid-state`)

**프롬프트**
- `server/team/operations.ts:135` 계획 에이전트: staffing 기준, `canDelegate`를 주면 하위 역할도 승인 역할에 넣기
- `server/team/operations.ts:145` 리드: 후속 일은 같은 팀원에게 `team_message`, 새 팀원은 독립 판정·병렬일 때만, 거절 응답의 `sessionId`로 보내기
- `server/team/operations.ts:150-161` 팀원: `Report to:` 줄(리드면 "현재 리드(team_roster의 leader.id)" — 리드 교체 뒤 낡지 않게, 하위 팀원이면 부모 세션 ID와 역할명), `single`이면 한 문장 추가. 이 줄은 서버 공통 문구 블록 안에 넣어 사용자 과제 원문은 그대로 둠

**화면**
- `client/team/sidebar-logic.ts:117` `groupTeamRoleRows()` 표시 전용 묶음(같은 노드 객체를 그대로 담고 트리를 바꾸지 않음), `:144` 실행·끝남 수, `:152` 기본 접힘(실행 중 없으면 접힘, 사용자가 고른 것이 우선), `:94` 묶음 안 줄 제목 = 요청 ID, `:99` 일 첫 줄
- `client/team/sidebar.tsx:97` 묶음 안 줄 메타 = 일 첫 줄, `:150` `TeamRoleGroupHeading`(`역할명 ×N` · 실행 n · 끝남 m)
- `client/nested-sidebar.tsx:1810` 자식 줄을 묶음으로 그림, `:1876` `TeamRoleGroupRows`(메뉴·보관·끌기 없음, 접혔을 때 급한 상태 표시), `:1041` 접기 상태 기억
- `client/team/proposal-overview.tsx:90` 승인 화면 역할 카드에 "한 명만 (후속 일은 메시지로)" 스위치, `:104` 읽기 표시, `:159` 끄면 칸을 지워 `pool`로
- `client/team/management-panel.tsx:83, 376` 팀 설정·대기 역할 상세에 인원 표시
- `client/team/form.ts:17` `RoleForm.staffing`(새 역할은 없음 = `pool`)
- `client/team/strings.ts` 9개 언어: `staffing`, `staffingPool`, `staffingSingle`, `roleGroupRunning`, `roleGroupDone`

## 독립 검증 1차 지적 반영 (2번째 커밋)

검증관 판정(불통과) 4건을 고쳤다. 정책은 설계 문서 9.5 끝 "구현하며 정한 정책"에 적었다.

- **높음 1: failed가 된 single 팀원을 메시지로 되살려 두 명이 실행됨.** 점유자는 역할을 잡은 팀원 중 가장 최근 것이다
  (`shared/team/model.ts:460`). 점유자가 아닌 같은 역할 팀원에게 메시지를 보내면 `role-has-member`로 거절하고 점유자를 안내한다
  (`server/team/operations.ts:652`, `server/team/tools.ts:156-160`). missing에서 돌아온 팀원도 같다. pool 역할은 지금처럼 failed 팀원을 깨운다.
- **높음 2: 리드 교체 뒤 queued single 예약이 막다른 길.** 부모가 바뀌어 다시는 시작할 수 없는 queued 예약은 역할을 잡지 않는다
  (`shared/team/model.ts:446-457`). 새 리드는 새 요청 ID로 다시 맡길 수 있다. 옛 요청 ID 재시도는 기존 규칙대로 `request-conflict`로 둔다
  ("queued 일은 새 부모를 몰래 이어받지 않는다", `tests/team-operations.test.ts`). 이 규칙을 지키면서 막다른 길만 없앴다. 같은 리드일 때는 자리가 나면 큐가 빠지는 것을 테스트로 확인했다.
- **중간 3: 살아 있는 팀원이 2명 이상인 pool 역할을 single로 바꿀 수 있음.** 바꾸는 역할에 점유 팀원이 2명 이상이면 `role-has-member`로 거절한다
  (`server/team/operations.ts:380-382`). 이미 single인 역할은 검사하지 않아, 다른 구성 변경이 막히지 않는다.
- **중간 4: 아직 세션이 없는 점유자에게도 "바로 team_message하라"고 안내함.** 점유자 상태에 따라 안내를 나눈다(`server/team/tools.ts:51-57`).
  running·blocked·idle이면 `sessionId`를 준다. 세션이 없으면 `pendingRequestId`를 주고, queued면 "자리가 나면 스스로 시작", creating·creation-failed면
  "같은 requestId와 과제로 재시도"라고 안내한다. 세션 없는 팀원에게 보낸 `team_message`의 `session-unavailable`에도 같은 안내를 붙인다(`:162-164`).
  도구 설명(`:128`)과 리드 프롬프트(`server/team/operations.ts:145`)에도 `pendingRequestId`를 적었다.
- 테스트: `tests/team-role-structure.test.ts:281, 320, 343, 367, 382`(검증관 `review:` 시나리오를 결함이 없어야 하는 기대값으로 옮김) + 점유 규칙 단위 테스트.

## 독립 검증 재검증 조건 반영 (3번째 커밋)

재검증 결과는 조건부 통과였다. 남은 2건은 리드가 바뀐 뒤 고아가 된 예약 문제였다.

- **① 고아 queued 예약이 누적 한도의 마지막 자리를 차지함.** 부모가 바뀐 queued 예약은 다시는 시작하지 않는다. 그래서 역할 점유와 함께
  누적 한도 계산에서도 뺀다(`shared/team/model.ts` `orphanedReservation`, `server/team/operations.ts` requestMember의 total-limit 검사).
  이 예약에 보낸 `team_message` 안내도 "스스로 시작"에서 "다시는 시작하지 않으니 사용자에게 취소(보관)를 요청하고 새 요청 ID로"로 바꿨다.
- **② 리드가 바뀐 뒤 creation-failed 예약에 대한 안내가 막다른 길.** 생성 결과가 불확실해 중복 위험이 있으므로 점유와 누적 한도는 유지한다.
  안내만 실제로 되는 복구로 바꿨다: "요청자가 교체되어 여기서는 재시도할 수 없다. 사용자에게 취소(보관)를 요청한 뒤 새 요청 ID로"
  (`server/team/tools.ts` `memberGuidance`, `shared/team/model.ts` `reservationParentReplaced`). 보관은 SDK와 먼저 맞춰 본 뒤 취소하므로 중복이 생기지 않는다.
  보관 뒤 새 ID 요청이 running이 되는 것까지 테스트한다.
- 테스트: `tests/team-role-structure.test.ts`의 "re-verify ①", "re-verify ②"(검증관 `edge:` 시나리오를 고친 기대값으로). 정책은 설계 9.5 "구현하며 정한 정책"에 적었다.

## 테스트

먼저 실패하게 쓴 테스트(구현 전 `liveSingleRoleMember` export 없음으로 실패 확인):
- `tests/team-role-structure.test.ts` — 칸 없는 역할 = `pool`, 허용 값 검사 / 살아 있는 상태별 `single` 점유 / **칸 없는 옛 팀 파일이 그대로 읽히고 `pool`, `pool` 저장 시 칸을 쓰지 않음** / `single` 재요청 거절 + 도구 응답 `sessionId`·`guidance` / **같은 요청 ID 재시도는 그대로 허용** / `pool`은 지금처럼 여러 명 / 보관한 `single` 팀원 뒤 새 요청 허용 / 에이전트 UUID로 보낸 메시지 전달(리드→팀원, 팀원→리드, 도구 경유) / 도구 설명·roster `staffing` / 계획·리드·팀원 프롬프트 문장과 `Report to:`
- `tests/client-team-role-group.test.ts` — 같은 부모 밑 같은 역할 묶기(첫 팀원 자리, 노드 동일성·트리 불변, 부모별 키) / 실행·끝남 수와 기본 접힘 / 묶음 안 줄 제목 = 요청 ID / 메타 = 일 첫 줄 / 묶음 머리 `역할명 ×N` / 승인 카드 인원 표시·스위치 / 새 역할 기본값과 저장 왕복
- `tests/team-management-ui.test.ts` — 대기 역할 상세의 인원 표시(모듈 스텁에 `roleStaffing` 추가)

```
$ npm run typecheck        # atrium + toolbox
exit 0
$ npm run typecheck:tests  # atrium + toolbox tests
exit 0
$ npm test
test:atrium   ℹ tests 1086  ℹ pass 1086  ℹ fail 0
test:toolbox  ℹ tests 307   ℹ pass 307   ℹ fail 0
```

## 재현 절차 (개발판 플러그인으로 시험 팀)

`docs/qa/team-role-structure/02-experiments.md` "개발판 및 격리" 절과 `RELEASING.md` 120행 이후 격리 데몬 절차를 따른다.
설치된 사용자 플러그인과 실사용 데몬은 건드리지 않는다.

1. 이 브랜치 체크아웃에서 `npm ci`.
2. 임시 `PASEO_HOME`과 빈 로컬 포트로 격리 데몬을 띄우고(`features.webUi.enabled`, **`daemon.mcp.injectIntoAgents: true`** —
   `RELEASING.md` 격리 예시의 `false` 그대로면 계획 에이전트에 팀 도구가 없어 제안이 저장되지 않는다), 이 체크아웃의 절대 경로를
   `PASEO_HOME="$DIR" "$PASEO" plugin install "$PWD" --host "127.0.0.1:$PORT"`로 설치한다. `plugin ls`와 로그에서 running·Plugin ready 확인.
3. 격리 웹 UI에서 시험 저장소 `atrium-team-smoke-fixture`로 팀을 만든다. 목표는 실험과 같은 과제
   "독립 검증 3건(①②③) + ① 담당에게 후속 일 1건(④)".
4. 확인할 것
   - 계획 에이전트 제안에서 독립 검증 역할이 `pool`, 맥락을 잇는 역할이 `single`로 오는지. 승인 화면 역할 카드를 펼쳐 "한 명만 (후속 일은 메시지로)" 스위치를 켜고 끌 수 있는지.
   - 검증 3건이 끝나면 사이드바 리드 밑에 `검증 역할 ×3` 한 줄(접힌 채, 끝남 3). 펼치면 줄 제목이 요청 ID, 아래에 맡은 일 첫 줄.
   - ④ 후속 일이 새 팀원이 아니라 ① 세션으로 `team_message` 전달되는지(`list_agents`로 에이전트 수 확인). 리드가 에이전트 UUID로 보내도 실패하지 않는지.
   - `single` 역할을 두 번 요청하면 도구 응답이 `role-has-member` + `sessionId`인지.
5. 끝나면 시험 팀을 닫고 `paseo daemon stop --home "$DIR"`로 격리 데몬만 멈춘다.

## 남은 위험·하지 않은 것

- 실제 데몬·브라우저에서 위 재현 절차는 **아직 돌리지 않았다**(단위·화면 테스트만). 화면 배치는 검증관 확인이 필요하다.
- `creation-failed`는 9.5 표에 없어서 "역할을 잡고 있음"으로 정했다. 같은 요청 ID로 재시도되는 예약이라 새로 띄우면 중복이 될 수 있기 때문이다.
- 묶음 키는 "모두 접기/펼치기" 대상(부모 줄 목록)에 들어가지 않는다. 묶음 안 팀원 줄의 끌기 순서 바꾸기는 시험하지 않았다.
- 9.6의 동시 한도 1 재현, 반장 실패, 리드 교체 뒤 `single` 거절 시험은 이번 범위 밖(문서 9.6에 남김).
- 릴리스 노트에 적을 것: **역할 하나라도 `single`을 쓰면, 옛 판 플러그인으로 되돌렸을 때 그 팀만이 아니라 팀 파일 전체(같은 호스트의 모든 팀)를 읽지 못한다**(strict 스키마라 저장소 전체가 `storage-corrupt`). `pool`만 쓰면 파일에 칸을 쓰지 않아 영향 없음.
- 부모가 바뀌어 시작할 수 없게 된 queued 예약은 사용자가 취소할 때까지 queued로 남는다(실행되지는 않음).

🤖 Generated with [Claude Code](https://claude.com/claude-code)
