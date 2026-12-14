# 설계 메모: 팀 화면 라이브 보기

- 작성: 2026-12-14, 팀 "팀 화면 라이브 보기" (origin/main `ddedac7` 기준)
- 상태: **동의됨** (팀장, 2026-12-14). 결정은 §10.
- 작성: teammap(3·4·5번 절, 공용 컴포넌트 경계, PR 계획), status(§1), background(§2), directory(§7), solo(§8). 팀장이 합쳤다.
- 기준: [`ui-ux-standards.md`](ui-ux-standards.md)(이하 "기준"), [`subagent-rows.md`](subagent-rows.md), `client/team/strings.ts`(en/ko/ja 모두).
- 지금 화면: [`after/ko-dark-1440-team-inspector.png`](after/ko-dark-1440-team-inspector.png), [`after/en-dark-390-team-inspector.png`](after/en-dark-390-team-inspector.png), [`after/ko-dark-420-team-map.png`](after/ko-dark-420-team-map.png), [`after/ko-light-1440-team-map.png`](after/ko-light-1440-team-map.png).

## 0. 목표와 담당

| 번호 | 내용 | 담당 | 절 |
|---|---|---|---|
| 1 | 팀 상태 부분 실패 판정 | status | §1 |
| 2 | 백그라운드 작업 묶기·요약·일괄 종료 | background | §2 |
| 3 | 팀 맵 간략히/자세히 | teammap | §3 |
| 4 | 팀원 상세 위치 | teammap | §4 |
| 5 | 팀 맵 애니메이션 | teammap | §5 |
| 6 | 팀 목록 카드 | directory | §7 |
| 7 | 단일 세션 활동 보기 | solo | §8 |
| — | 공용 컴포넌트 경계 | teammap + solo | §6 |
| — | PR 계획과 겹치는 파일 | 팀장 | §9 |

## 1. 팀 상태 판정 (status)

### 1.1 팀 전체와 팀원 경고

`shared/team/view.ts`의 `teamDisplayState(team)`는 기존 상태 이름을 유지한다. 시작 중(`starting`)과 운영 중(`active`)인 팀에는 다음 순서를 적용한다.

1. 현재 팀장이 `failed`, `creation-failed`, `missing` 중 하나이면 다른 팀원이 실행 중이어도 팀 전체를 `error`로 표시한다.
2. 현재 팀장과 팀원 중 살아 있는 세션이 하나도 없어도 `error`다. `creating`, `running`, `idle`, `blocked`는 살아 있는 세션이다. 시작 전 요청(`queued`), 종료된 세션(`archived`, `removed`, `cancelled`), 기획자와 이전 팀장은 생존 판정에서 제외한다.
3. 그 외에는 응답 필요(`blocked`), 실행 중(`running`, 팀 시작과 세션 생성 포함), 배정 대기(`waiting`), 유휴(`idle`) 순으로 판정한다. 일부 팀원이 실패해도 이 순서를 그대로 따른다.

초안, 일시 중단, 완료 승인 대기, 종료 중, 종료, 취소는 기존 표시를 유지한다. 완료 보고 뒤에도 세션이 실행 중이거나 응답을 기다리면 기존 `completionActivity`가 우선한다. 초안의 기획 실패도 기존대로 표시한다.

### 1.2 실패 팀원 수

`teamMemberFailures(team): number`는 시작·운영 중인 팀 중 전체 실패가 아닌 팀에서만 부분 경고 인원을 반환한다. 실패 상태 세 가지는 팀장과 같다. 종료된 세션은 세지 않는다.

- 여러 명을 둘 수 있는 역할(`pool`, 예전 기록의 미지정 포함)은 각 요청이 독립적이다. 검증 3명 중 먼저 시작한 1명이 실패하고 나머지 2명이 실행 중이면 1명 실패다.
- 한 명만 맡는 역할(`single`)에서는 같은 `roleId`에 살아 있는 담당자가 있고 그 담당자의 `createdAt`이 실패한 담당자보다 늦을 때만 이전 실패를 제외한다. 시각이 같거나 새 요청이 대기 중이면 경고를 유지한다.
- 같은 역할의 담당자가 요청한 보조 팀원(`isRoleHelper`)은 담당자를 대체하지 않는다. 보조 팀원의 실패도 새 담당자가 생겼다는 이유로 제외하지 않는다.

### 1.3 표시

사이드바 ‘에이전트 팀’은 현재 호스트의 팀별 활동 건수와 실패한 팀원 수를 따로 합산한다. 배지는 전체 실패 → 응답 필요 → 승인 대기 → 팀원 경고 → 생성·실행·종료 중 → 일시 중단 순으로 하나만 보인다. 접근성 레이블에는 활동별 팀 수와 팀원 경고를 모두 담는다. 프로젝트의 팀 행과 팀 목록은 기존 상태에 경고를 덧붙인다. 경고 문구는 `t("memberFailures", { n })`을 공유하며 0명일 때 생략한다.

## 2. 백그라운드 작업 목록 (background)

운영 탭에서 셸과 모니터를 세션별로 묶는다. 기본 행에는 명령 앞부분, 경과 시간, 상태만 표시하고, 한 번 펼치면 전체 명령을 읽고 복사할 수 있게 한다.

### Paseo 데이터와 세션 묶음

- `useAgents`의 스냅샷 `backgroundWork.count`로 구독할 세션을 찾는다. `teamSessions(team)`에서 agent ID와 workspace ID가 있고 상태가 `archived`, `removed`, `cancelled`, `missing`이 아닌 세션만 대상으로 삼는다. 호스트, 에이전트, 워크스페이스가 일치하는 스냅샷만 포함한다. 에이전트가 대기 중이어도 셸과 모니터는 계속 실행될 수 있다.
- `getPaseoClient(hostId).agents.ref(agentId).backgroundWork.subscribe`의 세션별 전체 목록으로 행과 개수 요약을 갱신한다. `kind: "shell" | "monitor"`가 구분의 근거다. 끝난 작업은 구독 목록에서 사라진다. 목록이 아직 오지 않았으면 불러오는 중을 표시하고, 구독 실패는 다시 시도할 수 있게 한다. 일부 세션만 응답한 경우 표시된 개수가 부분 집계임을 알린다. 팀 목록의 기존 배지는 스냅샷 개수를 사용한다.
- 세션 ID가 묶음의 기준이다. 제목에는 등록된 실행 제목을 쓰고, 없으면 팀원 역할 이름이나 팀장·이전 팀장·계획자 이름을 쓴다. 같은 역할의 세션도 별도 묶음이며 제목이 겹치면 세션 순번을 붙여 구분한다. 작업 ID는 세션 밖에서 유일하다고 가정하지 않는다.

### 요약, 정렬, 필터

