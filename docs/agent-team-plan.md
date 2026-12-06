# 에이전트 팀 설계 (5a)

`docs/ecosystem-plan.md` 5a단계의 결과다. 지금 쓰는 에이전트 팀 기능과 Atrium 사이드바가 어디서 잘
안 맞는지 실제 데이터로 정리하고, 팀 정보를 Paseo 데이터만으로 나타낼 수 있는지 조사해 Atrium 안 모듈
구조와 화면 초안을 낸다. 코드는 고치지 않는다. 5b 구현 계획은 이 문서를 확인한 뒤 따로 세운다.

조사 기준(2026-12-07):

- 실사용 데몬의 Paseo CLI 0.19.2. `paseo ls -a -g --json`, `paseo inspect`, `paseo workspace ls --json`,
  `paseo plugin ls --json`으로 **읽기만** 했다. 에이전트를 만들거나 보내거나 멈추지 않았고 플러그인
  설정도 바꾸지 않았다.
- Atrium이 쓰는 SDK `@getpaseo/plugin` 0.16.1(`node_modules/@getpaseo/plugin/dist`), `@getpaseo/client`.
- 팀 플러그인 `paseo-agent-team`(마켓플레이스 `gyuha/agent-team`, 커밋 `fd9a305`). 설치된 체크아웃을
  읽기만 했다.
- getpaseo/paseo 소스는 `gh search code`로 읽기만 했다.
- 화면은 직접 보지 못했다. 사이드바 모습은 위 데이터와 `client/nested-sidebar.tsx`, `shared/tree.ts`로
  추론했다. 아래 그림은 모두 추론이다.

## 결론

**팀 보기는 Atrium 안 모듈(`team`)로 만든다. 첫 판은 읽기만 하고, 서버 없이 클라이언트 스냅샷만 쓴다.
`atrium-agent-team`으로 떼는 것은 사이드바 줄에 대해서는 하지 않는다.**

근거:

1. 팀 정보는 대부분 Paseo 에이전트 데이터(라벨 `role`·`workspace-agents`, 부모 관계, 작업 공간 이름,
   상태)에서 읽을 수 있고, 클라이언트의 `useAgents`·`useWorkspaces` 스냅샷이 이미 실시간이다. 그래서
   "실시간 상태"는 Atrium 안에 둘 이유가 되지 않는다. 어느 플러그인이든 읽을 수 있다.
2. 그런데 사용자가 원하는 것은 **Atrium 트리 줄 안**의 팀 표시(역할, 팀장, 부모가 빠진 팀원 정리)다.
   Paseo SDK에는 다른 플러그인이 Atrium 트리에 줄이나 표시를 넣는 통로가 없다(`addWorkspaceRowBadgeItem`은
   Paseo 기본 사이드바에만 붙는다). 그래서 읽기만 하더라도 트리 안에 그리는 한 Atrium 코드여야 한다.
3. 줄에서 부르는 팀 동작(팀 다시 적용, 세션 초기화, 팀 파일 지우기)은 `paseo-agent-team` 플러그인의
   RPC다. 플러그인끼리 부르는 통로가 없으므로 Atrium은 부를 수 없고, 다시 만들면 두 플러그인이 같은
   팀 파일을 고치게 된다. 그래서 Atrium은 팀 동작을 만들지 않고, 이미 있는 Paseo 동작(열기, 패널,
   보관)만 팀 단위로 묶는다.
4. 떼어 낼 수 있는 것은 트리와 상관없는 **별도 화면**(팀 대시보드)뿐인데, 그것은 `paseo-agent-team`에
   이미 있다(Agent dashboard, Agent team 패널). 새 위성 플러그인을 만들 이유가 없다.

계획 문서의 기준("읽기만이면 뗄 수 있다")과 다른 점은 "계획 문서와 달라진 점"에 적었다.

## 1. 지금 쓰는 팀 기능

"에이전트 팀"은 Paseo 앱 기능이 아니라 제3자 플러그인 `paseo-agent-team`이다.

