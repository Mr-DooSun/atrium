# 팀 역할 운영 구조: 현황 조사

팀 역할 운영 구조 개선 팀(teamId `gmxj45tw85ked`)의 1단계 산출물이다. 지금 코드가 "같은 역할을 여러 번 띄우는
흐름"을 어떻게 만들고 사이드바에 어떻게 보이는지 정리하고, 선택지 A·B·C·D를 구현할 때 건드릴 곳을 적는다.
코드는 고치지 않았다.

조사 기준(2026-12-12):

- 코드: worktree `/Users/doo/develop/_project/personal/atrium-team-role-structure`, 브랜치
  `feat/team-role-structure`, `origin/main` `d5afeed`. 아래 `file:line`은 모두 이 커밋 기준이다.
- 실제 팀: paseo MCP `list_agents`(cwd `/Users/doo/.paseo/worktrees/29kdz75k/wks-aa1ba60506f846f0`,
  `includeArchived: true`, `limit: 200`, `sinceHours: 720`)로 **읽기만** 했다. Nexus 팀에는 메시지·보관·종료를
  하지 않았고, 그 팀의 저장 파일(`~/.paseo/atrium/team/*.json`)도 읽지 않았다.
- 표시: **확인함** = 코드나 명령 출력에서 직접 읽음. **재현함** = 직접 돌려서 봄. **추정** = 근거에서 추론했지만
  돌려 보지 않음. 이번 조사는 읽기만 했으므로 "재현함"은 없다. 예전 QA 기록을 인용한 것은 "확인함(기록)"으로 적는다.

## 요약

| # | 발견 | 근거 | 표시 |
|---|---|---|---|
| 1 | `team_request_member`는 요청 ID를 **재시도용 중복 방지 키**로만 쓴다. 같은 ID로 다시 부르면 이미 떠 있는 팀원에게 새 일을 보내지 않고 그대로 돌려준다. 일이 다르면 `request-conflict`로 거절한다. 그래서 후속 일은 새 ID, 곧 **새 에이전트**가 된다 | `server/team/tools.ts:111`, `server/team/operations.ts:568-586` | 확인함 |
| 2 | 역할 정의에는 "에이전트 몇 개·다시 쓸지" 칸이 없다. 칸은 `id·name·instructions·ai·permissions{canDelegate, canCreateWorktree}`뿐이고 `strictObject`다 | `shared/team/model.ts:21-34` | 확인함 |
| 3 | 같은 역할의 살아 있는 팀원 수를 제한하는 검사가 없다. `evaluateMemberCreation`은 팀 상태·역할 존재·부모·권한·깊이·누적·동시 한도만 본다 | `shared/team/model.ts:393-417` | 확인함 |
| 4 | 사이드바에서 자기 팀 안의 팀원 줄 제목은 **역할 이름**이다. 띄울 때 Paseo 제목도 역할 이름이라 같은 역할 팀원은 이름이 모두 같다. 요청 ID와 맡은 일은 줄에 나오지 않는다 | `client/team/sidebar-logic.ts:88-93`, `client/team/sidebar.tsx:80-83`, `server/team/operations.ts:385` | 확인함 |
| 5 | 반장형(C)의 뼈대는 이미 있다. `canDelegate` 역할의 팀원이 요청하면 `parentMemberId`가 그 팀원이 되고, Paseo 부모(`paseo.parent-agent-id`)도 그 팀원이 된다. 사이드바와 대시보드 모두 반장 밑에 그린다 | `operations.ts:567,617`, `server/team/sessions.ts:549`, `shared/tree.ts:63`, `client/team/dashboard-logic.ts:22-23` | 확인함 |
| 6 | 결과가 자동으로 올라가는 경로는 없다. 팀원끼리는 `team_message`로만 주고받는다. 팀원 프롬프트는 "팀에 메시지로 알려라"라고만 하고 **누구에게**(부모 세션 ID)는 적지 않는다 | `operations.ts:147-151, 626-658` | 확인함 |
| 7 | 끝난 팀원을 자동으로 정리하는 코드는 없다. 보관은 사용자가 누를 때나 팀을 닫을 때만 한다(설계 결정). idle 팀원은 동시 한도에는 안 세지만 **누적 한도에는 계속 센다** | `server/team/index.ts:142-178`, `server/team/cleanup.ts:387-435`, `shared/team/model.ts:360-368`, `docs/agent-team-requirements.md:44` | 확인함 |
| 8 | Nexus 팀 실제 트리: 리드 1 + 팀원 17(보관 0), 17명 모두 리드 바로 밑. `independent-verifier` 역할만 9개, `code-auditor`·`feature-checker`는 2개씩 | 아래 9절 `list_agents` 출력 | 확인함 |

## 1. 서버 흐름 한눈에

```
사용자 승인 → approve() → 리드 예약·실행               operations.ts:338-360
리드/팀원 도구 호출 → tools.ts scopedTools()            tools.ts:61-139
  team_request_member → operations.requestMember()     operations.ts:561-624
     → evaluateMemberCreation()                        model.ts:393-417
     → members[]에 status "queued"로 저장 → spawnMember() operations.ts:373-422
        → adapter.createSession(parent = 요청한 에이전트)  sessions.ts:531-563
  team_message → operations.communicate() → deliver()  operations.ts:626-658
     → adapter.send(activeTurnBehavior "steer")        sessions.ts:614-628
Paseo 수명 훅(create/turn/permission/archive/close)
  → refreshTeam(admitQueued=true) → 대기열 팀원 들이기   tools.ts:157-180, operations.ts:424-446
팀 닫기 → finalizeTeamClosure() → 잎부터 보관           cleanup.ts:363-435
```