- 머리줄의 `실행 중 N · 모니터 N`은 현재 받은 전체 목록의 셸 수와 모니터 수다. 필터나 더 보기로 몇 줄을 표시하든 이 수는 그대로다.
- 명령 → 설명 → 현지화한 작업 종류 순으로 표시할 내용을 고른다. 요약에서는 앞뒤 공백을 덜고 연속 공백·개행을 한 칸으로 바꾼 뒤 유니코드 코드 포인트 72개까지 보이고, 이후는 `…`로 줄인다. 화면 폭에 따라 한 줄에서 다시 말줄임한다. 펼친 행에는 원래 명령이나 설명을 공백과 줄바꿈까지 보존해 선택 가능한 텍스트로 표시한다.
- 경과 시간은 시작 시각부터 초·분·시간·일 중 가장 큰 단위 하나로 표시한다. 미래 시각은 0초, 누락됐거나 해석할 수 없는 시각은 `—`로 표시한다. 목록에는 짧은 상태 `실행 중` 또는 `모니터`를 둔다. 종료 가능 여부는 별도 선택 컨트롤에 반영한다.
- 기본 정렬은 오래 돈 순이다. 각 묶음 안에서는 시작 시각이 이른 순으로, 묶음끼리는 필터에 남은 작업 중 가장 이른 시작 시각 순으로 정렬한다. 시각을 모르는 항목과 묶음은 뒤로 보내고, 동률은 ID로 안정적으로 정렬한다. `전체` / `실행 중` / `모니터`로 필터링하며 비어 있는 묶음은 숨긴다.

### 여러 작업 종료

- 종료 가능한 작업만 체크할 수 있으며 여러 세션에서 고를 수 있다. 필터를 바꿔도 선택을 유지하고, 종료 버튼에 전체 선택 개수를 표시한다. 같은 항목이 사라지거나 바뀌거나 종료할 수 없게 된 경우 선택에서 제외한다.
- 실행 전 확인 창에 세션 이름, 전체 명령 또는 설명, 선택 개수를 표시한다. 확인 시점을 기준으로 대상을 고정한다. 각 대상에 기존 `stopConfirmedBackgroundWork`의 검증을 적용한다. `agent.refresh()`로 에이전트와 워크스페이스, 보관 상태, `atrium.team.session`의 호스트·팀·프로젝트·세션 소유권을 확인하고, `agent.backgroundWork.list()`에서 ID·시작 시각·종료 토큰·종류·명령이 일치하며 종료 가능한 현재 항목에만 `agent.backgroundWork.stop(liveItem)`을 호출한다. 기존 Paseo 작업별 호출을 순차 실행하며 새 RPC는 추가하지 않는다.
- 작업이 바뀌었거나 사라졌거나 호출에 실패하면 그 항목을 건너뛰고 나머지를 처리한다. 완료 후 성공과 미완료 개수를 표시하고 다시 선택할 수 있게 한다. 화면이 닫히거나 운영 패널이 잠기면 추가 종료 호출을 중단한다.

### 10개 초과와 좁은 화면

- 필터 결과가 많으면 팀 운영 탭의 기존 세로 스크롤 안에서 처음 10줄을 표시하고 `10개 더 보기`로 점진적으로 펼친다. 같은 세션의 이어지는 작업은 기존 묶음 안에 붙인다. 필터를 바꾸면 표시 상한을 10줄로 되돌린다.
- 390px에서 머리와 필터·종료 컨트롤은 필요에 따라 줄을 바꾼다. 기본 행은 한 줄을 유지하고 명령 부분만 줄이며, 경과와 상태는 읽을 수 있게 둔다. 선택·펼침은 서로 다른 키보드/터치 조작이며 터치 영역은 44pt다. 펼친 명령은 폭 안에서 줄바꿈한다. 확인 창은 기존 Paseo Modal을 쓰고 좁은 폭에서는 대상 목록에만 스크롤을 주어 하단 취소·종료 버튼을 볼 수 있게 한다.
- `TeamManagementView`의 기존 `TeamBackgroundWork` 호출에서 구현할 수 있다. `dashboard.tsx`나 `screen.tsx` 수정 요청은 없다. 순수 로직을 `background-work-logic.ts`에 두고 `tests/`에서 동명 역할, 시작 시각 누락, 긴 명령, 10개 초과 및 다중 선택 종료를 fixture로 검증한다. 문구는 en/ko/ja를 제공한다.

관련 코드와 기준은 [현행 백그라운드 작업 컴포넌트](../../client/team/background-work.tsx), [Paseo 데이터 조사](../research/subagent-timeline-probe.md), [UI·UX 기준](ui-ux-standards.md)이다. 링크는 이 절이 합쳐질 `docs/design/team-live-view.md` 기준이다.

## 3. 팀 맵 간략히 / 자세히 (teammap)

### 3.1 지금

- 맵은 카드(112px, 좁은 폭에서는 44px 한 줄)를 가지·흐름·레일 배치로 그린다(`graphLayout`). 팀원이 10명을 넘으면 1440px에서도 레일 배치로 바뀌어 화면 몇 개 길이가 된다.
- 같은 부모 밑 같은 역할 2개 이상은 이미 "역할 묶음 카드"(`RoleGroupCard`)로 묶지만, 묶음 밑에 팀원 카드가 그대로 다 그려진다.

### 3.2 바꿈

맵 제목 줄 오른쪽에 두 칸짜리 전환 버튼을 둔다: **간략히 | 자세히** (en: Compact | Detailed, ja: 簡易 | 詳細).

```
팀 맵                                   [간략히|자세히]
┌──────────────────────────────────────────────────┐
│ ◌ 팀장                       실행 중              ›│  ← 44px 한 줄
│ ● 검증  ◌◌● +2               실행 중 2 · 실패 1   ›│
│ ● 백엔드 ◌                    실행 중              ›│
│ ○ 문서   ○                    대기 1              ›│
│ ◌ 디자인 (점선)               배정 전              ›│
└──────────────────────────────────────────────────┘
```

- **한 줄 = 역할 하나.** 맨 위는 팀장. 그 밑은 역할을 처음 나온 순서(지금 맵의 깊이 우선 순서)로. 같은 역할이 여러 부모 밑에 있어도 한 줄로 합친다("역할마다 한 줄").
- 줄 구성(왼쪽부터): 대표 상태 표시(§5.1 우선순위 맨 위 1개, 실행 중이면 고리) · 역할 이름(1줄 말줄임) · 세션마다 상태 점(최대 5개, 넘치면 `+N`) · 개수 요약(0이 아닌 상태만, 기준 §5.2 순서, 예: "실행 중 2 · 실패 1") · 셰브론.
  - 좁은 폭(< 520px 맵)에서는 상태 점 묶음을 빼고 개수 요약만 둔다(기준 원칙 5: 좁아지면 빠진다).
  - 실패는 색만으로 말하지 않는다: 개수 글자 "실패 1"이 있다. 접근성 레이블은 "검증 · 세션 5개 · 실행 중 2 · 실패 1".