| 항목 | 내용 |
|---|---|
| 팀 정의 | 저장소의 `.agents/teams/<팀장 작업 공간 이름>.json`(또는 `.agents/team.json`). `goal`, `orchestrator`(작업 공간 이름, provider, model, effort, `sharedWorkspaces`), `roles[]`(name, provider, model, effort, folders, instructions). 이 저장소에서는 `.gitignore`에 `.agents/`가 있어 커밋되지 않는다 |
| 팀장 | 플러그인 서버가 `paseo.agents.create`로 띄운다. 제목 `Orchestrator`, 라벨 `workspace-agents=orchestrator`. 부모 없음 |
| 팀원 | 팀장이 `paseo run --workspace <자기 작업 공간> --title <role>#<4자리 16진> --label role=<role>`(또는 `create_agent` 도구)로 띄운다. 같은 작업 공간에서 돈다 |
| 팀 계획 에이전트 | `Team planner`, `Team editor`. 라벨 `workspace-agents=planner`, `workspace-agents-proposal-for=<프로젝트 id>`. 적용하면 보관된다 |
| 팀 = 작업 공간 | 팀은 팀장이 도는 작업 공간에 속하고, 작업 공간은 **이름**으로 맞춘다. 두 팀이 한 작업 공간을 쓰지 않는다 |
| 화면 | Agent teams 화면(사이드바 머리 항목), Agent team 작업 공간 패널, Agent dashboard 패널(팀장 밑 팀원 트리, 시작 전 역할은 흐린 "Waiting" 카드, provider 서브에이전트 카드) |
| 서버 RPC | `team.roster`, `team.read`, `team.delete`, `team.reconnect`, `team.propose` 등. 다른 플러그인은 부를 수 없다 |

부모 관계는 Paseo가 붙인다. 에이전트 안의 셸(`PASEO_AGENT_ID`가 있음)에서 `paseo run`을 하거나
`create_agent` 도구를 쓰면 새 에이전트에 `paseo.parent-agent-id` 라벨이 붙는다(getpaseo/paseo
`public-docs/cli.md`, `docs/agent-lifecycle.md`, `server/agent/create-agent/intent.ts`). SDK의
`parentAgent`·`parentAgentId`는 이 라벨에서 온다(`paseo inspect`의 `ParentAgentId`도 이 라벨을 읽는다).

## 2. 실제 사례: 어디서 잘 안 맞는가

### 지금 이 팀의 데이터

작업 공간 `플러그인 나누기`(`wks_d5644d6c2b01e43d`, 프로젝트 atrium, local), 시각은 UTC.

| 에이전트 | 라벨 | 상태 | 부모 |
|---|---|---|---|
| `Orchestrator` (b98d779) | `workspace-agents=orchestrator` | idle | 없음 |
| `research#7C1E` | `role=research` | closed, 17:10:15 보관 | 팀장 |
| `structure#B3D9` | `role=structure` | running | 팀장 |
| `listing#4E2A` | `role=listing` | running | 팀장 |
| `teamdesign#9A51` | `role=teamdesign` | running | 팀장 |
| (release) | | 아직 시작 안 함 | |

팀을 만든 대화(`지금 atrium이 제공하는 기능이 너무 많잖아…`, 49bd6d5)와 그 대화가 띄운 `Team planner`
(16:59:35 보관)는 다른 작업 공간 `Atrium 기능을 플러그인별로 분리`(`wks_df6ff167ba9c0d7a`)에 있다.

### Atrium 사이드바에서 보이는 모습 (추론)

`buildTree`는 부모 관계만 깊이로 쓰고, 작업 공간에 뿌리 에이전트가 하나면 작업 공간 줄이 그 에이전트를
대신한다(`shared/tree.ts`). 보관된 에이전트는 트리에 없다.

```
▾ atrium
  ▾ ● 플러그인 나누기                    main      ← 작업 공간 줄 = Orchestrator
      ├ ● structure#B3D9                 main      ← Paseo 자식 세션 줄
      │    ◌ Explore · …                           ← structure의 provider 서브에이전트 줄(있을 때)
      ├ ● listing#4E2A                   main
      └ ● teamdesign#9A51                main
  ▸ ● Atrium 기능을 플러그인별로 분리     main      ← 팀을 만든 대화. 팀과 연결 없음
  …
최근 보관
  research#7C1E · N분 전                           ← 팀과 상관없는 한 줄로 보임
```

### 맞지 않는 곳