- 저장소: 호스트마다 JSON 파일 하나(`~/.paseo/atrium/team/<sha256(hostId)>.json`). 쓰기는 파일 단위로 직렬화한다.
  **어느 기록 하나라도 스키마에 안 맞으면 저장소 전체가 `storage-corrupt`로 닫힌다**(기록 단위 격리 없음).
  옛 형식은 `migrateRecord`로만 읽어 들인다. `server/team/store.ts:54-57, 34-52, 63-77`. 확인함.
  → 역할 스키마에 칸을 더하는 안(D)은 반드시 optional + 기본값이어야 한다(11절).
- 팀 작업은 팀 ID별로 직렬화된다(`serializeTeamOperation`). `operations.ts:35-43`. 확인함.

## 2. 역할 정의와 팀원 기록

| 칸 | 정의 | 비고 | 표시 |
|---|---|---|---|
| `TeamRole` | `id, name, instructions, ai, permissions` (strict) | 형태·개수·재사용 칸 없음 | 확인함 `model.ts:27-34` |
| `permissions` | `canDelegate, canCreateWorktree` (strict) | 새 역할 기본값은 둘 다 `false` | 확인함 `model.ts:21-24`, `client/team/form.ts:90` |
| `limits` | `concurrentMembers 5, totalMembers 20, delegationDepth 3`, `null` = 무제한 | 팀 전체 한도. 역할별 한도 없음 | 확인함 `model.ts:37-48` |
| `TeamMember` | 세션 칸 + `roleId, parentMemberId, task` | `id`가 곧 요청 ID. `parentMemberId: null` = 리드 | 확인함 `model.ts:140-155`, `operations.ts:618` |
| 세션 칸 | `id, agentId, workspaceId, status, ai, launchTitle, launchPrompt, parentAgentId, pendingMessage …` | `parentAgentId` = 실제로 요청한 에이전트(Paseo 부모) | 확인함 `model.ts:103-118` |
| 팀원 상태 | `queued` + `creating, creation-failed, idle, running, blocked, failed, missing, archived, removed, cancelled` | | 확인함 `model.ts:98-101, 135-137` |

Paseo에 붙는 라벨은 `atrium.team-id`, `atrium.team-session-id`(= 요청 ID), `atrium.team-kind`,
`atrium.team-role-id`이고, `parent`를 주면 Paseo가 `paseo.parent-agent-id`를 붙인다. `sessions.ts:134-137, 549-556`. 확인함.
→ **요청 ID는 이미 라벨로 붙어 있어** 사이드바가 서버를 고치지 않고도 읽을 수 있다(A안 구현 지점).

## 3. `team_request_member`: 설명과 실제 동작

도구 설명(`tools.ts:111`, 확인함):

> "Request an approved role for a task within the authorized software project. Use a new request ID for each unique
> assignment, and reuse it for retries. A request may be queued while the approved concurrency limit is reached."

입력: `requestId, roleId, task, placement(inherit|team|owned|new-worktree)`. `tools.ts:112-115`. 확인함.

`requestMember` 동작(`operations.ts:561-624`, 모두 확인함):

1. 팀이 `active`가 아니거나 계획 에이전트면 거절(:563). 호출자 인증·관측 갱신(:564-565).
2. `parentMemberId` = 리드면 `null`, 팀원이면 **그 팀원의 세션 ID**(:567).
3. **같은 요청 ID가 이미 있으면**(:568-586):
   - 역할·일(`task`) 문자열·부모 에이전트·작업 공간·worktree가 하나라도 다르면 `request-conflict`(:574-577).
   - 모두 같고 상태가 `queued/creating/creation-failed`면 띄우기를 다시 시도(:578-584).
   - 그 밖(`idle`, `running` 등)이면 **아무것도 하지 않고 지금 기록을 돌려준다**(:585). 새 일을 보내지 않는다.
   - 즉 "reuse it for retries"는 *같은 요청*의 재시도일 뿐이다. 후속 일을 같은 에이전트에 맡기는 통로가 아니다.
4. 다른 세션 ID(리드·계획 등)와 겹치면 `request-conflict`(:587).
5. `evaluateMemberCreation`(:589). `concurrent-limit`만은 거절하지 않고 대기열에 넣는다(:590).
6. 누적 한도는 **대기 중 요청까지 더해** 검사한다(:591-593).
7. 팀원 기록을 `queued`로 저장(:616-620), 허용이면 바로 `spawnMember`(:621).
8. 결과로 `{ id, status }`만 돌려준다(`tools.ts:118-121`). 실패하면 `{status, code}`만 돌려주고 다른 정보는 없다(`tools.ts:37-42`).

같은 역할로 이미 살아 있는 팀원이 있는지 보는 검사는 **어디에도 없다**(`model.ts:393-417`, `operations.ts:561-624`). 확인함.

## 4. 반장형(C안)을 지금 코드가 어디까지 지원하는가