- 배정 전 역할은 점선 원 + "배정 전" 한 줄로 같은 목록 끝에 둔다(지금의 "배정 대기" 카드 묶음을 간략히에서는 줄로).
- 서브에이전트 줄은 간략히에서 그리지 않는다. 대신 실행 중인 서브에이전트가 있으면 개수 요약 끝에 "서브에이전트 N"을 붙인다.
- 계획 세션·이전 팀장("다른 세션")은 간략히에서 뺀다(자세히와 이전 세션 펼침에 있음).
- 줄 높이 44px(터치 기준), 상태가 바뀌어도 높이가 변하지 않는다(기준 §5.3).
- **누르면:** 그 역할 세션이 1개면 그 세션 상세, 여러 개면 역할 상세(§4, 역할 상세에 세션 목록을 붙인다).
- 부분 실패 규칙(§1)과 같은 셈법을 쓴다. 다시 띄워 대체된 실패 세션은 세지 않는다(status PR의 함수를 그대로 부른다. status PR이 먼저 머지되고 rebase).

### 3.3 기본값과 저장

- `client/team/settings.ts`에 기기별 설정 하나를 더한다(지금 `teamAiSettings`와 같은 방식).

```ts
export const teamMapSettings = defineSettings({
  id: "team-map-preferences", scope: "device", version: 1,
  schema: z.object({ view: z.enum(["auto", "compact", "detailed"]).default("auto") }),
});
```

- `auto`(아무것도 안 고른 처음 상태): 지금 살아 있는 팀장·팀원 세션이 **8개 이상**이면 간략히, 아니면 자세히. 사용자가 한 번 누르면 그 값(`compact`/`detailed`)을 기기에 저장하고 모든 팀에 쓴다.
- 팀마다 따로 기억하지 않는다(설정이 늘고, 팀을 옮길 때 모양이 바뀌면 헷갈림).
- 전환해도 선택(상세에 보이는 세션)은 그대로 둔다.

### 3.4 순수 로직 (dashboard-logic.ts + tests)

- `compactRoleRows(team, model): CompactRoleRow[]` — `{ key: "leader" | roleId, name?, sessions: {id, status}[], counts, top, subagentsRunning, waiting }`.
- `statusDots(statuses, max = 5): { shown, more }`.
- `resolveMapView(setting, liveSessionCount): "compact" | "detailed"`.
- 테스트: 같은 역할 여러 부모, 실패 섞임, 대체된 실패, 배정 전 역할, 이전 팀장 제외, 6개 초과 점.

## 4. 팀원 상세 위치 (teammap)

### 4.1 지금과 문제

- 맵의 카드(팀원·역할 묶음·배정 전 역할)를 누르면 상세가 뜬다. 상세에는 상태, AI, 할당된 작업, "대화 열기", 세션에 보낼 메시지 입력칸, 상세 펼침이 있다.
- 패널 폭 **960px 이상**: 맵 옆 오른쪽 360px 패널(`team-session-inspector`). **960px 미만**: 가운데 `Modal`(좁은 호스트에서는 아래 시트).
- 실제로 애매한 점:
  1. 오른쪽 패널의 위쪽이 "백그라운드 작업 + 맵" 열의 위쪽에 맞춰진다. 맵은 아래로 내려야 보이는데, 아래쪽 카드를 누르면 패널은 화면 **위쪽 밖**에 뜬다. 눌러도 아무 일이 없는 것처럼 보인다. 백그라운드 작업이 많을수록(2번) 더 심하다.
  2. 패널이 열리면 맵 폭이 360px 줄어 배치가 다시 계산된다. 1440px에서 가지 배치가 레일 배치로 바뀌면 누른 카드가 다른 자리로 튄다.
  3. 어떤 카드가 상세에 보이는지 맵에 표시가 없다(초점·hover 테두리만 있음).
  4. 600–959px(태블릿·좁은 데스크톱 창)에서는 가운데 모달이 맵을 덮는다. 다른 팀원으로 바꾸려면 닫고 다시 눌러야 한다.

### 4.2 후보 비교