| # | 사례 | 왜 그런가 | 영향 |
|---|---|---|---|
| 1 | 팀원이 "서브에이전트 줄"이 아니라 **Paseo 자식 세션 줄**로 보인다. 팀원의 provider 서브에이전트(Agent 도구)는 그 밑에 가벼운 줄로 보인다 | 팀원은 Paseo 에이전트이고 `paseo.parent-agent-id`가 있다. 서브에이전트 줄(`server/subagents.ts`)은 provider 이벤트만 다룬다 | 이번 팀처럼 부모가 붙으면 모양은 맞다. 다만 "팀원"과 "그냥 자식 세션"이 구별되지 않는다 |
| 2 | **역할과 팀장 표시가 없다.** 줄 글자는 제목 `structure#B3D9`뿐이고, 팀장 줄은 작업 공간 이름으로 보인다 | Atrium은 `labels`를 트리에서 읽지 않는다(라벨을 읽는 곳은 `client/recent-archive-logic.ts`, `server/delete.ts`의 부모 라벨뿐) | 역할은 제목 규칙에 기대고, 어느 줄이 팀장인지 알 수 없다 |
| 3 | **부모가 빠진 팀원.** 지금까지 이 데몬의 팀원(라벨 `role`) 44개 중 22개에 부모 라벨이 없다. 예: `wks_7d256d5438b370d9`의 `reviewer`·`pane`·`sidebar`·`core`·`designer` 5개 모두, `wks_e981b32b33bb6757`의 6개 중 4개 | `PASEO_AGENT_ID`가 없는 셸이나 옛 판에서 띄운 것으로 보인다(원인은 확인 못 함). 일부는 `paseo.parent-server-id`만 있다 | 그 작업 공간은 뿌리 에이전트가 여럿이라 작업 공간 줄 밑에 팀장과 팀원이 **나란히** 보인다. 팀 플러그인 대시보드도 이 22개는 뿌리로 둔다. 대시보드가 팀장 밑으로 "입양"하는 것은 부모 라벨이 **있는데** 그 부모가 보이지 않는 `role` 에이전트(세션 초기화로 사라진 옛 팀장의 팀원 등)뿐이다(`shared/agent-tree.ts:272` `adopter`: `parentOf(agent) !== undefined` 조건). Atrium은 그 경우도 뿌리로 둔다(`buildTree`가 트리에 없는 부모를 버림) |
| 4 | **보관된 팀원이 팀과 떨어져 보인다.** `research#7C1E`는 0단계 뒤 보관돼 트리에서 사라지고 "최근 보관"에 따로 한 줄로 뜬다 | "최근 보관"은 부모도 보관된 자식만 숨긴다(`recentArchived`). 팀장은 살아 있으므로 숨지 않는다 | 팀 하나를 끝내면 팀장과 함께 보관되므로 부모가 있으면 한 줄로 묶인다. 부모가 없던 팀(사례 3)은 팀원마다 한 줄씩 떠서 3칸을 다 채운다 |
| 5 | **시작 전 역할이 안 보인다.** release는 아직 띄우지 않아 어디에도 없다 | 팀 정의는 저장소 파일에만 있다. Paseo 데이터에는 없다 | 팀이 몇 명인지, 누가 남았는지 사이드바로는 모른다 |
| 6 | **팀원의 실제 작업 위치가 안 보인다.** 팀원은 모두 cwd가 원본 체크아웃(`~/…/atrium`, main)이고, 작업은 셸에서 만든 git worktree(`../atrium-<name>`)에서 한다 | worktree 배지와 색 막대는 에이전트 cwd 기준이다 | 모든 팀원이 main으로 보인다. 사이드바 문제라기보다 팀 운영 방식 문제지만 팀 보기에서 같이 드러난다 |
| 7 | **팀과 팀을 만든 대화가 떨어져 있다** | 팀장은 플러그인 서버가 띄워 부모가 없다. 계획 에이전트의 `proposal-for`는 프로젝트 id만 가리킨다 | 같은 프로젝트의 별개 줄 두 개. 이어 주는 데이터가 없어 Atrium도 이을 수 없다 |
| 8 | **팀장 상태가 일하는 중인 팀과 맞지 않는다.** 팀원 셋이 도는데 팀장은 idle | 팀장은 팀원을 띄우고 턴을 끝낸다 | 펼쳐 두면 팀원 점이 보이므로 괜찮다. 접으면 `useUrgentBelow`가 실행 중을 올려 준다. 큰 문제는 아니다 |
| 9 | 다른 작업 공간의 팀과는 **섞이지 않는다** | 팀은 작업 공간마다 하나이고, Atrium 트리는 작업 공간 줄로 나뉜다 | 팀마다 작업 공간 줄이 따로라 섞이지 않는다(공유 팀은 공유 작업 공간마다 따로 보이고, 그 줄의 이름은 팀 이름이 아니라 그 작업 공간 이름이다). 다만 "팀" 표시가 없어 평범한 작업 공간과 구별되지 않는다 |
| 10 | 팀장 줄을 Atrium에서 보관하면 부모가 붙은 팀원만 같이 보관된다 | Paseo가 부모 밑을 함께 보관한다. 부모가 없는 팀원(사례 3)은 남는다. 팀 파일은 남는다 | 팀 플러그인의 Delete(에이전트 보관 + 파일 삭제)와 결과가 다르다 |