| 질문 | 답 | 근거 | 표시 |
|---|---|---|---|
| 팀원이 자기 밑에 띄울 수 있나 | `canDelegate: true` 역할이면 된다. 아니면 `delegation-denied` | `model.ts:403-406` | 확인함 |
| 반장이 어느 역할이든 띄울 수 있나 | 승인된 역할이면 무엇이든 된다(자기와 같은 역할도). 역할별 "누가 누구를 띄울 수 있나" 제한은 없다 | `model.ts:399, 403-407` | 확인함 |
| 깊이 | 리드 0, 반장 1, 반장의 팀원 2. 기본 한도 3이라 들어간다 | `model.ts:335-348, 408-412`, `model.ts:44-48` | 확인함 |
| 사이드바 부모가 반장이 되나 | 된다. `parentAgentId = actor.agentId`(:617) → `createSession`이 `parent`로 넘김(`sessions.ts:549`) → 라벨 `paseo.parent-agent-id` → `computeChatLinks`(`shared/chat/convert.ts:217-224`) → `buildTree`가 같은 프로젝트 안 부모 밑에 둠(`shared/tree.ts:57-87`) | 왼쪽 | 확인함(코드) |
| 대시보드 그래프 | `parentMemberId` 간선으로 반장 밑에 그림. 보관된 조상도 설명용으로 남김 | `client/team/dashboard-logic.ts:16-36` | 확인함 |
| 실제로 돌려 본 기록 | 예전 QA에서 fixture 팀의 designer(`canDelegate: true`) 밑에 reviewer를 띄워 4번째 팀원에 `parentMemberId`가 있음을 확인했다 | `docs/team-experience-qa.md:106`, `tests/fixtures/team-echo-agent.cjs:89` | 확인함(기록) |
| 반장 프롬프트 | `canDelegate`면 "부분을 맡길 수 있다. 크고 독립적일 때만, 작은 일은 직접 하라"가 들어간다. **"반장은 직접 일하지 않는다"는 개념은 없다** | `operations.ts:147-151, 385` | 확인함 |
| 결과가 리드에게 어떻게 올라가나 | 자동 경로 없음. 하위 팀원 → (`team_message`) → 반장 → (`team_message`) → 리드. `deliver`는 관계를 보지 않으므로 하위 팀원이 리드에게 직접 보낼 수도 있다 | `operations.ts:626-658` | 확인함 |
| 하위 팀원이 반장을 아는가 | 프롬프트에 부모 세션 ID가 없다. `team_roster`의 `members[].parentMemberId`로 찾아야 한다 | `operations.ts:147-151`, `tools.ts:54-57` | 확인함 |
| 반장이 결과를 기다리는 동안 | 반장은 띄운 뒤 턴을 끝내면 `idle`이 되어 동시 한도에서 빠진다. 하위 팀원의 메시지가 오면 반장을 다시 깨우는데, 이때 **동시 한도가 차 있으면 `concurrent-limit`로 전달이 실패하고 대기열도 없다** | `model.ts:360-363, 420-431`, `operations.ts:633-635` | 확인함(코드) / 실제 발생은 추정 |
| 반장 보관 | 하위 팀원이 보관 안 된 채 남아 있으면 반장 한 명 보관은 `foreign-descendants`로 막힌다(팀 소속 자손도 같이 보관하지 않음). 잎부터 보관해야 한다. 팀 닫기는 잎부터 알아서 한다 | `server/team/archive.ts:61-74`, `sessions.ts:683-685`, `cleanup.ts:387-435` | 확인함(코드) |
| 계획 에이전트가 반장을 고르나 | "더 쪼갤 만큼 큰 역할에 `canDelegate`" 정도만 안내한다. 반장 역할이라는 형태는 없다 | `operations.ts:135` | 확인함 |

결론: **C안은 권한·부모 관계·트리·깊이 한도까지 이미 된다.** 빠진 것은 (1) 반장의 "직접 일하지 않음·결과 모아 보고"
프롬프트, (2) 하위 팀원에게 보고 대상(부모 세션 ID)을 알려 주는 것, (3) 반장 재기동이 동시 한도에 막히는 경우의
처리, (4) 계획 에이전트가 반장 역할을 제안하도록 하는 안내다. 추정(돌려 보지 않음).

## 5. 동시 실행 한도와 대기열

| 항목 | 동작 | 근거 | 표시 |
|---|---|---|---|
| 동시 한도에 세는 상태 | `creating, creation-failed, running, blocked, missing`. **idle·failed·queued는 안 셈** | `model.ts:359-363` | 확인함 |
| 누적 한도에 세는 상태 | `queued·cancelled`를 뺀 전부. **idle·archived도 셈** | `model.ts:365-368` | 확인함 |
| 새 요청이 동시 한도에 걸리면 | 거절하지 않고 `queued`로 저장 | `operations.ts:589-590, 616-621` | 확인함 |
| 대기열 들이기 | 팀 세션의 수명 훅마다 `refreshTeam(admitQueued=true)` → 저장 순서대로 띄우다가 `concurrent-limit`에서 멈춤 | `tools.ts:157-180`, `operations.ts:435-444` | 확인함 |
| 목록·재연결 갱신 | 대기열을 들이지 않음(`admitQueued=false`) | `server/team/index.ts:179-190` | 확인함 |
| 한도 도달 시 리드에게 알림 | 요구사항은 "대기시키고 팀장에게 알린다"인데, 코드는 요청 결과로 `status: "queued"`를 돌려주는 것뿐이고 따로 알리지 않는다 | `docs/agent-team-requirements.md:41`, `tools.ts:118-121` | 확인함 |
| idle 팀원에게 메시지 | 받는 팀원을 다시 깨우므로 동시 한도를 하나 쓴다. 차 있으면 `concurrent-limit` 오류, **대기열 없음** | `model.ts:419-431`, `operations.ts:633-635` | 확인함 |
| 실행 중인 팀원에게 메시지 | 이미 자리를 쓰고 있으므로 허용. 턴 중이면 `steer`로 끼어든다 | `model.ts:427-428`, `sessions.ts:626` | 확인함 |