| | 넓은 화면(1440) | 좁은 화면(390–430) |
|---|---|---|
| **A. 오른쪽 고정 상세 패널** (마스터-디테일) | ✅ 맵을 보면서 여러 팀원을 바꿔 볼 수 있다. Linear·GitHub Projects의 옆 패널과 같은 익숙한 방식. ⚠️ 위 1·2번 문제를 고쳐야 한다. | ❌ 360px 패널이 들어갈 자리가 없다. 맵이 30px가 된다. |
| **B. 줄 아래 펼침** | ❌ 가지·흐름 배치는 카드를 절대 위치로 놓으므로, 카드 하나가 길어지면 그 줄 전체를 다시 배치해야 한다. 옆 카드들이 아래로 튄다. 상세에 입력칸·버튼이 있어 "행 안의 버튼" 문제(U-20)가 다시 생긴다. | △ 레일 배치에서는 자연스럽다. 그러나 메시지 입력칸이 맵 한가운데 생겨 키보드가 올라오면 맵이 밀리고(#128에서 고친 문제), 다른 팀원 카드들이 화면 밖으로 밀린다. |
| **C. 시트** | △ 맵을 덮는다. 팀원을 바꿔 볼 때마다 닫고 열어야 한다. | ✅ 기준 §8.1 "좁음에서 모달은 시트". 입력칸·키보드 처리가 이미 Paseo `Modal`에 있다. 맵 위치를 잃지 않는다(닫으면 그 자리). |

### 4.3 선택: 넓으면 A(고쳐서), 좁으면 C

- **팀 화면 폭 ≥ 960px → 오른쪽 고정 상세 패널.** (지금 경계 그대로)
- **< 960px → 시트.** (`Modal`. Paseo가 좁은 호스트에서 아래 시트로 그린다. 600–959px도 시트로 맞춘다 — 가운데 모달보다 맵 위치가 덜 가려지고 손이 닿기 쉽다. Paseo `Modal`이 폭으로 시트를 고르지 않으면 지금 모달 그대로 두고 남은 질문으로 올린다.)
- B는 고르지 않는다. 이유: 절대 위치 배치와 맞지 않고, 상세에 입력칸이 있어 행 안 동작 문제가 되며, 좁은 화면에서 키보드와 부딪친다.

넓은 화면 A에서 고치는 것:

1. **패널을 맵 옆에 붙인다.** 백그라운드 작업은 패널과 같은 줄에 두지 않고 그 위 전체 폭으로 올린다. 패널 위쪽 = "팀 맵" 제목 위쪽.
2. **스크롤해도 패널이 보이게.** 웹에서는 `position: "sticky"`, `top: SPACE.lg`, `maxHeight: 보이는 높이 - 여백`(안에서 스크롤). 네이티브(iPad 넓은 폭)는 sticky가 없으므로, 누른 카드가 패널 위쪽보다 아래에 있으면 패널 안 내용을 카드 높이에 맞춰 띄우지 않고 그대로 두되, 바깥 ScrollView를 패널 위쪽이 보이게 한 번 스크롤한다. (구현 때 웹 sticky가 Paseo 화면 구조에서 되는지 먼저 확인. 조상에 `overflow: hidden`이 있으면 안 됨.)
3. **맵이 튀지 않게.** 맵 폭은 패널 유무와 상관없이 "패널을 연 폭"으로 배치를 고른다. 즉 화면 폭 ≥ 960px이면 패널이 닫혀 있어도 `graphLayout`에 넘기는 폭에서 패널 자리(360 + 간격)를 빼고 **배치 방식(flow/branch/rail)만** 고른 뒤, 카드 폭은 실제 폭으로 넓힌다. → 열고 닫을 때 카드가 다른 줄·방식으로 옮겨 가지 않는다. (`graphLayout`에 `modeWidth` 인자 추가, 테스트.)
4. **선택 표시.** 상세에 보이는 카드(또는 간략히의 줄)는 테두리 2px `foreground` + 배경 `selected`. `running` 색을 쓰지 않아서, 실행 중 카드(파란 테두리·막대)가 선택돼도 구별된다. 접근성: 네이티브는 `accessibilityState.selected`, 웹은 `aria-current="true"`(react-native-web이 button의 `selected`를 내보내지 않음). 패널을 닫으면 사라진다.
5. **패널 안에서 바꾸기.** 패널이 열린 채로 다른 카드를 누르면 내용만 바뀐다(이미 그렇게 동작, 유지). Esc로 닫기(웹).
6. 역할 상세(역할 묶음 카드·간략히 줄)에 그 역할의 세션 목록(상태 점 + 이름 + 셰브론)을 붙여, 패널 안에서 세션 상세로 들어간다. 위에 "← 역할" 한 줄로 돌아간다.

좁은 화면 C에서:

- 시트 제목은 역할 이름(지금은 "팀 세션"이라 무엇을 열었는지 안 보임) — 넓은 패널 머리도 같게.
- 역할 상세 → 세션 상세 이동은 시트 안에서 같은 방식("← 역할").
- 기본 동작 "대화 열기" 1개(채움). 메시지 보내기는 지금 그대로(이번 범위 밖).

### 4.4 서브에이전트 줄을 누를 때

- 맵의 서브에이전트 줄(AI 앱 자체의 서브에이전트)은 팀원이 아니므로 상세가 없다. 지금처럼 부모 세션 대화를 연다(사이드바와 같은 동작, `subagent-rows.md` §2). 이번에 바꾸지 않는다.

### 4.5 바뀌는 파일

- `client/team/management-panel.tsx`(상세 자리·sticky·선택 상태 전달) — **teammap 소유 파일이 아니다.** 4번 PR에서 이 파일을 고쳐야 하므로 팀장이 순서를 정해 준다(지금 다른 역할은 이 파일을 고칠 계획이 없는 것으로 안다. background가 백그라운드 목록을 맵 열 밖으로 옮길 때 겹칠 수 있음 → 순서: background 먼저, 4번이 rebase).
- `client/team/dashboard.tsx`(선택 테두리, `selectedId` prop), `dashboard-logic.ts`(`modeWidth`).

## 5. 팀 맵 애니메이션 (teammap)

### 5.1 무엇을 움직이나

| 종류 | 대상 | 모양 | 시간 | 반복 |
|---|---|---|---|---|
| 맥박 | 실행 중 카드의 왼쪽 주의 막대(3px)와 테두리 | 불투명도 0.45 ↔ 1 | 1600ms, ease-in-out | 계속 |
| 흐름 | 실행 중 팀원으로 가는 팀장(부모)→팀원 연결선 | 작은 점(5px) 하나가 선을 따라 부모→자식으로 이동, 끝에서 사라짐 | 1800ms 이동 + 600ms 쉼 | 계속 |
| 상태 전환 | 카드 테두리·막대·상태 점 색 | 색 바꿈 | 200ms | 1번 |
| 주의 강조 | 실패·응답 필요로 바뀐 카드 | 막대가 두 번 밝아졌다 돌아옴 | 600ms | 1번 |
| 등장 | 화면이 뜬 뒤 새로 생긴 팀원 카드와 그 연결선 | 카드: 투명→보임 + 8px 위로. 선: 부모 쪽에서 자라남 | 220ms, 선은 카드 뒤 이어서 160ms | 1번 |

- 처음 화면을 열 때 이미 있는 팀원은 등장하지 않는다(첫 그림 기준 ID 집합을 기억).
- 간략히 보기에서는 줄의 상태 고리(실행 중)만 돈다. 흐름·맥박은 없다.
- 꾸민 진행률·가짜 속도는 없다(기준 §5.3). 움직임은 "실행 중"이라는 사실만 말한다. 흐름 점의 속도는 실제 속도와 상관없이 일정하다.
- 레이아웃(left/top/width/height)을 움직이지 않는다. 불투명도와 transform만.

### 5.2 예산과 대상 고르기

- **계속 도는 애니메이션(맥박 + 흐름 + 실행 중 고리) 맵 전체 합 최대 8개.** 그중 흐름 최대 4개.
- **1번만 도는 것(전환·강조·등장) 동시에 최대 4개.** 넘치는 것은 바로 끝 상태로 그린다.
- 예산 밖의 실행 중 카드는 **정적 실행 중 표시**를 쓴다(reduce motion과 같은 모양, §5.3). 정보는 줄지 않고 움직임만 줄어든다.
- 고르기 규칙(`pickAnimated`, 순수 함수):
  1. reduce motion이면 빈 집합.
  2. 이미 돌던 대상은 계속 실행 중인 동안 자리를 지킨다(목록이 바뀌어도 깜빡이지 않게).
  3. 선택된 세션(상세에 보이는 것)과 그 부모 연결선.
  4. 최근에 실행 중이 된 순서(`updatedAt` 내림차순).
  5. 얕은 깊이(팀장에 가까운 것).
  6. 맵 순서(안정적인 순서).
- 화면이 가려지면 멈춘다: 웹은 `document.hidden`, 네이티브는 `AppState !== "active"`. 팀 화면이 아닌 탭(구성 탭)에서는 맵이 그려지지 않으므로 자동으로 멈춤.
- 팀원 30명 fixture에서 끊김이 없는지 QA가 확인(계속 도는 것이 8개로 묶이므로 팀원 수와 상관없음).

### 5.3 reduce motion

- 읽는 곳: `useReducedMotion()` — 네이티브 `AccessibilityInfo.isReduceMotionEnabled()` + `"reduceMotionChanged"` 이벤트, 웹 `matchMedia("(prefers-reduced-motion: reduce)")` + change 이벤트. 바뀌면 바로 반영.
- 켜져 있으면:
  - 맥박 없음 → 실행 중 카드는 막대·테두리를 `running` 색으로 꽉 채워 고정(지금 모양).
  - 흐름 없음 → 실행 중 연결선은 3px `running` 색(지금 모양) + 자식 쪽 포트 점을 채움.
  - 실행 중 고리 → 도는 대신 4분의 1 호를 멈춘 모양(모양은 같아 "실행 중"으로 읽힘). `client/marks.tsx`의 `StatusRing`에도 같은 처리를 넣어 사이드바 고리도 멈춘다.
  - 전환·강조·등장 → 0ms(바로 끝 상태).

### 5.4 수단 (React Native / 웹)

| | 네이티브(iOS/Android) | 웹 |
|---|---|---|
| 맥박·흐름(계속) | `Animated.loop` + `useNativeDriver: true`(불투명도·transform만이라 UI 스레드에서 돈다) | CSS 키프레임(react-native-web의 `animationKeyframes` 스타일). 브라우저 합성 단계에서 돌아 JS를 쓰지 않는다. 호스트의 react-native-web이 이 스타일을 넘기지 않으면 `Animated`(JS)로 대체 — 이 경우 예산이 더 중요하다. 첫 PR 프로토타입에서 확인. |
| 상태 전환 | 색은 네이티브 드라이버가 못 움직이므로 바로 바꿈(전환 없음) | `transitionProperty: "border-color, background-color, opacity"` 200ms(`client/panes/motion.tsx`의 `webOnly` 방식) |
| 등장 | `Animated.timing` 220ms, 네이티브 드라이버 | 같은 `Animated` 또는 CSS 키프레임 1회 |

- 새 라이브러리(reanimated, svg)를 더하지 않는다. 연결선은 지금처럼 `View` 막대로 그린다. 흐름 점은 연결선 조각들을 이은 경로 위를 한 `Animated.Value`(0→1)의 구간별 보간으로 움직인다.
- 시간 값은 `MOTION_MS = { pulse: 1600, flow: 1800, flowRest: 600, transition: 200, emphasis: 600, appear: 220 }` 한 곳에 둔다.

## 6. 공용 컴포넌트 경계 (teammap ↔ solo, 합의)

solo는 사이드바 부모 줄 아래 **한 줄 미니 맵**을 제안했다(§8). 팀 맵과 같은 표시를 쓰기 위해 이렇게 나눈다. (solo와 team_message로 합의·확정, 2026-12-14. `dashboard.tsx`와 `client/marks.tsx` 변경은 teammap이 맡는다.)

**teammap이 만들고 지킨다** (`client/team/activity-indicator.tsx`, `client/team/dashboard-logic.ts`):

- `useReducedMotion(): boolean`
- `LiveDot({ color, running, animate, size? })` — running이 아니면 채운 점, running이면 고리. `animate=false`면 멈춘 호. 상태→색은 받지 않는다(부르는 쪽이 `sessionTone` 등으로 넘김).
- `LiveEdge({ segments, color, running, animate })` — `segments`는 `{x, y, width, height}[]`(부모→자식 순서, 부모 기준 절대 좌표, `GraphStroke` 꼴). running이면 굵고 진한 선, animate면 흐름 점.
- `MOTION_BUDGET`, `MOTION_MS`, `pickAnimated(candidates: readonly { id; running; changedAt?; depth? }[], { budget, keep?, reduced? }): Set<string>` + 테스트.
- 이 API는 **첫 PR(간략히/자세히)에 같이 넣어** 먼저 머지한다. 시그니처를 바꿀 때는 solo에 먼저 알린다.

**solo가 만든다:** Paseo 에이전트 데이터(useAgents, parentAgentId, 서브에이전트, 백그라운드) → 미니 맵 노드 변환, 사이드바 배치, 문구(en/ko/ja), 기존 서브에이전트 줄 통합, `subagent-rows.md` 갱신. 사이드바는 부모가 여럿이므로 `pickAnimated` 예산을 사이드바 전체 합 **3**으로 따로 준다. 점(`LiveDot`)과 선(`LiveEdge`)은 각각 후보 하나로 센다. (solo 확정)

**하지 않는 것:** 팀 맵의 카드(`NodeCard`)와 배치(`graphLayout`)는 공용으로 빼지 않는다(미니 맵은 한 줄이라 필요 없음). `dashboard.tsx`를 고칠 일은 teammap에게 요청한다.

## 7. 팀 목록 카드 (directory)

### 7.1 지금과 문제

한 팀 = 한 줄: 상태 점(또는 도는 고리) + 제목 + 메타 한 줄(프로젝트 · 시간 · 실행 N). 팀이 **몇 명으로 이뤄졌는지, 누가 막혔는지, 무슨 일이 일어나고 있는지, 얼마나 왔는지**가 목록에선 하나도 안 보인다. 점 하나는 팀 전체를 §5.2 우선순위로 줄인 한 가지 상태일 뿐이라, "팀원 5명 중 1명 실패"와 "5명 다 정상"이 같은 회색/주황 점으로 보인다(`docs/design/after/*team-directory*.png`).

### 7.2 카드 구성 (위 → 아래, 데스크톱·좁은 창 같은 순서)

행의 껍데기(열기 하나, ⋯ 메뉴 하나, 높이 최소 `TOUCH_TARGET + SPACE.sm`)는 그대로 두고, 안쪽만 늘린다. 카드는 구분선 목록 대신 **테두리 카드**(`TeamCard` 재사용, 카드 안에 카드 금지·그림자 금지: 표준 §2.2, §4.1)로 쌓는다. 목록 간격 `SPACE.md`.

1. **제목 줄**: [팀 상태 표시] 제목 ······ 상태 글자(주의 상태일 때만, 지금 규칙 그대로) · ⋯
2. **팀원 점 묶음** + 개수 글자 (`팀원 4 · 실행 1`, 0은 생략: §2.2)
3. **최근 활동 한 줄** (흐린 글자, 1줄 말줄임)
4. **메타 줄**: 프로젝트 · 시간 · (작업 진행 `작업 3/7`) · 백그라운드 개수(`TeamBackgroundWorkCount` 그대로)
5. **부분 경고 줄**(있을 때만): `팀원 1명 실패` — `danger` 색 + X 아이콘 + 글자. 카드 맨 아래, 한 줄.

줄 3·4·5는 카드 높이를 흔들지 않는 규칙(§5.3)에 따라 **자리를 항상 확보하지 않고**, 없으면 그리지 않는다. 대신 상태가 깜박일 때 튀지 않게, 경고 줄과 최근 활동은 한 번 나타나면 300ms 이상 유지(표준 §5.3 그대로, 새 타이머는 만들지 않고 `directory-logic`의 순수 함수가 같은 입력에 같은 결과를 내도록만 한다).

### 7.3 팀원 상태 점 묶음

- 대상: 이 팀의 **현재 팀원**. 리더는 맨 앞 1개(모양을 키워 구분하지 않고 순서로만), 그다음 `team.members` 중 `archived/removed/cancelled`와 대체돼 끝난 세션은 뺀다(`activeTeamMembers`와 같은 기준 + 리더 포함; 같은 역할 여러 개·대체 규칙은 status PR이 정하는 함수를 **재사용**, 직접 다시 구현하지 않는다). 아직 시작 안 한 `queued` 예약은 점선 원 하나 `○`로 묶어서(개수만) 세지 않고 `+N`에 포함하지 않는다 — "배정 전"은 팀 화면에서만(표준 §5.1).
- 점 하나 = 세션 하나. 모양·색은 §5.1 어휘를 그대로 쓴다: 실행 중 = 도는 고리 대신 **채운 `running` 점**(고리를 여러 개 돌리지 않는다: 아래 7.4), 쉬는 중 = 빈 점 `muted`, 막힘 = `warning` 점, 실패 = `danger` 점(색만으로 말하지 않게 실패는 X 아이콘 모양, 점 크기 8px). 접근성 레이블 한 줄에 "팀원 5명: 실행 2, 대기 2, 실패 1"처럼 글자로 요약.
- **상한**: 보이는 점 최대 8개(`DIRECTORY_DOT_CAP = 8`). 넘으면 앞 7개 + `+N`(N = 남은 수). **어느 점을 남기나**: 시간순이 아니라 주의 우선(실패 > 막힘 > 실행 > 대기 > 쉼, §5.2 순서)으로 정렬해 앞에서 자른다. 그래야 "+3" 뒤에 실패가 숨지 않는다. 같은 상태끼리는 `team.members` 원래 순서.
- 팀원이 0명이면(초안·제안 중) 묶음을 그리지 않는다. 팀원 1명뿐이면 묶음 없이 개수 글자만.
- 390px: 점 8개 × (8px + gap 6px) ≈ 112px라 한 줄에 들어간다. `+N`과 개수 글자는 `flexWrap: "wrap"`으로 줄 바꿈 허용(고정 너비 금지: §8.2).
- 아바타(역할 이름 이니셜)는 쓰지 않는다: 이름이 한국어·일본어·영어로 달라 한 글자 폭이 일정치 않고, 8개+ 에서 점이 더 조밀하게 읽힌다. 역할 이름은 상세(팀 맵)에서.

### 7.4 실행 중 활동 표시 (activity-indicator 재사용)

`client/team/activity-indicator.tsx`(`TeamGeneratingIndicator`)는 이미 **제안 생성 중**에 쓰는 13px 스피너이고, 팀이 실행 중일 땐 `StatusRing`(900ms 한 바퀴)을 쓴다. 카드는 둘을 **제목 앞 상태 표시 한 곳에서만** 쓴다(지금 코드와 같은 자리, `activity === "generating" | "working"`). 점 묶음 안의 실행 중 점은 **정지한 채운 점**으로 둔다 → 한 카드에서 도는 것은 최대 1개.

teammap과의 맞춤(task-2 메모의 5번 절이 최종): 아래 값은 제안이며 teammap의 예산/명명과 다르면 그쪽에 따른다.
- 한 화면(목록)에서 동시에 도는 것은 **보이는 카드 중 실행 중인 팀 앞 표시**뿐. 팀이 30개라도 도는 것은 실행 중 팀 수만큼이고, 그 수가 상한(teammap의 동시 애니메이션 상한, 목록 전체 6, `pickAnimated`로 고름)을 넘으면 **상한 이후 카드는 도는 고리 대신 정지한 `running` 채운 점**으로 그린다. 고르는 순서는 목록 순서(최근 갱신 순). 순수 함수: `directory-logic.ts`의 `animatedTeamIds(teams, cap)` → `Set<teamId>`, 테스트로 고정.
- `activity-indicator.tsx`에 `StatusRing`이 reduce motion을 보게 하는 일은 **teammap이 소유**(공용 컴포넌트 경계). 목록은 `animated` 여부를 prop으로 넘기고, reduce motion이면 teammap의 공용 훅이 `false`를 준다고 가정한다. 지금 코드에는 reduce motion 처리가 어디에도 없으니(`grep reduce` 결과 없음), 이 PR이 훅을 만들지는 않는다 — teammap 훅이 합쳐진 뒤 rebase로 받는다. 없으면 정적 점으로만 대체.

### 7.5 최근 활동 한 줄 — 데이터 출처

목록은 팀마다 에이전트 타임라인을 구독하지 **않는다**(팀 30개 × 구독 = 연결·메모리 낭비, 새 RPC 금지 규칙에도 어긋남). `TeamRecord`가 이미 영속하는 것만 쓴다:

| 우선순위 | 출처 | 한 줄 문구 예 |
|---|---|---|
| 1 | 작업 장부(`team.tasks`)에서 `updatedAt`이 가장 최근인 항목 | `리뷰어 · 로그인 버그 수정 → 검토 중` |
| 2 | 위 항목의 마지막 `notes` (`at`이 task `updatedAt`과 같거나 더 새로우면) | `리뷰어: 테스트 2개 추가함` (본문 1줄로 줄여 자르기) |
| 3 | 장부가 비었으면 팀원의 `task` 문자열(실행 중인 팀원 중 가장 최근 `createdAt`) | `프런트엔드 · 로그인 화면 만들기` |
| 4 | 없음 | 줄을 그리지 않는다(빈 문구 금지) |

주체 이름은 `assigneeId`(= 팀 세션 id)를 `team.members` → `roleId` → `composition.roles[].name`으로 풀어 쓴다. 못 풀면(세션 기록이 사라짐) 이름 없이 본문만. 최근이 **종료·보관된 팀**이면 이 줄을 그리지 않고 지금처럼 메타만(끝난 팀 카드는 가볍게). 노트 본문은 사람이 쓴 텍스트라 번역하지 않는다; 상태 단어(`검토 중` 등)만 `strings.ts`로 en/ko/ja. 이 줄은 "방금"을 보증하지 않는다(실시간 타임라인이 아님) → 시간이 뒤에 붙는다: `· 3분 전`(`relativeTime` 재사용). 한계는 설계 메모에 그대로 적는다: 팀원이 장부를 안 쓰면 이 줄은 비거나 3번 출처로 떨어진다. 이때 정확한 "지금 하는 일"은 팀 맵/세션 화면 몫.

### 7.6 진행 상황

진짜 숫자만(표준 §5.3 "꾸민 진행률 금지"): 장부의 `dropped`를 뺀 작업 중 `done` 수. 문구 `작업 3/7`(메타 줄 한 항목, 0/0이면 생략). **퍼센트·막대·예상 시간은 쓰지 않는다**. 작업이 장부에 없는 팀(구버전/장부 안 쓰는 리더)은 아무것도 보이지 않고, "진행 없음"으로 읽히지 않게 `0/0`도 표시하지 않는다. 전부 `done`이면 `작업 7/7` 그대로(완료 알림은 이미 상태가 한다). `blocked` 작업이 있으면 그 수를 더하지 않는다(팀원 막힘이 점과 상태로 이미 말한다).

### 7.7 부분 경고

status PR(task-1)이 `shared/team/view.ts`에 내는 "일부 실패" 판정을 **그대로 읽기만** 한다(함수 이름·모양이 확정되면 맞춘다. 지금 가정: `teamMemberFailures(team): number`(§1.2), 0이면 경고 없음). 카드의 `teamDisplayState`는 그 PR 이후 "팀장 실패 또는 살아 있는 세션 없음"일 때만 `error`가 되므로, 일부 실패 팀은 **상태 표시는 정상(실행 중/대기)이고 경고 줄만 추가**로 보인다: `팀원 1명 실패`(N명이면 `팀원 N명 실패`, 복수형 규칙은 en `1 member failed / 2 members failed`, ko·ja는 단복수 없음). 사이드바 배지와 같은 문구 키를 **공유해 한 곳에서만 정의**(status PR이 `strings.ts`에 넣으면 거기 키를 재사용, 이 PR이 중복 키를 만들지 않는다). status PR 머지 전에는 이 줄을 그리지 않는 코드로 시작하지 않고 — 계획대로 머지 후 rebase해서 함수를 가져다 쓴다. 경고는 클릭하면 카드와 같이 팀 화면을 연다(행 안에 누를 것을 겹치지 않음: U-20).

### 7.8 좁은 창(390px)·팀이 많을 때

- 좁은 창: 카드 한 열, 안쪽 여백 `SPACE.md`(compact). 제목 줄에서 상태 글자는 지금처럼 메타 줄 앞으로 내려간다. 점 묶음 + 개수 글자는 줄바꿈 허용. 최근 활동 1줄 말줄임(`numberOfLines={1}`, 모든 부모 `minWidth: 0`). 구분자 `·`이 줄 끝에 홀로 남지 않게 메타는 항목마다 앞 구분자를 붙여 그린다(표준 §8.2, 지금 `meta.join(" · ")`이 한 `Text` 안이라 말줄임으로 끝나지만, 항목이 3→4개로 늘어 다시 확인 필요).
- 카드 높이는 한 카드 약 88–120px(1~2줄 가변). 390px에서 화면 한 번에 4개 안팎. 팀이 많으면(예: 30) **목록 가상화는 하지 않는다**(`ScrollView`+`map` 그대로: 현재 구조, 보통 활성 팀은 한 자리 수) — 다만 카드 수가 클수록 비용이 커지는 곳은 7.4의 애니메이션 상한(고정 수)과 7.5의 팀 단위 O(tasks) 계산뿐이므로 둘 다 `useMemo` 없이도 가벼운 순수 계산으로 둔다. 가상화는 이 작업의 범위 밖.
- 검색·탭은 그대로. "끝난" 탭의 카드는 점 묶음·최근 활동·경고를 **그리지 않고** 지금 행(보관 아이콘 + 메타 + 정리 패널)을 유지한다 → 끝난 팀은 가볍고 정리 기능(워크트리 점검)에 변화가 없다.

### 7.9 계산 분리와 테스트 (`directory-logic.ts` + `tests/team-directory-logic.test.ts`)

화면은 계산하지 않고 `summarizeTeamCard(team, now?)`가 돌려주는 값만 그린다:

```ts
type TeamCardSummary = {
  dots: { states: Array<"error"|"blocked"|"running"|"idle">; hidden: number }; // 상한 적용·주의 우선 정렬 후
  memberCount: number; runningCount: number;
  recent: { role: string | null; text: string; kind: "task" | "note" | "assignment"; at: string } | null;
  progress: { done: number; total: number } | null;
  failedMembers: number; // status PR 함수에서
};
```

테스트: 점 상한(7→8→9명)과 `+N`, 실패가 `+N`에 숨지 않는 정렬, `queued`·`archived` 제외, 팀원 0·1명, 최근 활동 우선순위 1→4와 역할 이름 못 풀 때, 장부 없음·`dropped`만 있음·`done` 전부, 진행 `3/7`(dropped 제외), `animatedTeamIds` 상한·순서, 부분 경고 0/1/N. 기존 `directoryMeta`/`relativeTime` 테스트는 그대로 둔다.

### 7.10 문구 (`strings.ts`, 내 묶음만, en/ko/ja)

`directoryMembers`(팀원 {n}), `directoryTasksProgress`(작업 {done}/{total}), `directoryMemberStates`(접근성 요약), `directoryMoreMembers`(+{n}), `directoryRecentTask`/`directoryRecentNote`, 상태 단어 몇 개는 기존 `TEAM_SESSION_STATUS` 키 재사용(새 키 만들지 않음). 부분 경고 문구는 status PR 키 재사용.

### 7.11 결정이 필요한 것 (팀장)

1. 점 묶음 상한 8개: 괜찮은지.
2. 최근 활동의 출처를 **작업 장부 한 곳**(필요하면 팀원 `task` 문자열)으로 한정하고 에이전트 타임라인은 구독하지 않는 것(정확한 "지금 하는 일"은 못 준다).
3. 끝난 팀 카드는 지금 행을 유지하는 것.
4. 진행 상황은 `작업 done/total`만(%·막대 없음).
5. reduce motion/동시 애니메이션 상한은 teammap 메모·훅에 맞추고 이 PR은 `animated` prop만 받는 것.
(directory도 실행 중 표시에 §6의 `LiveDot`·`useReducedMotion`·`pickAnimated`를 쓰는 것을 권한다.)

## 8. 단일 세션 활동 보기 (solo)

### Paseo 데이터로 가능한 것과 한계

설치된 `@getpaseo/plugin` 0.16.1의 `dist/contracts.d.ts`(PluginAgentSnapshot)와 `dist/client/client-state.d.ts`(useAgents, useAgent)를 확인했다. `useAgents`의 필터와 그룹 함수는 스냅샷을 받지만 반환값은 AgentRef 목록 또는 그 그룹이다. 사이드바에서 한 번 묶어 부모별로 조회한다.

| 대상 | 가능한 표시 | 알 수 없거나 제외할 것 |
| --- | --- | --- |
| Paseo 자식 세션 | `parentAgent?.key`로 보이는 직계 자식을 묶고 기존 `isAgentTurnActive` 기준(initializing, running)으로 센다. 워크스페이스가 달라도 명시된 부모를 따른다. | `parentAgentId`만으로 호스트를 넘겨 연결하지 않는다. 부모 참조가 없으면 추측하지 않는다. `background: true`는 숨겨진 도우미이므로 기존 트리처럼 뺀다. |
| 셸·모니터 | 부모 자신의 `backgroundWork.count`로 살아 있는 작업 수를 표시한다. 부모가 idle이어도 유효하다. 개수별로 그룹을 만들어 값 변경도 반영한다. | 스냅샷만으로 종류별 수, 명령, 시작 시각, 어떤 내장 에이전트가 띄웠는지는 모른다. 팀 운영 탭의 `agent.backgroundWork.subscribe`로 개별 목록을 받을 수 있지만 사이드바에서는 세션별 상세 구독이나 종료 동작을 추가하지 않는다. |
| 공급자 내장 서브에이전트 | 기존 `agent.provider_subagents.update` → `sidebar.subagents` → `summaryForAgent` 경로를 그대로 쓴다. 실행 수는 `max(runningTotal, running.length)`로 잡아 화면에 보이는 6줄을 넘어도 맞춘다. | useAgents만으로는 식별할 수 없다. 부모 상태나 도구 호출 완료로 추정하지 않는다. 자체 데몬에 한정되며 중첩 항목은 제외된다. 재시작 직후 타임라인으로 복원할 때 실행 중인 항목을 놓칠 수 있다. |

세 종류의 수를 따로 유지한다. 셸과 서브에이전트의 인과관계, 팀 역할, 목표 진행률, 작업 성공 여부를 만들어 내지 않는다. 새 RPC는 없다.

### 위치와 동작

- Atrium 사이드바의 프로젝트 트리(`client/nested-sidebar.tsx`)와 일반 채팅(`client/chat.tsx`)에서 펼친 부모 바로 아래, 기존 `SubagentRows` 앞에 한 줄을 둔다. 세션을 열지 않아도 여러 부모를 비교할 수 있고 Panes 사용 여부와 무관하다. 세션 본문과 팀 대시보드에는 중복으로 넣지 않는다.
- 부모 점에서 짧은 선으로 활동 중인 종류별 점을 최대 3개까지 잇는다. 옆에 ‘자식 세션 1 · 서브에이전트 2 · 백그라운드 3’처럼 0을 뺀 한 줄을 둔다. 부모 점은 실제 상태를 유지한다. 좁은 폭에서는 문구를 말줄임하고 접근성 레이블에 종류와 수를 모두 남긴다. 내부 ID와 명령은 노출하지 않는다.
- 기존 들여쓰기·안내선·워크트리 막대를 이어 그린다. 줄을 누르면 부모를 열고 기존 개별 서브에이전트 줄은 도구 호출로 이동한다. 백그라운드만 있는 부모도 접을 수 있게 한다. 접으면 맵과 하위 줄을 숨기고 기존 긴급도 순서에 따라 활동을 표시한다. 오류·권한 대기를 덮지 않는다. 미니 맵은 트리 노드 수나 삭제·아카이브 판정에 영향을 주지 않는다.
- 팀 소속이 확인된 부모는 기존 팀 표시를 유지한다. 팀 조회 결과가 없으면 일반 세션으로 처리한다. 부모 참조가 없거나 활동 수가 모두 0이면 추가 줄이 없다. 누락된 count는 0, 목록은 빈 배열로 취급한다. 자체 호스트 미확인·타 호스트·구독 끊김·서브에이전트 줄 설정 해제 시 내장 항목만 제외하고 유효한 Paseo 활동은 유지한다.

### 공용 컴포넌트 경계 (teammap과 합의)

- teammap 첫 PR에서 `client/team/activity-indicator.tsx`의 `useReducedMotion`, `LiveDot`, `LiveEdge`와 `dashboard-logic.ts`의 `pickAnimated`를 제공한다. 호출자가 색과 실행 여부, 애니메이션 허용 여부를 넘긴다. 연결선에는 부모 기준 선분 좌표만 있으면 된다. `dashboard.tsx`와 기존 `marks.tsx` 고리의 동작 줄이기 대응은 teammap이 맡는다.
- solo는 그 PR 뒤에 `client/subagent-rows-logic.ts`에서 활동을 계산하고 `client/subagent-rows.tsx`에서 공용 점과 선을 배치한다. 팀 맵에서 사용하는 기존 개별 줄 높이는 유지한다. 미니 맵의 점·선을 각각 한 후보로 세어 **사이드바 전체에서 최대 3개**만 움직인다. `pickAnimated`에 기존 선택을 넘겨 불필요한 교체를 줄인다. 동작 줄이기 설정 시 모두 정적이며 예산 밖에서도 실행 중인 점은 멈춘 호, 선은 굵고 진한 선으로 구분한다.

### 검증

`tests/client-subagent-rows.test.ts` 등에서 팀 데이터 없이 부모 idle + 셸만 실행, 자식만 실행, 세 종류 동시 실행, 같은 id의 다른 호스트, 6개 초과, 접기와 다시 펼치기, 구독 종료와 0개 전환을 검사한다. 좁은 화면과 동작 줄이기에서도 개수와 부모 열기 동작을 확인한다. 문구는 `client/sidebar-strings.ts`의 en/ko/ja에 추가한다.

## 9. PR 계획 (teammap 몫)

순서: status → background → **teammap ①②③** → directory → solo (팀장 지시). 각 PR은 새 브랜치, CHANGELOG `[Unreleased]` 한 줄(영어), `npm run typecheck`·`typecheck:tests`·`test` 통과, 로컬 커밋 후 팀장에게 "push 필요".

| PR | 브랜치 | 내용 | 파일 | 테스트 |
|---|---|---|---|---|
| ① 간략히/자세히 + 공용 표시 | `feat/team-map-compact` | §3 전체, §6 API(`useReducedMotion`, `LiveDot`, `LiveEdge` 정적 모양, `pickAnimated`, 상수). 애니메이션은 아직 켜지 않음(`animate`는 받지만 맵은 false). | `dashboard.tsx`, `dashboard-logic.ts`, `activity-indicator.tsx`, `settings.ts`, `strings.ts`(맵 키만) | `compactRoleRows`, `statusDots`, `resolveMapView`, `pickAnimated` |
| ② 상세 위치 | `feat/team-map-inspector` | §4.3 (패널을 맵 옆·sticky·배치 방식 고정·선택 표시·역할 상세 세션 목록·시트 제목) | `management-panel.tsx`(팀장 순서 필요), `dashboard.tsx`, `dashboard-logic.ts` | `graphLayout` `modeWidth` |
| ③ 애니메이션 | `feat/team-map-motion` | §5 (맥박·흐름·전환·강조·등장, 예산 적용, reduce motion, `StatusRing` 멈춤) | `dashboard.tsx`, `activity-indicator.tsx`, `dashboard-logic.ts`, `client/marks.tsx`(작은 변경) | 새로 생긴 ID 고르기, 흐름 경로 보간 값 |

- status PR(부분 실패 필드)이 먼저 머지되면 ①을 rebase해 같은 셈법을 쓴다.
- ③은 필요하면 같은 역할 도우미에게 나눠 맡긴다(①② 뒤).

## 10. 결정 (팀장, 2026-12-14)

1. 간략히 자동 기준은 "살아 있는 팀장·팀원 세션 8개 이상"으로 한다. 사용자가 한 번 고르면 그 값을 기기에 저장한다.
2. 600–959px도 시트로 맞춘다. Paseo `Modal`이 폭으로 시트를 고르지 않으면 이번에는 지금 모달을 그대로 두고 남은 질문으로 올린다.
3. teammap은 ②에서 `client/team/management-panel.tsx`, ③에서 `client/marks.tsx`를 고쳐도 된다. 다른 역할은 이 두 파일을 고치지 않는다. background는 `background-work.tsx` 안에서만 바꾸므로 ②와 겹치지 않는다.
4. 애니메이션 예산은 화면마다 따로 둔다: 팀 맵 8개(흐름 4개), 팀 목록 6개, 사이드바 미니 맵 3개. 모두 `pickAnimated`와 `useReducedMotion`(§6)을 쓴다.
5. 머지 순서와 rebase: status → background → teammap ① → ② → ③ → directory → solo. 공유 파일(`strings.ts`, `CHANGELOG.md`)의 충돌은 나중 PR이 rebase로 푼다. status의 `teamMemberFailures`와 `memberFailures` 문구 키를 teammap·directory가 그대로 쓴다. directory와 solo는 teammap ①의 공용 API를 받은 뒤 마무리한다.
6. 알려진 한계: 여러 명을 둘 수 있는 역할(`pool`)은 다시 띄운 세션이 실패한 세션을 대신하는지 알 수 없어 실패 경고가 남는다(§1.2).