## 3. 팀 정보를 Paseo 데이터만으로 나타낼 수 있는가

| 팀 정보 | 데이터 | 클라이언트에서 읽기 | 빈틈 |
|---|---|---|---|
| 팀이 있는 곳 | 라벨 `workspace-agents=orchestrator`인 보관 안 된 에이전트의 작업 공간 | 됨: `useAgents`의 `labels`, `workspace` | 라벨은 `paseo-agent-team`의 규칙이다. Paseo 표준이 아니다 |
| 팀 이름 | 보통은 팀장 작업 공간의 이름(`PluginWorkspaceSnapshot.title`/`name`)이고 팀 파일 이름도 같다. **공유 팀**(`orchestrator.sharedWorkspaces`)이면 공유 작업 공간마다 팀장이 따로 돌지만, 팀 이름과 파일은 홈 작업 공간(`orchestrator.workspace`)의 것이다 | 공유가 아니면 됨. 공유 팀은 공유 작업 공간의 이름만 보이고, 홈 작업 공간은 팀 파일을 읽어야 안다 | 팀 파일의 `goal`, 공유 여부와 홈 작업 공간은 파일에만 있다 |
| 팀장 | 위 라벨의 에이전트. 한 작업 공간에 여럿이면(세션 초기화) 가장 새 것 | 됨 | |
| 팀원 | 같은 작업 공간의 라벨 `role` 에이전트 | 됨 | 사람이 손으로 띄운 에이전트에 `role`을 붙이면 팀원으로 보인다(문제 아님) |
| 역할 | 라벨 `role`. 제목 `<role>#<id>`의 `<id>`는 같은 역할을 구별한다 | 됨 | |
| 부모 | `parentAgent`(라벨 `paseo.parent-agent-id`) | 됨 | 절반은 비어 있다(사례 3). 같은 작업 공간 + `role` 라벨로 팀장 밑에 붙이는 규칙이 필요하다 |
| 상태 | `status`(initializing·idle·running·error·closed), `requiresAttention`, `attentionReason`, 대기 중 권한(`usePendingPermissions`, Atrium에 있음) | 됨, 실시간 | "맡은 일을 끝냈는지"는 없다. 에이전트 상태뿐이다 |
| 보관된 팀원 | `archivedAt`, 라벨 | 스냅샷에는 없다. `getPaseoClient(hostId).agents.list({ filter: { includeArchived: true, labels } })`로 읽는다(`client/recent-archive.tsx`와 같은 방식) | 목록 구독이 하나 더 든다 |
| 시작 전 역할, 목표, 폴더 | 팀 파일 `.agents/teams/*.json` | 안 됨(클라이언트는 파일을 못 읽는다) | 서버가 프로젝트 루트의 파일을 읽어야 한다 |
| 팀을 만든 대화 | 없음 | 안 됨 | |

SDK 확인 결과:

- 클라이언트 `PluginAgentSnapshot`에 `parentAgent`, `parentAgentId`, `labels`, `metadata`, `status`,
  `requiresAttention`, `attentionReason`, `title`, `workspace`가 있다(`dist/contracts.d.ts`).
  `PluginWorkspaceSnapshot`에는 `labels: string[]`, `parentAgent`, `title`이 있고 `metadata`는 없다.
- 쓰기: `paseo.agents.ref(id).setMetadata(patch)`(호스트에 `entityMetadata`가 있어야 함),
  `agents.create({ labels, metadata })`, 훅 `agent.create.before`가 새 에이전트의 `metadata`를 바꿀 수
  있다. 라벨 바꾸기는 낮은 수준 `DaemonClient.updateAgent`에만 있고 `PaseoApi`에는 없다.
  `metadata`는 "플러그인이 에이전트에 두는 데이터, Paseo는 읽지 않음"이다. 팀 플러그인은 지금
  `metadata`를 쓰지 않는다.
- 클라이언트 `usePaseo()`는 `agents.ref(id).send/archive/setMetadata`를 준다. 그래서 Paseo 수준
  동작은 서버 없이도 부를 수 있다.
- 서버 목록 필터 `filter.labels`가 있다(`FetchAgentsRequestMessageSchema`). 보관된 팀원만 골라 읽을 수 있다.

서브에이전트 줄과 비교:

| | 서브에이전트 줄 | 팀 |
|---|---|---|
| 대상 | provider 안의 서브에이전트(Paseo 에이전트 아님) | Paseo 에이전트 |
| 데이터 | `agent.provider_subagents.update` 이벤트 + 부모 타임라인 tail. 클라이언트 스냅샷에 없음 | 클라이언트 스냅샷에 거의 다 있음 |
| 그래서 | 서버 허브(`server/subagents.ts`)가 스트림 하나를 들고 요약을 구독으로 보낸다 | **서버 허브가 필요 없다.** 순수 함수(`shared/team`)로 스냅샷에서 계산한다. 서버는 팀 파일을 읽을 때만 |
| 트리와의 관계 | `TreeNode`가 아니라 부모에 붙는 부가 데이터 | 팀원은 이미 `TreeNode`다. 팀은 줄에 붙는 표시와 부모 보정이다 |

## 4. 결론과 근거

계획 문서의 질문은 "사이드바가 읽기만 하면 `atrium-agent-team`으로 뗄 수 있다, 실시간 상태나 줄에서 팀
동작이 필요하면 Atrium 안"이었다. 조사 결과:

- **읽기만 하면 된다.** 1판에 필요한 것(팀 표시, 역할, 팀장, 부모 보정, 상태)은 모두 클라이언트 스냅샷에서
  읽는다. 쓰는 것은 없다.
- **실시간 상태는 기준이 되지 않는다.** 스냅샷이 이미 실시간이고 어느 플러그인이든 읽을 수 있다.
- **줄에서 팀 동작은 부르지 않는다.** 팀 동작은 팀 플러그인의 RPC라 부를 수 없고, 다시 만들지 않는다.
- **그래도 Atrium 안에 둔다.** 표시할 곳이 Atrium 트리의 줄이기 때문이다. 위성 플러그인은 Atrium 트리에
  아무것도 넣을 수 없다. 떼면 남는 것은 별도 화면뿐이고, 그것은 팀 플러그인에 이미 있다.

그래서 "나중에 `atrium-agent-team`으로 뗀다"는 계획은 사이드바 팀 보기에는 맞지 않는다. 팀 보기는
서브에이전트 줄처럼 Atrium 트리의 한 기능으로 둔다. 혹시 나중에 팀 전용 화면(대시보드, 팀 만들기)을
Atrium 쪽에서 만들게 되면 그때 그 화면만 위성으로 뗄지 다시 본다.

## 5. Atrium 안 모듈 구조 초안

Toolbox 분리(2단계) 뒤 Atrium 쪽에만 둔다. 공통 파일 목록(`scripts/plugins.ts`)에는 넣지 않는다.

```
shared/team/
  labels.ts      라벨 상수: ROLE_LABEL "role", LEAD_LABEL "workspace-agents",
                 LEAD_VALUE "orchestrator", PLANNER_VALUE "planner", PARENT_LABEL은
                 client/recent-archive-logic.ts의 것을 옮겨 한 곳에 둔다
  model.ts       순수 함수. 스냅샷 목록 → TeamView[]
                   teamsFrom(agents, workspaces): TeamView[]
                   adoptedParents(teams, shown): Map<agentKey, leadKey>
                                                 부모가 없거나 트리에 없는 팀원 → 팀장
                   roleOf(agent): { role, tag } | null             제목 "<role>#<tag>" 해석
  rpc.ts         (2판) team.roster 구독 계약: 프로젝트별 팀 파일 요약(goal, 역할 이름·provider·model)
server/team/
  index.ts       (2판) registerTeam(server): team.roster 처리. 프로젝트 루트의
                 .agents/teams/*.json, .agents/team.json만 읽는다. 쓰지 않는다
  files.ts       (2판) 읽기와 관대한 해석(모르는 칸 무시, 깨진 파일은 오류 한 줄)
client/team/
  index.ts       registerTeam(client): 등록할 기여가 생기면 여기서(1판은 없음, 빈 정리 함수)
  use-teams.ts   useTeams(): useAgents/useWorkspaces로 TeamView[]를 만든다
  team-chip.tsx  줄 안 표시: 역할 칩, 팀장 칩, 작업 공간 줄의 팀 요약
  strings.ts     9개 언어 문구(또는 client/sidebar-strings.ts에 키 추가)
tests/
  team-model.test.ts   실제 데이터 모양의 고정 자료(id·제목은 바꿔서)로 teamsFrom, adoptedParents
```

연결 지점:

- `shared/tree.ts`는 그대로 둔다. `NestedSidebar`가 `agentParent`를 만들 때 `adoptedParents`의 결과로
  팀원의 부모를 팀장으로 바꾼다. 바꾸는 것은 **부모가 없거나, 부모가 트리에 없는**(보관됐거나 지워진
  옛 팀장 등) `role` 팀원뿐이다. "빈 부모 칸만 채움"으로 하면 세션 초기화 뒤 보관된 옛 팀장을 가리키는
  팀원을 놓친다. 그 팀원은 `parentAgent`가 비어 있지 않지만 `buildTree`가 `known.has(parent)`로 연결을
  버려 뿌리가 되기 때문이다. "트리에 없음"은 `buildTree`에 넣는 `agents` 목록(보관 안 된, 배경 아닌
  에이전트)에 없는 것으로 판단한다. 부모가 트리에 있으면 바꾸지 않는다. 같은 프로젝트 조건과 순환
  끊기는 `buildTree`가 그대로 한다.
- 입양한 부모는 트리 표시에만 쓴다. 지금 보관·삭제 대화상자의 "같이 가는 수"는 `countDescendants`
  (`client/nested-sidebar.tsx:1751`)가 `TreeNode` 자식을 세어 만든다(:1933, :1944, :2104, :2114).
  입양을 `agentParent`에 넣으면 입양된 팀원도 여기에 세어지는데, Paseo는 그들을 같이 보관하지 않는다
  (`server/delete.ts` `collectDescendants`는 실제 부모 라벨을 따른다). 그래서 5b에서는:
  - 트리 노드에 입양 표시를 단다. `buildTree`를 고치지 않으려면 `NestedSidebar`가 입양 목록
    (`Set<agentKey>`)을 `ctx`로 넘기고, 세는 함수가 그 키에서 내려가지 않게 한다.
  - `countDescendants`를 `countDescendants(node, adopted)`로 바꿔 입양된 자식과 그 밑을 빼고 센다.
    보관·삭제 대화상자(:1933, :1944, :2104, :2114)는 이것을 쓴다.
  - 같은 이유로 `workspacesEmptiedBy`(`useEmptiedWorkspaces`)와 실행 중 자식 검사
    (`descendantAgents`, 보관 가능 여부)도 입양된 자식을 빼고 본다. 빼지 않으면 입양된 팀원이 남는데도
    작업 공간이 빈다고 하거나, 입양된 팀원이 돌고 있다는 이유로 팀장 보관을 막는다.
  - 접힌 줄의 숨은 줄 수(:2088 `hidden`)는 화면에 그려지는 줄 수이므로 입양된 팀원을 포함해 센다.
  - 더 단단한 방법은 실제 부모 지도(`parent.owner`)로 따로 세는 것이다. 5b에서 둘 중 하나를 고른다.
- `index.client.tsx`·`index.server.ts`에 `registerTeam`을 더한다. 1판은 서버 쪽이 없으므로
  `index.server.ts`는 2판에서 고친다.
- 설정: `sidebarSettings`(device, `shared/sidebar/settings.ts`, 지금은 `collapseParentsByDefault`만 있음)에
  `showTeams: boolean`을 더한다. 켜고 끄는 곳은 사이드바 맨 위 접기 막대(`FoldBar`)의 `ListTree` 메뉴
  (`client/nested-sidebar.tsx:1085-1116`, 지금 "처음부터 접기"가 있는 곳)다.

안전 규칙(모듈):

- 팀 파일과 `.agents/`는 읽기만 한다. 쓰기, 지우기, 이름 바꾸기는 팀 플러그인 몫이다.
- 에이전트에 자동으로 보내거나 보관하지 않는다. 동작은 사용자가 누른 것만, 지금 있는 확인 창을 거쳐 한다.
- 라벨과 팀 파일 내용은 다른 플러그인과 사람이 쓴 값이다. 길이를 자르고(제목처럼 120자) 모르는
  값은 무시한다. 라벨 규칙이 바뀌면 팀 표시만 사라지고 트리는 지금처럼 보여야 한다.
- `metadata`에 팀 정보를 쓰지 않는다(1·2판). 쓰게 되면 키를 `atrium.` 아래에 둔다.

## 6. 화면 초안

### 사이드바 줄

```
▾ atrium
  ▾ ● 플러그인 나누기   [팀 4]  ● 3            main     ← 작업 공간 줄 = 팀장. 팀 요약 칩
      ├ ● structure  #B3D9                     main     ← 역할을 굵게, 태그는 흐리게
      │    ◌ Explore · tree.ts 사용처 찾기               ← 서브에이전트 줄(지금 그대로)
      ├ ● listing    #4E2A                     main
      ├ ● teamdesign #9A51                     main
      ├ ◌ release            시작 전                    ← 2판, 팀 파일이 있을 때만. 흐림, 누를 수 없음
      └ ⌁ 보관된 팀원 1                                  ← 나중 판(5b 질문 4). 1판은 트리에 넣지 않는다
```