→ B안(후속 일은 메시지로)은 "한도가 찼을 때 메시지가 대기 없이 실패"하는 점을 풀어야 한다. C안의 반장 재기동도 같다. 추정.

## 6. 끝난 팀원의 idle·보관 경로

- **자동 정리 없음.** `server/team/` 어디에도 idle 팀원을 시간이나 결과 보고로 보관하는 코드가 없다
  (`grep -rn "setInterval\|setTimeout" server/team/` 출력 없음). 확인함.
- 설계 결정으로 막혀 있다:
  - "팀장이 목표 달성을 보고하고 사용자가 확인한 뒤 팀을 종료한다. 에이전트 idle 상태는 목표 달성을 의미하지 않는다."
    `docs/agent-team-requirements.md:44`. 확인함.
  - "에이전트에 자동으로 보내거나 보관하지 않는다. 동작은 사용자가 누른 것만, 지금 있는 확인 창을 거쳐 한다."
    `docs/agent-team-plan.md:224`. 확인함.
  - `transitionTeam` 주석: "a session becoming idle never completes a team". `shared/team/lifecycle.ts:18`. 확인함.
- 보관 경로는 셋이다(모두 확인함).
  1. 사이드바·패널에서 팀원 한 명 보관: `executeTeamArchive`(kind `member`) → `sessionCommand("archive")` →
     `archiveOne`. 대상이 `idle/failed`여야 한다. `server/team/index.ts:142-178`, `operations.ts:268-286, 683-686`.
  2. 팀 닫기: `command("close")` → `finalizeTeamClosure`가 잎부터 여러 번 돌며 보관. `operations.ts:723-737`, `cleanup.ts:387-435`.
  3. 지금 리드 세션은 팀이 `closing/starting`일 때만 따로 보관할 수 있다. `operations.ts:684-685`.
- 리드·팀원이 스스로 다른 팀원을 보관하는 도구는 없다(리드 도구는 roster·request_member·message·report_completion).
  `tools.ts:107-138`. 확인함.
- Paseo 상태 `closed`(프로세스 종료, 보관 안 됨)는 팀 기록에서 `idle`로 읽힌다. `sessions.ts:324-332`. 확인함.
  Nexus 표의 `closed` 팀원도 팀 기준으로는 idle이다.

## 7. `team_message` 전달 경로

`communicate`(`operations.ts:652-658`) → `deliver`(:626-646) → `adapter.send`(`sessions.ts:614-628`). 모두 확인함.

- 보내는 쪽: 계획 에이전트가 아닌 팀 세션. 받는 쪽이 자기 자신이면 거절(:654).
- 받는 쪽: 같은 팀의 리드·팀원 아무나. **부모·자식 관계를 보지 않는다**(:627-636).
- 받는 팀원이 `idle`이면 `evaluateMemberRun`으로 동시 자리를 확인(:633-635). 리드는 한도와 상관없다(:636).
- 같은 `messageId`·같은 내용이면 재시도로 보고, 내용이 다르면 `request-conflict`(:637-639).
- 보내기 전에 받는 쪽을 `running`으로 예약하고 `pendingMessage`를 둔다(:641-645). 받는 쪽 턴이 끝나야 풀린다(:232-243).
- Paseo로는 `sourceAgentId`·`sourceAgentServerId`를 붙여 보내고 `activeTurnBehavior: "steer"`. 보낸 쪽이 같은 팀
  세션인지 `readParent`로 다시 확인한다. `sessions.ts:614-628, 492-503`.

## 8. 프롬프트

| 대상 | 역할 운영과 관련된 문장 | 근거 | 표시 |
|---|---|---|---|
| 계획 에이전트 | "Size the team to the work … do not add reviewer … QA or verification roles by habit"; "Grant canDelegate to a role whose share may be large enough to split further" | `operations.ts:134-135` | 확인함 |
| 리드 | "Delegate in proportion to the work … handle a small task with one member … A member allowed to delegate may split its own task further" — **후속 일을 기존 팀원에게 메시지로 보내라는 말이 없다** | `operations.ts:142-146` | 확인함 |
| 팀원 | "communicate results to your team using its messaging tools"; `canDelegate`면 위임 안내 한 문장 | `operations.ts:147-151` | 확인함 |
| 공통 틀 | 서버 공통 문장을 `[atrium:team-operations:v1]` 표시로 감싸고 역할·목표·일은 밖에 둔다 | `shared/team/launch-prompt.ts:1-20` | 확인함 |
| 리드 교체 | 새 리드에게 "Inspect the team roster and confirm the remaining work"를 덧붙인다 | `operations.ts:708-709` | 확인함 |

