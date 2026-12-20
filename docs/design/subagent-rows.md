# 설계안: 사이드바에 내장 서브에이전트를 가벼운 줄로 표시

근거 데이터: `docs/research/subagent-timeline-probe.md` (2026-12-05 실측)

## 현재 동작 (2026-12-21)

- **세션이 아니라 일회용 서브에이전트로 보이기.** 실행 중인 서브에이전트 줄은 세션의 상태 고리 대신 실행 색 Bot 아이콘, "서브에이전트" 태그, 작업 설명을 보인다. 아무 뜻 없는 종류(`general-purpose`)는 태그와 겹치므로 앞에서 뺀다. `Explore` 같은 종류는 남긴다 (`subagentRowShown`). 접근성 레이블은 "일회용 서브에이전트, 입력 불가"라고 말한다.
- **누르면 부모의 채팅을 연다.** 패널 바로가기 설정과 상관없이 모든 서브에이전트 줄(활동 줄, "외 N개" 포함)은 `navigation.openAgent(부모)`로 Paseo의 일반 채팅을 연다. 서브에이전트는 채팅이 없어서 부모 채팅의 호출 줄이 그 기록이다.
- **읽기 전용 서브에이전트 창은 없앴다 (#205).** 아래 2026-12-15의 패널 창, 서버의 서브에이전트 대화 기록(`shared/subagents/transcript.ts`, `subagent.transcript` 구독), 패널이 특정 줄로 스크롤하던 포커스 요청(`focus`, `focus-scroll.ts`)을 모두 지웠다. 서버는 다시 `kind: "timeline"` 항목을 버린다. 아래 기록은 그때의 설계로 남긴다.
- **에이전트 팀 목록 맵.** 직접 만든 팀의 리드·팀원도 자동 팀처럼 실행 중인 서브에이전트 수를 노드 옆에 표시한다 (`projectMapItems`의 `teamSubagents`). 목록 화면이 자체 호스트 스트림을 직접 구독해서 휴대폰처럼 사이드바가 안 떠 있을 때도 보인다.

## 2026-12-15 동작

- **한 번만 말하기.** 프로젝트 트리의 활동 줄은 바로 아래에 자기 줄이 그려지는 종류를 빼고 보여 준다. 실행 중인 서브에이전트는 늘 자기 줄(또는 "외 N개 실행 중")이 있고, 자식 세션은 트리에서 자기 줄이 있으므로 둘 다 뺀다. 남는 것은 백그라운드 작업뿐이다. 일반 채팅은 루트 대화만 나열하므로 자식 세션 개수를 남긴다 (`soloShown`).
- **접힌 줄의 하위 요약.** 접힌 줄은 제목 옆 숫자, "하위 N개 실행 중", "하위 N개: 브랜치"를 따로 그리던 것을 한 줄로 합친다. 예: `↳ 하위 3개 · 1개 실행 중 · 서브에이전트 2 · feat/x 2 · main 1`. 모두 실행 중이면 "하위 N개 실행 중" 하나로 쓴다. 펼친 줄은 하위 세션이 둘 이상의 브랜치에 걸칠 때만 브랜치를 보여 준다 (`client/below-summary.ts`).
- **읽기 전용 서브에이전트 창 (지금은 없음).** 실행 중인 서브에이전트 줄을 누르면 부모를 패널에서 열고, 부모 패널의 입력창 위에 그 서브에이전트 창을 띄운다. 창에는 입력창이 없고 "서브에이전트는 입력을 받지 않아요"가 대신 놓인다. 서브에이전트가 정상으로 끝나면(완료·취소) "끝남 · 곧 닫혀요"를 8초 보여 준 뒤 닫힌다. "열어 두기"를 누르면 남는다. 실패했거나 상태를 모르면 닫기 버튼으로만 닫힌다. 패널마다 창은 하나이고 마지막에 누른 것이 이긴다.
  - 서브에이전트는 Paseo 세션이 아니어서 플러그인이 기록을 나중에 다시 읽을 방법이 없다. 그래서 서버는 이미 받는 `agent.provider_subagents.update`의 `kind: "timeline"` 항목(전에는 버림)을 서브에이전트마다 최근 200줄까지 쌓는다(`shared/subagents/transcript.ts`; 한 줄 4,000자, 최대 20개, 조용해진 지 30분 뒤 정리, 실행 중이거나 창에 열린 것은 유지, 부모가 보관되면 지움). 스트리밍 조각은 한 줄로 합치고 도구 호출 갱신은 제자리에서 바꾼다.
  - 창은 `subagent.transcript` 구독으로 받는다: 쌓인 줄 스냅샷 → 새 줄(append) → 상태(status). 창도 이벤트 스트림을 붙잡는 구독자라 사이드바 없이 패널만 열린 휴대폰에서도 동작한다. Codex는 타임라인 항목의 `subagentId`가 제공자 id여서 행 id(callId)와 `SubagentStore.find`로 잇는다.
  - Atrium이 듣기 전에 시작한 서브에이전트는 앞부분이 없다. 창은 "앞부분 내용은 여기서 볼 수 없어요."라고 알린다.
  - 2026-12-15 격리 데몬에서 실제 Codex 서브에이전트로 확인했다: 실행 중 셸 호출·답이 실시간으로 들어오고, 끝나면 닫힘 안내 뒤 사라졌다. 데스크톱 1440px·모바일 430px 모두.

### 2026-12-14 기록

Atrium 프로젝트 트리와 일반 채팅은 펼친 일반 세션 아래에 활동 요약 한 줄을 둔다. 아래 1~7절은 초기 조사와 제안이다. 특히 실패·완료 줄은 현재 화면에 그리지 않는다.

```
▾ ● 릴리스 준비
    ●━◌◌◌ 자식 세션 2 · 서브에이전트 1 · 백그라운드 3
    ◌ Explore · 빌드 로그 확인
    ├ ● 변경 사항 검토
    └ ● 테스트 확인
```

- 줄은 실행 표시 하나와 종류별 개수 문구(예: "자식 세션 1 · 서브에이전트 2")로 된다. 수가 0인 종류는 숨긴다. 활동이 끝나면 줄도 사라진다. (v0.32.0까지 있던 점·선 미니 맵은 문구와 같은 내용을 반복하고 줄 너비만 먹어서 뺐다.) 문구는 한 줄로 줄여도 접근성 레이블에는 종류·개수와 열기 동작을 남긴다.
- 이 줄을 누르면 부모가 열린다. 개별 실행 줄은 기존처럼 부모의 도구 호출로 이동한다. Panes 바로가기를 끈 경우 일반 채팅으로 연다. 부모를 접으면 하위 줄을 숨기고 기존 우선순위에 맞춰 활동을 표시한다. 백그라운드 작업만 있는 부모도 접을 수 있다. 삭제·아카이브 대상 수는 바뀌지 않는다.
- `client/subagent-rows-logic.ts`의 `soloActivityGroups`는 사이드바의 `useAgents` 한 번으로 실행·초기화 중인 직계 자식을 부모 참조 키별로, 작업이 남은 세션을 `backgroundWork.count`별로 묶는다. 같은 참조의 작업 수가 바뀌어도 다시 계산한다. 숨은 도우미는 제외한다. 셸과 모니터 수는 해당 세션에만 표시하며 별도 목록 구독은 하지 않는다.
- `soloActivityByParent`는 여기에 자체 호스트의 `sidebar.subagents` 실행 합계를 더해 종류별로 구분한다. 서브에이전트 줄을 끄거나 스트림이 끊기면 내장 항목만 빠진다. 다른 호스트의 같은 ID에 자체 호스트 내장 항목이 섞이지 않는다. 팀 소속이 확인된 세션과 팀 맵은 기존 개별 줄만 사용한다.

## 1. 조사에서 바뀐 전제

- 이 환경의 Claude는 내장 `Agent`를 **백그라운드로** 띄운다. 그래서 타임라인의 `sub_agent` 항목은 띄우고 약 1초 만에 `completed`가 된다. 실제 작업은 그 뒤로 10~40초 더 돈다. **타임라인 status로는 "실행 중"을 보여 줄 수 없다.**
- 정확한 생애주기는 Paseo의 **provider subagent 이벤트**에 있다. 플러그인은 `paseo.observeEvents(["agent.provider_subagents.update"])`로 받는다.
  - 필드: `id == toolCallId ==` 타임라인 `callId`, `title`(종류), `description`, `status`(running, completed, failed, canceled), `createdAt`, `updatedAt`, `parentSubagentId`.
  - Claude와 Codex가 둘 다 이 이벤트를 보낸다.
- 부모 에이전트는 서브에이전트가 도는 동안에도 `idle`이 된다. 그래서 부모의 상태로 서브에이전트 실행 여부를 짐작할 수 없다.
- `backgroundWork`는 셸과 모니터만 담는다. 서브에이전트 판단에는 쓰지 않는다.
- `childSessionId`, `log`, `actions`는 늘 비어 있었다. 열어 볼 대상이 없다.

## 2. 화면

```
▾ ● 리드 에이전트 이름                     main ·
    ◌ general-purpose · 로그 파서 조사        ← 작게(12px), 흐리게(0.6), Bot 아이콘, 실행 중 고리
    ◌ Explore · tree.ts 사용처 찾기
    ✕ general-purpose · 빌드 확인            ← 실패, 빨간 점
    ✓ 서브에이전트 3개 완료                   ← 접힌 한 줄(흐림, 펼치지 않음)
  ├ ● Paseo 자식 세션 (지금 그대로)
```

- **Paseo 자식 세션과 구별하는 방법.** 서브에이전트 줄에는 다음이 모두 없다.
  - 연결선 elbow, 셰브론, 워크트리 색 막대와 브랜치, 메뉴(채팅, 이름 바꾸기, 아카이브, 삭제), 드래그
- **배치.** 부모 줄 바로 밑, Paseo 자식 세션들보다 위에 둔다. 들여쓰기는 자식 한 단계와 같다.
- **문구.** Claude는 `title · description`, Codex는 `title`만 쓴다. Codex는 description에 `sleep_one` 같은 id를 넣기 때문이다.
  - 둘 다 비면 그 항목은 뺀다. Codex의 대기나 종료 호출이 그렇게 온다.
  - 길이는 120자로 자른다.
- **누르면 부모를 패널에서 연다** (`openInPanes`, 이미 있는 경로).
  - 이때 `focus: tool:<callId>`도 넘긴다. 패널은 그 줄이 이미 불러온 tail 안에 있으면 그 줄로 스크롤하고 잠깐 강조한다. 실행 중인 서브에이전트는 최근 호출이라 거의 늘 tail 안에 있다.
  - tail 밖이면 더 불러오지 않고 맨 아래에서 연다.
  - "완료" 줄을 누르면 부모 패널만 연다.
- **부모를 접으면** 이 줄들도 숨는다.
  - 접힌 부모, 또는 접힌 조상 밑에 실행 중인 서브에이전트가 있으면 그 줄의 urgent 표시를 `running`으로 올린다 (`useUrgentBelow`).
  - 펼친 부모가 idle이면 부모 점은 그대로 둔다. 줄마다 고리가 보이기 때문이다.
- **아카이브와 삭제 개수.** 서브에이전트는 트리 노드(`TreeNode`)가 아니라 부모에 붙는 부가 데이터로 다룬다. 그래서 `countDescendants`, `workspacesEmptiedBy`, `checkoutLanes`에 들어가지 않는다. 이 함수들은 코드를 고칠 필요가 없다.

## 3. 완료 줄을 남기는 규칙 (제안)

| 상태 | 표시 |
| --- | --- |
| running | 각각 한 줄. 부모마다 최대 6줄을 보이고, 넘치면 "외 N개 실행 중" 한 줄을 붙인다. |
| failed | 각각 빨간 점 줄로 **10분** 보인다. 그 뒤에는 완료 줄로 접혀 "· 1개 실패"로 센다. |
| completed, canceled | 바로 완료 줄로 접힌다. 취소는 완료 개수에 같이 센다. |
| 완료 줄 | 마지막 서브에이전트가 끝나고 **30분** 뒤 사라진다. 그 사이 새 서브에이전트가 끝나면 30분을 다시 센다. |

- 서버는 부모마다 끝난 항목을 개수로만 들고, 최대 50개까지 센다.
- 부모가 아카이브되면 그 부모의 기록을 지운다.
- 중첩 서브에이전트(`parentSubagentId`가 있는 것)는 v1에서 표시하지 않는다.

## 4. 데이터 흐름

```
Paseo daemon
  └─ observeEvents(["agent.provider_subagents.update"])   ← 플러그인 서버에 전역 구독 1개
        kind:"upsert"   → SubagentStore(parentId → callId → {title, description, status, provider, at})
        kind:"timeline" → 바로 버림 (서브에이전트 안쪽의 메시지)
  └─ 시드(1회): agents.list → running이거나 30분 안에 갱신된 에이전트만
                 timeline.refetch({direction:"tail", limit:50}) → sub_agent 항목 → store
SubagentStore ─(순수 로직: shared/subagents/summary.ts)→ 부모별 요약
  └─ subscription "sidebar.subagents" (shared/subagents/rpc.ts)
        snapshot {byParent} → 이후 update {parentId, summary | null}
        (status, 문구가 바뀔 때만 보낸다. 250ms로 묶어 보내고, 만료는 서버가 1분 타이머로 정리)
client/nested-sidebar.tsx: useSubscription 1개 → Map<parentId, summary> → SubagentRows
```

- **시드가 필요한 이유.** 이벤트 스트림은 현재 상태를 주지 않고 구독 뒤의 변화만 준다. 그래서 플러그인이 시작되기 전부터 돌던 서브에이전트는 타임라인 tail에서 한 번 읽어 채운다.
  - 시드한 항목은 타임라인이 `running`이라고 할 때만 실행 중으로 둔다. 나머지는 완료로 둔다.
  - 이 때문에 플러그인이 재시작되는 순간 백그라운드로 돌던 서브에이전트는 완료로 보일 수 있다. 이건 알려진 한계다.
  - 스트림이 다시 연결되면(snapshot 콜백) 지금 running으로 추적 중인 부모만 다시 시드한다.
- **지속 구독.** 타임라인을 계속 구독하지 않는다. 그래서 "열린 채팅 패널의 구독을 같이 쓴다"는 조건은 공유할 구독이 없어 해당 사항이 없다. 목표의 부하 제한보다 더 가볍다.
  - 단, 패널이 같은 에이전트를 이미 구독 중이어도 시드는 따로 한 번 읽는다.
- **순수 로직은 `shared/subagents/`에 둔다.** upsert 병합, 문구 고르기, 보존 규칙과 만료, 요약이 들어가고 `tests/subagents.test.ts`로 검사한다. 사이드바 배치와 urgent 계산은 `client/subagent-rows-logic.ts`에 두고 `tests/client-subagent-rows.test.ts`로 검사한다.

## 5. 부하 추정 (에이전트 30개, 그중 10개가 각각 서브에이전트 3개를 돌릴 때)

| 항목 | 추정 |
| --- | --- |
| 데몬 → 플러그인 구독 | 전역 1개. 에이전트 수와 무관하다. |
| upsert 이벤트 | 서브에이전트 하나에 2~5개(상태 변화, 토큰 subtitle 갱신). 30개면 실행 동안 100~150개. |
| `kind:"timeline"` 이벤트 | **필터할 수 없어 플러그인 프로세스까지 온다.** 서브에이전트 내부 항목 수만큼이다. 피크에 대략 30~100개/초, 개당 1~3KB(로컬 WS)이고 파싱 뒤 바로 버린다. SDK에 부모나 kind 필터가 없어 줄일 방법이 없다. |
| 시드 | 시작할 때와 재연결할 때만. `agents.list` 1회(200개씩 페이지) + 해당 에이전트 수(≤30) × tail 50 읽기 1회. 그 뒤로 타임라인 읽기는 0이다. |
| 서버 → 클라이언트 | 처음에 snapshot 1회. 그 뒤 변화가 있는 부모만 250ms 묶음으로 보낸다. 부모 하나의 요약은 ≤ 7줄 × ~150B ≈ 1KB. 위 상황에서 초당 수 건, 수 KB 수준이다. |
| 클라이언트 | 구독 1개. 렌더 비용은 부모별 Map 조회뿐이다. |

## 6. 바뀌는 파일 (예정)

- **shared:** `shared/subagents/rpc.ts`, `shared/subagents/summary.ts` (새 파일)
- **server:** `server/subagents.ts` (새 파일), 등록 한 줄(`server/` 진입점)
- **client:**
  - `client/nested-sidebar.tsx`: SubagentRows, urgent 반영
  - `client/subagent-rows-logic.ts` (새 파일)
  - `client/sidebar-strings.ts`: 문구 5개 언어 이상
  - `client/panes/drop-bus.ts`, `client/panes/pane.tsx`: `focus` 스크롤
- **tests:** `tests/subagents.test.ts`, `tests/client-subagent-rows.test.ts`
- **기타:** `CHANGELOG.md` Unreleased에 한 줄
- **지금 상태 그대로 둔다:** `shared/tree.ts`, 삭제 기능 파일

## 7. 알려진 한계

- 플러그인이 재시작되는 순간 돌던 백그라운드 서브에이전트는 완료로 보인다.
- Claude 서브에이전트의 `completed`는 "그 서브에이전트의 턴이 끝남"을 뜻한다. 서브에이전트가 다시 백그라운드로 띄운 셸까지 끝났다는 뜻은 아니다.
- Codex는 문구가 `title`뿐이고 실측 표본이 적다.
- 중첩 서브에이전트는 표시하지 않는다.
- `kind:"timeline"` 트래픽은 SDK 한계라 줄일 수 없다.