- **팀 요약 칩** `[팀 N]`: 팀원 수(보관 안 된 것). 옆의 점과 숫자는 실행 중인 팀원 수. 권한 대기·오류는
  지금 있는 urgent 표시를 그대로 쓴다.
- **팀장 줄**: 작업 공간 줄이 팀장을 대신하면 칩으로 충분하다. 뿌리가 여럿이라 팀장이 따로 줄을
  가지면 `팀장` 칩을 단다.
- **역할 칩**: 제목이 `<role>#<tag>` 규칙이면 역할을 앞에, 태그를 흐리게. 규칙이 아니면 제목 그대로 두고
  역할 칩만 붙인다.
- **보관된 팀원**: 1판은 트리에 넣지 않고 "최근 보관"에만 둔다. 접힌 한 줄(누르면 이름 목록과 되살리기)은
  보관 포함 목록 구독이 드는 나중 판이다(5b 질문 4).
- **입양한 팀원**(부모 라벨이 없거나 부모가 트리에 없는 팀원): 같은 모양으로 팀장 밑에 둔다. 연결선을 점선으로 해 Paseo 부모가
  아님을 보인다.
- **팀 계획 에이전트**(`workspace-agents=planner`): 숨기지 않고 `팀 계획` 칩을 단다. 곧 보관되기 때문이다.
- 다른 작업 공간의 팀은 지금처럼 따로 보인다. 팀 칩이 있어 평범한 작업 공간과 구별된다.

### 패널(분할 보기) 연계

- 팀원 줄을 누르면 지금처럼 그 에이전트를 패널에서 연다(`openInPanes`).
- 팀장 줄 메뉴에 **팀 열기**: 팀장과 실행 중인 팀원을 패널에 나란히 연다. 패널 수 한도를 넘으면
  실행 중인 것부터, 나머지는 열지 않는다(한도와 배치는 5b 질문 7).
- 팀 대시보드는 Atrium이 만들지 않는다. 팀 플러그인의 Agent dashboard·Agent team 패널을 Atrium 메뉴에서
  열 수 있는지는 확인하지 못했다(5b 질문 8). 안 되면 메뉴에 넣지 않는다.

### 세션 그룹과의 관계

- 팀은 그룹이 아니다. 그룹은 사람이 만든 것이고(`shared/session-groups.ts`), 팀은 데이터에서 저절로
  생긴다. 팀이 생겨도 그룹을 자동으로 만들지 않는다.
- 팀장 줄(작업 공간 줄)을 그룹에 넣으면 지금 규칙대로 그 밑 줄이 함께 따라간다. 입양한 팀원도
  트리에서 팀장 밑에 있으므로 같이 따라간다. 이를 위해 입양은 그룹 배치보다 먼저 한다.
- 팀원 한 명만 그룹에 넣는 것은 지금처럼 된다(그 줄과 그 밑만 옮겨 감). 팀 칩은 그룹 안에서도 보인다.

## 7. 5b에서 정할 질문

1. **팀을 알아보는 규칙.** `paseo-agent-team`의 라벨(`workspace-agents=orchestrator`, `role`)에 기대도
   되는가. 기대지 않으면 "자식이 둘 이상인 뿌리 에이전트"처럼 넓은 규칙이 되는데, 역할을 알 수 없다.
   추천: 라벨 규칙에 기대고, 규칙이 바뀌면 표시만 사라지게 한다.
2. **부모 입양을 할 것인가.** `shared/tree.ts`의 "깊이는 부모 관계만"이라는 원칙에 예외가 생긴다.
   대상은 부모가 없거나 부모가 트리에 없는(보관된 옛 팀장 등) `role` 팀원이다. 팀 플러그인 대시보드는
   뒤쪽만 입양하고 부모가 없는 팀원은 뿌리로 두는데, Atrium은 둘 다 입양할지 정한다.
   추천: 둘 다 한다. 팀원 절반에 부모가 없어서, 안 하면 팀 보기의 절반이 깨진다. 점선으로 구별하고,
   보관·삭제 개수와 빈 작업 공간 계산에서는 뺀다(5절 연결 지점).