참고: `requestMember`가 처음 저장하는 `launchPrompt`에는 `canDelegate` 문장이 빠지지만(:617), 팀원은 항상 `queued`로
저장되고 `spawnMember`가 실제로 띄울 때 `canDelegate`를 넣어 다시 만든다(:385). 결과는 같다. 확인함.

## 9. Nexus 감사 팀의 실제 트리 (teamId `gmxiz7ra8i63z`)

`list_agents` 출력에서 `atrium.team-*`, `paseo.parent-agent-id`, 상태, 생성 시각만 옮겼다. 확인함.
리드 = `b3ce1410`(제목 "# Nexus 전수 감사 · 버그 수정 팀 (리드 지시서)", running).

| 요청 ID (`team-session-id`) | 역할 ID | Paseo 제목 | 부모 | Paseo 상태 | 생성(UTC) |
|---|---|---|---|---|---|
| `e164ada3-…`(planner) | — | # Nexus 전수 감사 … | 없음 | closed, **보관됨** 12:47:48 | 12:43:00 |
| `15d216d6-…`(leader) | — | # Nexus 전수 감사 … | 없음 | running | 12:47:44 |
| `w1-field-auditor` | field-auditor | 2-A 실태 조사관 | b3ce1410 | closed | 12:48:31 |
| `w1-code-auditor` | code-auditor | 2-B 코드 감사관 | b3ce1410 | closed | 12:48:38 |
| `w1-intake-auditor` | intake-auditor | 2-F 수집·분류·내 차례 코드 감사관 | b3ce1410 | closed | 12:48:44 |
| `w1-feature-checker` | feature-checker | 2-C 전체 기능 점검관 | b3ce1410 | closed | 12:48:52 |
| `w1-e2e-tracer` | e2e-tracer | 2-G 끝까지 실주행 추적관 | b3ce1410 | closed | 12:49:02 |
| `w2-audit-challenger` | audit-challenger | 2-H 감사 결과 반박 검토관 | b3ce1410 | idle | 12:58:06 |
| `w1-feature-checker-2` | feature-checker | 2-C 전체 기능 점검관 | b3ce1410 | closed | 12:59:12 |
| `w2-code-auditor-gaps` | code-auditor | 2-B 코드 감사관 | b3ce1410 | closed | 13:32:31 |
| `w4-verify-pr71` | independent-verifier | 2-E 독립 검증관 (PR별 …) | b3ce1410 | idle | 13:37:41 |
| `w4-verify-pr72` | independent-verifier | 〃 | b3ce1410 | idle | 13:39:17 |
| `w4-verify-pr73` | independent-verifier | 〃 | b3ce1410 | idle | 13:45:47 |
| `w4-verify-pr74` | independent-verifier | 〃 | b3ce1410 | idle | 13:49:37 |
| `w4-verify-pr75` | independent-verifier | 〃 | b3ce1410 | closed | 13:55:51 |
| `w4-reverify-pr72` | independent-verifier | 〃 | b3ce1410 | idle | 13:59:26 |
| `w4-reverify-pr71` | independent-verifier | 〃 | b3ce1410 | idle | 14:00:04 |
| `w4-verify-pr77` | independent-verifier | 〃 | b3ce1410 | idle | 14:04:21 |
| `w4-reverify-pr73` | independent-verifier | 〃 | b3ce1410 | running | 14:04:54 |

세어 보면(확인함):

- 팀원 17명, **모두 부모 = 리드**, 보관된 팀원 0명. 깊이 2 이상 없음(위임 미사용).
- `independent-verifier` 9명(13:37~14:04, 27분 동안), `code-auditor` 2명, `feature-checker` 2명, 나머지 4개 역할은 1명씩.
- 제목이 역할 이름과 같아 `2-E 독립 검증관 (PR별 증상 재현·해소 확인)`이 9줄 똑같이 나온다. 요청 ID(`w4-verify-pr71` 등)는
  라벨에만 있다.
- 조회 시점(목록의 마지막 `updatedAt` 15:09)에 실행 중인 팀원은 1명(`w4-reverify-pr73`)이고 나머지 16명은 Paseo 상태
  `idle` 8 + `closed` 8이다. 팀 기준으로는 모두 idle(6절)이고 `requiresAttention: finished`인 줄이 15개다.

추정:

- `w4-verify-pr76`은 이 cwd 목록에 없다. 요청하지 않았거나 다른 작업 공간(새 worktree 배치)에서 돌았을 수 있다. 다른 cwd는
  조회하지 않았다.
- 누적 한도가 기본값(20)이면 이 팀은 17/20을 써서 새 팀원을 3명만 더 띄울 수 있다(`model.ts:365-368`). 이 팀의 실제
  `limits`는 저장 파일을 읽지 않았으므로 모른다.
- 9명은 모두 리드가 직접 띄웠다. 2-E 역할이 `canDelegate: false`였다는 것은 리드 지시서에 적힌 내용이고, 이 조사에서는
  직접 확인하지 않았다(부모가 모두 리드라는 사실과는 맞다).

## 10. 사이드바 트리 흐름

| 단계 | 하는 일 | 근거 | 표시 |
|---|---|---|---|
| 부모 링크 | 라벨 `paseo.parent-agent-id`만 따른다 | `shared/chat/convert.ts:211-248` | 확인함 |
| 트리 | "깊이는 부모 관계뿐". 같은 프로젝트 안의 부모 밑에 두고 순환은 끊는다. 작업 공간은 줄의 속성이고 단계가 아니다 | `shared/tree.ts:1-6, 46-88` | 확인함 |
| 팀 묶음 | 팀 기록이 가진 에이전트가 뿌리인 하위 트리를 통째로 프로젝트의 팀 묶음으로 옮긴다. 실제 부모 관계는 바꾸지 않는다 | `shared/team/view.ts:109-143`, `client/nested-sidebar.tsx:442-455` | 확인함 |
| 리드 줄 합치기 | 리드 줄이 보이면 리드 줄이 팀 머리를 대신하고, 리드 밑이 아닌 다른 팀 뿌리도 리드 밑에 "표시용으로만" 붙인다 | `client/team/sidebar-logic.ts:95-110`, `client/nested-sidebar.tsx:472-490, 1536-1547, 1786` | 확인함 |
| 리드가 없을 때 | 팀 이름 머리 줄 + 뿌리들 | `client/nested-sidebar.tsx:1548-1565` | 확인함 |
| 시작 전·대기 역할 | 팀원이 하나도 없거나 대기 요청이 있는 역할을 시계 아이콘 줄로 보인다 | `shared/team/view.ts:25-33`, `client/team/sidebar.tsx:178-197`, `client/nested-sidebar.tsx:1811-1815` | 확인함 |
| 팀원 줄 제목 | 자기 팀 안에서는 **역할 이름**(`roleTitle` → `view.role.name`). 사용자가 이름을 바꿨을 때만 그 이름을 메타 줄에 덧붙인다 | `client/team/sidebar-logic.ts:86-93`, `client/team/sidebar.tsx:80-88`, `client/nested-sidebar.tsx:2486-2490` | 확인함 |
| 메타 줄 | 자기 팀 안: 바꾼 이름 + 주의가 필요한 상태만. idle·running은 점으로만 | `client/team/sidebar.tsx:77-100` | 확인함 |
| 숨김 | 보이지 않는 옛 팀 세션·빈 팀 작업 공간만 숨기고, 부모 관계는 바꾸지 않는다 | `client/team/sidebar-logic.ts:19-74` | 확인함 |
| 보관된 팀원 | 트리에 없다(`indexTeamViews`가 archived·removed를 뺌) | `shared/team/view.ts:77-81` | 확인함 |

→ 같은 역할 팀원 9명은 **리드 밑에 같은 제목으로 9줄**이 나온다. 요청 ID(`view.session.id`)와 `member.task`는
`TeamAgentView`에 이미 있지만 줄에는 그리지 않는다. 화면은 직접 보지 않았다. 추정(코드로 판단).

## 11. `docs/agent-team-plan.md`와 요구사항 문서의 관련 결정

이 문서(5a)는 예전 제3자 플러그인 `paseo-agent-team`을 기준으로 썼다. 지금 `server/team/`은 그 뒤에 만든 Atrium 내장
팀이다. 그래도 트리 원칙과 자동 동작 금지 결정은 그대로 이어진다(10절 코드와 맞음). 확인함.

| 결정 | 인용 | 이번 선택지와의 관계 |
|---|---|---|
| 트리 깊이 = 부모 관계 | "`shared/tree.ts`의 '깊이는 부모 관계만'이라는 원칙에 예외가 생긴다" — 입양은 점선으로 구별하고 보관·삭제 개수에서 뺀다 (`docs/agent-team-plan.md:278-282`, `:195-214`) | A안의 "같은 역할 묶기"는 표시용 노드여야 하고, 보관·삭제·끌기에 넘기면 안 된다(`mergedTeamFoldNode` 주석 `sidebar-logic.ts:107`과 같은 규칙) |
| 자동 보관 금지 | "에이전트에 자동으로 보내거나 보관하지 않는다. 동작은 사용자가 누른 것만" (`:224`) | idle 자동 정리는 이 결정을 바꿔야 한다. 리드가 정리하는 도구도 지금 없다 |
| 보관된 팀원 표시 | "1판은 트리에 넣지 않고 '최근 보관'에만 둔다" (`:250-251`, `:286-287`) | 정리하면 트리에서 사라진다. 묶음 줄에 "끝남 N" 같은 요약을 둘지 정해야 한다 |
| 팀은 그룹이 아니다 | "팀은 그룹이 아니다 … 팀이 생겨도 그룹을 자동으로 만들지 않는다" (`:267-268`) | A안 묶음은 세션 그룹 기능을 쓰지 말고 팀 표시 안에서 해야 한다 |
| 한도 | "기본 실행 한도: 동시 실행 팀원 5명, 누적 생성 팀원 20명, 위임 깊이 3단계 … 한도 도달 시 추가 실행을 대기시키고 팀장에게 알린다" (`docs/agent-team-requirements.md:41`) | 5절. 알림은 구현되지 않았다 |
| 범위 확대는 승인 | "실행 한도와 역할별 권한은 … 범위 확대는 사용자 승인 후에만 반영한다" (`docs/agent-team-requirements.md:48`) | D안의 형태 칸도 승인 화면에서 보이고 고칠 수 있어야 한다 |
| 소통 | "팀장·팀원 소통은 Paseo 메시지 기능으로 작업 배정·결과 보고·후속 지시를 수행한다. 별도 메시징 시스템을 만들지 않는다" (`docs/agent-team-requirements.md:38`) | B·C안의 결과 보고는 `team_message`로 한다 |
| idle ≠ 완료 | `docs/agent-team-requirements.md:44` | 일회용 팀원의 자동 정리 조건을 idle로 잡으면 이 결정과 부딪힌다 |