3. **팀 파일을 읽을 것인가(2판).** 시작 전 역할과 목표를 보이려면 서버가 프로젝트 루트의 `.agents/`를
   읽어야 한다. 이 저장소처럼 `.agents/`가 커밋되지 않는 곳도 있고, 원격 호스트의 프로젝트도 있다.
   추천: 1판은 하지 않는다.
4. **보관된 팀원을 보일 것인가.** 보이려면 보관 포함 목록 구독이 하나 더 든다. "최근 보관"과 겹친다.
   추천: 1판은 "최근 보관"에서 팀장이 살아 있는 팀원을 팀 이름과 함께 보이는 정도로 그친다.
5. **팀장 줄 보관.** 입양한 팀원은 Paseo가 같이 보관하지 않는다. 확인 창에서 입양한 팀원도 같이 보관할지
   묻는가, 아니면 실제 부모만 따르는가. 팀 파일은 어느 쪽이든 남는다고 알려야 하는가.
6. **설정 기본값.** `showTeams`를 처음부터 켤 것인가.
7. **팀 열기.** 패널 수 한도, 배치(팀장 왼쪽 + 팀원 오른쪽 세로 쌓기 등), 이미 열린 패널과의 관계.
8. **팀 플러그인 패널 열기.** `client.openPanel(id, { workspaceId })`로 다른 플러그인의 패널(`team`,
   `agent-dashboard`)을 열 수 있는가. SDK 타입만으로는 알 수 없다. 격리 데몬에서 시험해야 한다.
9. **팀원의 실제 작업 위치(사례 6).** 팀원이 셸에서 만든 worktree를 사이드바가 알 방법이 없다. 팀 운영
   쪽(팀원을 worktree 작업 공간에서 띄우기)으로 풀 것인가, Atrium 범위 밖으로 둘 것인가.
10. **팀과 그것을 만든 대화 잇기(사례 7).** 데이터가 없다. 팀 플러그인에 팀장 `metadata`나 라벨로
    출처를 남겨 달라고 요청할 것인가, 그냥 둘 것인가.
11. **팀 계획 에이전트 표시.** 칩만 달 것인가, 숨길 것인가.

## 8. 확인하지 못한 것

- 화면을 직접 보지 못했다. 사이드바 모습은 데이터와 코드로 추론했다.
- 팀원 절반에 부모 라벨이 없는 원인. `PASEO_AGENT_ID`가 없는 셸, 옛 Paseo 판, 다른 provider의 셸 환경 중
  무엇인지 확인하지 않았다(에이전트를 띄워 봐야 해서 하지 않음).
- `client.openPanel`로 다른 플러그인의 패널을 열 수 있는지(5b 질문 8).
- 클라이언트 스냅샷이 다른 호스트(원격 데몬)의 팀에서도 같은 라벨을 주는지. 이 컴퓨터에는 호스트가
  하나뿐이다.
- 공유 작업 공간(`orchestrator.sharedWorkspaces`)을 쓰는 팀은 이 데몬에 없어 데이터로 보지 못했다.
  팀 플러그인 문서상 작업 공간마다 팀장이 따로 있으므로 팀원 묶기는 위 규칙(작업 공간마다 팀장 하나)으로
  다룰 수 있다. 다만 팀 이름과 파일은 홈 작업 공간의 것이라, 공유 작업 공간에서는 스냅샷만으로 팀 이름을
  바르게 보일 수 없다. 1판은 그 작업 공간의 이름을 보이고, 홈 작업 공간 이름은 팀 파일을 읽는 2판에서 보인다.

## 계획 문서와 달라진 점

- 5a의 결론 기준은 "읽기만이면 `atrium-agent-team`으로 뗄 수 있다, 실시간 상태나 줄에서 팀 동작이
  필요하면 Atrium 안"이었다. 조사해 보니 사이드바는 읽기만 하면 되고 실시간 상태도 어느 플러그인이든
  읽을 수 있지만, **표시할 곳이 Atrium 트리의 줄이라 떼어 낼 수 없다.** 그래서 결론은 "읽기만 하지만
  Atrium 안"이다. 결정 기록의 "에이전트 팀은 Atrium 안 모듈로 시작"과는 맞는다.
- 계획은 `server/team/`을 처음부터 두는 구조였는데, 1판에는 서버가 필요 없다. 서버는 팀 파일을 읽는
  2판에서 생긴다.
- "지금 쓰는 agent team 플러그인"은 Paseo 앱 기능이 아니라 제3자 플러그인 `paseo-agent-team`이다. 팀을
  알아보는 라벨이 이 플러그인의 규칙이라 의존이 생긴다(5b 질문 1).