## 12. 구현 지점 (실험 시제품용)

줄 번호는 `d5afeed` 기준이다. "필수"는 그 안의 핵심 동작에, "부수"는 문구·테스트·표시에 필요하다. 모두 코드를 읽고 정했다(추정: 돌려 보지 않음).

### A. 사이드바만 고침: 같은 역할 묶기 + 줄마다 요청 ID·일 요약

| 파일 | 지점 | 할 일 | 구분 |
|---|---|---|---|
| `client/team/sidebar-logic.ts` | 새 함수(예: `groupTeamRoleRows`), `teamSessionPresentation` :88-93 | 같은 부모 밑 같은 `roleId` 형제를 표시용 묶음 노드로 접는다. 묶음 노드는 `mergedTeamFoldNode`(:108)처럼 **표시 전용**이고 보관·삭제·끌기에 넘기지 않는다. 자기 팀 안 줄 제목에 요청 ID(`view.session.id`) 또는 `task` 첫 줄을 덧붙인다 | 필수 |
| `client/nested-sidebar.tsx` | `teamFoldRoots`·`foldRootsFor` :472-490, `ProjectTeamBlock` :1526-1565, `Node` :1786-1815, 에이전트 줄 :2486-2592 | 묶음 노드를 그리는 줄과 접기 키, 묶음 머리 줄의 상태 집계(`useUrgentBelow`) | 필수 |
| `client/team/sidebar.tsx` | `roleTitle` :80-83, `useTeamAnnotationParts` :91-100 | 묶음 머리 줄 컴포넌트(“2-E 독립 검증관 ×9 · 실행 1”), 팀원 줄 메타에 요청 ID·일 요약 | 필수 |
| `shared/team/view.ts` | `TeamAgentView` / `indexTeamViews` :70-96 | 필요하면 역할별 묶음 정보 색인을 더한다(`member.task`, `session.id`는 이미 있음) | 부수 |
| `client/team/strings.ts` | 9개 언어 | "×N", "끝남 N" 등 | 부수 |
| 테스트 | `tests/client-team-sidebar.test.ts`, `tests/team-view.test.ts` | 묶음 노드가 보관·삭제 개수에 들어가지 않는지 | 부수 |

서버는 고칠 필요가 없다. 요청 ID는 라벨(`atrium.team-session-id`)과 팀 기록 둘 다에 있다(2절).
대안: 띄울 때 Paseo 제목을 `역할 이름 · 요청 ID`로 바꾸려면 `operations.ts:385`의 `launchTitle`을 고친다. 다만 자기 팀 안에서는
제목 대신 역할 이름을 쓰므로(`sidebar-logic.ts:92`) 사이드바만으로는 효과가 없다.

### B. 담당자형: 역할 하나에 에이전트 하나, 재요청 거절 + 메시지 안내

| 파일 | 지점 | 할 일 | 구분 |
|---|---|---|---|
| `server/team/operations.ts` | `requestMember` :561-624(새 요청 분기 :587 뒤) | 같은 `roleId`로 보관·취소·제거되지 않은 팀원이 있으면 새 오류(예: `role-has-member`)로 거절. 같은 ID 재시도(:568-586)는 지금처럼 둔다. 정책: 같은 부모만 볼지 팀 전체를 볼지, `failed`·`missing`이면 허용할지 정한다 | 필수 |
| `shared/team/operations-rpc.ts` | `TeamOperationErrorCode` | 새 오류 코드 | 필수 |
| `server/team/tools.ts` | 설명 :111, `answer` :37-42 | 설명을 "역할마다 하나, 후속 일은 `team_message`로"로 바꾼다. 거절 결과에 **기존 팀원의 세션 ID**를 실어 보낸다(지금 `answer`는 `code`만 싣는다) | 필수 |
| `server/team/operations.ts` | `leaderPrompt` :142-146, `memberPrompt` :147-151, `plannerPrompt` :132-141 | 리드: 후속 일은 기존 팀원에게 메시지. 팀원: 같은 세션에서 여러 일을 받는다. 계획: 병렬이 필요한 일은 역할을 나누라 | 필수 |
| `operations.ts` `deliver` :633-635, `model.ts` `evaluateMemberRun` :420-431 | idle 담당자에게 보내는데 동시 한도가 차면 지금은 대기 없이 `concurrent-limit`. 메시지 대기열을 둘지, 오류를 리드가 이해하게 할지 정한다 | 필수(정책) |
| 테스트 | `tests/team-operations.test.ts`, `tests/team-flexible-delegation.test.ts`, `tests/team-launch-prompt.test.ts` | 재요청 거절, 같은 ID 재시도 유지, 프롬프트 문구 | 부수 |

트레이드오프(코드에서 바로 보이는 것, 추정): 담당자 하나가 앞 일의 맥락을 계속 가지므로 "독립 검증" 성격의 역할은
독립성이 떨어진다. 한 역할 안의 병렬도 없어진다(동시에 3건 검증 불가).

### C. 반장형: 반장이 일 단위로 하위 팀원을 띄우고 결과를 모아 보고

| 파일 | 지점 | 할 일 | 구분 |
|---|---|---|---|
| (없음) | `model.ts:393-417`, `operations.ts:561-624`, `sessions.ts:531-563`, `shared/tree.ts`, `dashboard-logic.ts` | 위임·부모 관계·트리·깊이는 **이미 된다**(4절). 시제품은 반장 역할을 `canDelegate: true`로 승인하고 리드 지시서로만 돌려 볼 수 있다 | — |
| `server/team/operations.ts` | `memberPrompt` :147-151, `spawnMember` :385 | 반장용 문장("직접 하지 말고 일 단위로 띄워라, 결과를 모아 부모에게 보고하라"), 하위 팀원 과제에 **부모 세션 ID와 보고 대상**을 넣는다(지금은 없음) | 필수 |
| `server/team/operations.ts` | `plannerPrompt` :135, `leaderPrompt` :144 | 반장 역할을 언제 만들고, 리드는 반장에게만 맡긴다는 안내 | 필수 |
| `operations.ts` `deliver` :633-635 | 하위 팀원 → idle 반장 메시지가 동시 한도에 막히는 경우(5절). 반장 깨우기는 한도에서 빼거나 대기열을 둔다 | 필수(정책) |
| `server/team/archive.ts` :61-74 | 반장 한 명 보관 시 팀 소속 하위 팀원이 남으면 `foreign-descendants`로 막힘. 반장 보관 때 끝난 하위 팀원을 같이 보관할지 | 부수 |
| 사이드바 | `shared/tree.ts`는 그대로 반장 밑에 그림. 하위 팀원 제목은 여전히 역할 이름이라 A안의 요청 ID 표시는 따로 필요 | 부수 |
| 테스트 | `tests/team-operations.test.ts`(깊이·권한), `tests/team-launch-prompt.test.ts`, fixture `tests/fixtures/team-echo-agent.cjs:89` | 이미 있는 위임 fixture를 반장 형태로 늘린다 | 부수 |

### D. 역할별 형태 칸(담당자형/반장형/일회용)을 계획 에이전트가 고름

| 파일 | 지점 | 할 일 | 구분 |
|---|---|---|---|
| `shared/team/model.ts` | `TeamRoleSchema` :27-34 | 새 칸(예: `shape: "owner" \| "lead" \| "one-shot"`)은 **optional**이어야 한다. 필수로 두면 칸이 없는 옛 저장 파일 전체가 `storage-corrupt`가 된다(`store.ts:70-76`). 반대로 새 칸이 든 파일을 옛 판 플러그인이 읽으면 strict 스키마라 역시 전체가 닫힌다(판 되돌리기 위험) | 필수 |
| `server/team/store.ts` | `migrateRecord` :34-46 | 칸이 없는 옛 역할의 기본값. 지금 동작과 같으려면 "제한 없음"(= 일회용·지금처럼)이 기본값이어야 한다 | 필수 |
| `server/team/tools.ts` | `team_propose` 입력 :99(TeamRoleSchema), `roster` :52 | 계획 에이전트가 형태를 넣고 리드·팀원이 roster에서 읽게 | 필수 |
| `server/team/operations.ts` | `requestMember` :561-624, `spawnMember` :385, `plannerPrompt` :132-141, `leaderPrompt` :142-146, `memberPrompt` :147-151 | 형태마다 B(재요청 거절)·C(반장 프롬프트)·일회용(지금 동작) 분기. `lead`면 `canDelegate`를 함께 요구하거나 자동으로 켤지 정한다 | 필수 |
| `client/team/form.ts` :90, `client/team/proposal-overview.tsx` :85-100, `client/team/management-panel.tsx` :81, :373 | 새 역할 기본값, 승인 화면 선택기, 관리 패널 표시(요구사항: 범위 확대는 사용자 승인, `agent-team-requirements.md:48`) | 필수 |
| `client/team/strings.ts` | 9개 언어 | 형태 이름·설명 | 부수 |
| `shared/team/lifecycle.ts` :61-74 | 복제는 `composition`을 그대로 복사하므로 추가 작업 없음 | — |
| 테스트 | `tests/team-model.test.ts`(옛 파일 읽기), `tests/team-create-screen.test.ts`, `tests/helpers/team-planner.ts:45` | 칸 없는 옛 기록 읽기, 승인 화면 | 부수 |

A는 B·C·D 어느 쪽과도 함께 할 수 있다. B·C도 같은 역할의 형제가 여럿 생길 수 있기 때문이다(B의 재시도 실패, C의 하위 팀원). 추정.

## 13. 확인하지 못한 것

- 화면을 직접 보지 않았다. 사이드바 모양(같은 제목 9줄)은 코드와 `list_agents` 제목으로 판단했다.
- Nexus 팀의 저장 파일(`limits`, 역할 `permissions`, 팀원 `task`)은 읽지 않았다. 지시대로 라벨만 읽었다.
- 다른 cwd(새 worktree에 배치된 팀원)는 조회하지 않았다. `w4-verify-pr76`이 없는 이유는 모른다.
- 4·5절의 "idle 반장이나 담당자에게 보내는 메시지가 동시 한도에 막힌다"는 코드 경로만 확인했고 돌려 보지 않았다.
- 반장 보관이 `foreign-descendants`로 막히는 것도 코드로만 확인했다(`archive.ts:71-74`).
