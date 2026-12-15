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

## 9. 역할 운영 구조: 같은 역할을 여러 번 띄울 때

위 1~8절은 제3자 플러그인 시절의 5a 조사다. 이 절은 그 뒤에 만든 Atrium 내장 팀(`server/team/`,
`shared/team/`)을 대상으로 한다. 계기는 Nexus 감사 팀(`gmxiz7ra8i63z`)이다. 리드가 `2-E 독립 검증관` 역할로
에이전트 9개를 띄웠는데 9개 모두 리드 바로 밑에 같은 제목으로 붙었고, 끝난 뒤에도 idle로 남았다. 같은 팀에서
`code-auditor`·`feature-checker`도 후속 일 때문에 2개씩 떴다.

근거 자료(모두 이 저장소 안):

- 현황 조사: `docs/qa/team-role-structure/01-current-state.md`(코드 `d5afeed` 기준 `file:line`, Nexus 팀 라벨 표)
- 실험: `docs/qa/team-role-structure/02-experiments.md`와 `evidence-baseline/`, `evidence-a/`~`evidence-d/`
- 실험 조건: 격리 데몬, 시험 저장소 `atrium-team-smoke-fixture`(`593fa90`), 모든 팀이 Codex `gpt-6.2-sol` low.
  과제는 모든 안에서 같았다. "독립 검증 3건(①②③) + ① 담당에게 후속 일 1건(④)".
- 표시: **확인함** = 코드·출력·스크린샷을 직접 읽음. **재현함** = 실험으로 돌려 봄(실험 담당이 돌렸고 이 절의
  작성자가 증거 파일과 스크린샷을 다시 열어 대조함). **추정** = 근거에서 추론했지만 돌려 보지 않음.
- **모든 수치는 안마다 1회 실행이고 근사값이다.** 시간은 "리드 생성 ~ `list_agents` 마지막 갱신"이고, 리드가 받은
  양은 보고 본문의 문자 수다(토큰은 재지 않음). 안마다 역할 구성 지시가 달라 통계적 비교가 아니다
  (`02-experiments.md` "비교 시 한계" 절).

### 9.1 원인 (확인함)

| 원인 | 근거 |
|---|---|
| `team_request_member` 설명이 "Use a new request ID for each unique assignment"라서, 후속 일도 새 ID, 곧 새 에이전트가 된다 | `server/team/tools.ts:111` |
| 요청 ID는 같은 요청을 재시도할 때 중복을 막는 키일 뿐이다. 같은 ID로 다시 불러도 살아 있는 팀원에게 새 일을 보내지 않고, 일이 다르면 `request-conflict`다 | `server/team/operations.ts:568-586` |
| 역할 정의에 "몇 명·다시 쓸지" 칸이 없고, 같은 역할 팀원 수를 보는 검사도 없다 | `shared/team/model.ts:27-34, 393-417` |
| 자기 팀 안에서 팀원 줄 제목은 역할 이름이다. 띄울 때 Paseo 제목도 역할 이름이다. 요청 ID와 맡은 일은 줄에 없다 | `client/team/sidebar-logic.ts:88-93`, `server/team/operations.ts:385` |
| 리드 프롬프트에 "후속 일은 기존 팀원에게 메시지로"라는 말이 없다 | `server/team/operations.ts:142-146` |

별도 발견(재현함, 3회): `team_message.sessionId`에 에이전트 UUID를 넣으면 `session-unavailable`로 실패한다.
기준선 리드, A 리드, 실험 담당 자신이 한 번씩 겪었고, 셋 다 팀 세션 ID로 바꿔 재시도해서 성공했다
(`02-experiments.md` "별도 발견", `evidence-baseline/baseline-leader.json`, `evidence-a/A-leader.json`). 후속 일을
메시지로 보내게 하려면 이 실패부터 없애야 한다.

### 9.2 선택지 비교

| 항목 | 기준선(main) | A. 사이드바 묶기 | B. 역할당 1명 + 재요청 거절 | C. 반장형 | D. 역할별 형태 칸(시제품) |
|---|---|---|---|---|---|
| 에이전트 수(리드 포함) | 4 — 재현함 `evidence-baseline/baseline-latest.json` | 4 — 재현함 `evidence-a/A-final.json` | B-1 2(나머지 2건 거절), B-2 2 — 재현함 `evidence-b/B1-agents.json`, `B2-final.json` | 5(리드·반장·하위 3) — 재현함 `evidence-c/C-final.json` | 5(리드·owner·captain·하위 2) — 재현함 `evidence-d/D-final.json` |
| 사이드바 트리 | 리드 밑에 같은 제목 3줄 — 확인함 `baseline.png` | 리드 밑 `독립 파일 검증 담당 ×3` 묶음. 펼친 줄은 "역할명 · …"으로 잘려 **요청 ID가 안 보임** — 확인함 `A.png` | 리드 밑 1줄 — 확인함 `B.png` | 리드 → 반장 → `검증 담당` 같은 제목 3줄. **구분 문제가 한 단계 아래로 옮겨갈 뿐** — 확인함 `C.png` | 리드 밑 owner·captain, captain 밑 `×2` 묶음. 펼친 줄은 A처럼 잘림 — 확인함 `D.png` |
| 리드가 받은 양 | 보고 4건, 1,055자 — 재현함 | 4건, 951자 — 재현함 | B-2 3건, 883자(추가 지시 제외) — 재현함 | 2건, 2,468자(반장이 모아서 보냄) — 재현함 | 3건, 1,521자 — 재현함 |
| 걸린 시간(근사) | 약 98초 | 약 93초 | B-1 중단. B-1~B-2 약 190초(사람 개입 포함, 비교 불가) | 약 126초 | 약 114초 |
| 검증 독립성 | 3명이 각자 판정 | 기준선과 같음 | **B-1: 리드가 "독립 3명" 목표와 충돌한다며 ③만 하고 멈춤.** 거절 응답에 기존 세션 ID와 "team_message로 보내라" 안내가 모두 있었다. B-2: 한 담당이 ①②④를 차례로 판정해 독립성 없음 — 재현함 `B1-leader.json`, `B2-leader.json` | 하위 3명이 각자 판정. 반장이 모아 요약하므로 리드는 원문 대신 반장의 요약을 받는다 — 재현함 `C-captain.json` | captain 밑 2명은 독립. owner(①·④)는 같은 세션이라 후속 일에서 맥락이 이어짐(의도한 동작) — 재현함 `D-leader.json` |
| 실패·재시도 | agent UUID로 후속 전송 실패 → 세션 ID로 재시도 성공 — 재현함 | 같은 실패와 재시도 — 재현함 | 거절이 의도대로 나옴. 리드가 다음 행동을 고르지 못함 — 재현함 | 계획 에이전트가 첫 제안에서 하위 verifier 역할을 빠뜨려 **사람이 보완함**(1회 관찰) — 재현함 `C-planner.json` | 리드 도구 실패 없음. owner 중복 거절은 시험하지 않음 — 재현함 |
| 동시 실행 한도 | 3명 동시 | 같음 | 직렬이라 1명. idle 담당자에게 보내는 메시지는 한도가 차면 대기 없이 `concurrent-limit` — 확인함(코드) `shared/team/model.ts:420-431`, `operations.ts:633-635` | 반장 + 하위가 자리를 씀. 하위가 idle 반장을 깨울 때도 위와 같은 실패 가능 — 확인함(코드) | owner는 B와 같고 captain은 C와 같음 — 추정 |
| 끝난 에이전트(idle) | 4명 모두 idle로 남음 — 재현함 | 같음. 묶음으로 접을 수는 있음 — 재현함 | 2명 남음 — 재현함 | 5명 모두 남음. 하위가 남은 반장 줄은 보관하려 하면 UI가 막음 — 재현함(`02` C 표) | 5명 모두 남음 — 재현함 |
| 구현 범위 | — | 클라이언트만(서버·저장 파일 변경 없음) — 확인함 시제품 `6e42f3b` | 서버 거절 + 오류 응답 칸 + 프롬프트 — 확인함 시제품 `09eb880` | 위임·부모·트리·깊이 한도는 **이미 있음**(`01` 4절). 프롬프트와 보고 대상 안내만 필요 — 확인함 시제품 `300e5aa`(역할 지시서만) | 스키마 칸 + 마이그레이션 + 계획 프롬프트 + 승인 화면. 시제품 `eeaf853`은 owner 제한만 했고 형태 칸·UI·마이그레이션은 없음 — 확인함 |
| 기존 팀 파일 호환 | — | 영향 없음 | 영향 없음. 다만 기존 팀의 모든 역할이 갑자기 1명으로 묶임 | 영향 없음 | 새 칸이 필요. 저장소 스키마가 strict라 **optional + 기본값이 아니면 저장소 전체가 `storage-corrupt`** — 확인함 `server/team/store.ts:70-76` |

Nexus 팀 실제 기록(확인함, `01` 9절): 팀원 17명 모두 부모가 리드이고 보관 0명이다. `independent-verifier`가 9명,
`code-auditor`·`feature-checker`는 2명씩이다. 기본 누적 한도(20)라면 17명이 이미 한도를 쓰고 있다(추정, 팀
설정 파일은 읽지 않음).

### 9.3 결정: A(고친 판) + 역할별 인원 칸(D 축소판) + 메시지 경로 정리

**사이드바 묶기(A)를 기본으로 하고, 역할마다 "여러 명/한 명"을 고르는 칸을 하나 더한다. 기본값은 "여러 명"이라
지금 동작과 같다. 반장형(C)은 새 형태로 만들지 않고, 이미 있는 위임 허용(`canDelegate`)을 그대로 쓴다.
후속 일이 메시지로 가도록 도구 설명, 리드 프롬프트, `team_message`의 ID 처리를 고친다.**

1. **A(고친 판): 같은 부모 밑 같은 역할을 한 줄로 묶는다.** 묶음 머리 줄은 `역할명 ×N`과 실행·끝남 수를
   보인다. 묶음 안의 줄은 **역할명을 빼고** 요청 ID와 맡은 일 첫 줄을 보인다. 실험에서 묶기·펼치기·접기는
   동작했고(재현함 `A.png`), 문제는 줄이 잘려 ID가 안 보이는 것뿐이었다(확인함 `A.png`, `D.png`). 요청 ID는 이미
   라벨 `atrium.team-session-id`와 팀 기록에 있어 서버를 고칠 필요가 없다(확인함 `server/team/sessions.ts:551-556`).
   A는 B·C·D 어느 안에서도 필요했다. C에서는 반장 밑 3줄이 같았고(`C.png`) D에서도 `×2` 묶음이 생겼다(`D.png`).
2. **인원 칸 `staffing`.** `"pool"`(여러 명, 기본, 일마다 새 에이전트)과 `"single"`(한 명, 후속 일은 메시지)
   두 값이다. B의 거절 규칙은 `single` 역할에만 건다. D 시제품에서 owner에만 1명 제한을 걸었을 때 리드는 실패
   없이 ①·④를 같은 owner에게 보냈다(재현함 `D-leader.json`). B처럼 모든 역할에 걸었을 때는 독립 검증 과제에서
   리드가 멈췄다(재현함 `B1-leader.json`). 그래서 규칙은 역할마다 골라야 한다.
3. **반장형은 새 값으로 두지 않는다.** 부모 관계·트리·깊이 한도는 위임 허용 역할로 이미 된다(확인함
   `01` 4절, 재현함 `C-final.json`). 필요한 것은 두 가지뿐이다. 하나는 하위 팀원 과제에 "누구에게 보고할지"를 서버가
   넣어 주는 것이다. C에서는 이 문장을 사람이 계획 에이전트에게 지시해 넣었다(`02` C 절). 다른 하나는 계획
   에이전트가 언제 위임 역할을 쓸지에 대한 안내다.
4. **메시지 경로를 정리한다.** `team_message`가 에이전트 UUID도 받아 같은 팀의 세션으로 바꾼다(3회 재현한 실패
   제거). `team_request_member` 설명은 "후속 일은 `team_message`"로 바꾼다.
5. **끝난 에이전트는 자동 보관하지 않는다.** "에이전트에 자동으로 보내거나 보관하지 않는다"(5절)와 "idle은 목표
   달성이 아니다"(`docs/agent-team-requirements.md:44`)를 유지한다. 대신 묶음 줄이 실행 중이 없으면 접힌 채
   보이게 해서 화면 부담만 줄인다(추정, 시험하지 않음).

Nexus 팀에 이 규칙을 적용했다면(추정): `independent-verifier`는 독립 판정이 목적이므로 `pool`이라 9명은 그대로지만,
사이드바에는 `2-E 독립 검증관 ×9` 한 줄이 생기고, 펼치면 `w4-verify-pr71`… 같은 요청 ID가 보인다.
`code-auditor`·`feature-checker`를 계획 에이전트가 `single`로 골랐다면 후속 일은 기존 세션으로 갔을 것이다.

### 9.4 버린 안과 이유

| 안 | 버린 이유 | 근거 |
|---|---|---|
| A 단독 | 묶음은 보기만 고친다. 후속 일이 새 에이전트가 되는 원인(도구 설명·프롬프트)과 UUID 전송 실패가 남는다 | 9.1, `A-leader.json` |
| B(모든 역할 1명) | 독립성이 필요한 일에서 구조적으로 막힌다. 거절 응답에 기존 세션 ID와 메시지 안내가 모두 있었는데도 리드는 멈췄다. 완화(B-2)하면 같은 담당이 차례로 판정해 독립성이 없어지고 병렬도 없어진다. 기존 팀의 모든 역할도 바로 1명이 된다 | `B1-leader.json`, `B2-leader.json` |
| C를 기본 구조로 | 에이전트가 1명 늘고(5 대 4), 시간이 가장 길었고(약 126초), 리드가 받은 글이 가장 많았다(2,468자). 계획 에이전트가 하위 역할을 빠뜨려 사람이 보완했다. 반장 밑 줄이 같은 제목이라 A가 따로 필요하다. 하위가 남은 반장은 한 명씩 보관할 수 없다. 위임 허용으로 이미 쓸 수 있으므로 기본으로 강제할 이유가 없다 | `C-final.json`, `C-leader.json`, `C-planner.json`, `C.png`, `server/team/archive.ts:61-74` |
| D 정식판(담당자형/반장형/일회용 세 값) | "반장형"은 위임 허용과 겹치고 "일회용"은 지금 기본 동작이다. 실제로 새 규칙이 필요한 것은 "한 명" 하나다. 세 값을 두면 계획 에이전트가 고를 것과 승인 화면이 늘어나는데, C에서는 계획 에이전트가 역할 하나 빠뜨리는 것도 관찰됐다 | `D-leader.json`, `C-planner.json` |
| 끝난 팀원 자동 보관 | 5절 안전 규칙과 요구사항(`agent-team-requirements.md:44`)에 어긋난다. 리드가 보관하는 도구를 새로 주는 것도 같은 결정을 바꾸는 일이라 이번 범위에서 뺀다 | `docs/agent-team-plan.md:224`, `server/team/tools.ts:107-138` |

### 9.5 구현 범위 초안 (`d5afeed` 기준 줄 번호)

**역할 정의 스키마와 기존 팀 파일 호환**

| 대상 | 바꿀 것 | 기본값·호환 |
|---|---|---|
| `shared/team/model.ts:27-34` `TeamRoleSchema` | `staffing: z.enum(["pool", "single"]).optional()` 추가 | 없으면 `"pool"`로 읽는다. 지금 동작과 같다. 저장할 때 `"pool"`이면 칸을 쓰지 않아 옛 판과 파일을 공유할 여지를 남긴다 |
| `shared/team/model.ts:393-417` `evaluateMemberCreation` 또는 새 함수 | `single` 역할에 살아 있는 팀원(`queued·creating·running·blocked·idle`)이 있으면 막음 사유 `role-has-member`와 그 세션 ID | `failed·missing·archived·removed·cancelled`이면 새로 띄울 수 있다(정책, 9.6에서 검증) |
| `server/team/store.ts:34-46` `migrateRecord` | 변경 없음(optional이라 옛 파일 그대로 통과) | 테스트로 "칸 없는 옛 팀 파일이 `pool`로 읽힌다"를 고정한다 |
| `shared/team/lifecycle.ts:61-74` 복제 | 변경 없음(`composition`을 그대로 복사) | — |
| `client/team/form.ts:90` | 새 역할 기본값 `staffing` 없음(= `pool`) | — |
| `client/team/proposal-overview.tsx:85-100`, `client/team/management-panel.tsx:81-82, 373-374` | 위임·worktree 스위치 옆에 "한 명만(후속은 메시지)" 스위치와 표시. 요구사항 "범위 확대는 사용자 승인"(`agent-team-requirements.md:48`)대로 승인 화면에서 보이고 고칠 수 있어야 한다 | — |
| `client/team/strings.ts` | 9개 언어 문구(스위치, 묶음 `×N`, "끝남 N") | — |

**`team_request_member`·`team_message` 동작과 설명**

| 대상 | 바꿀 것 |
|---|---|
| `server/team/operations.ts:587-593` `requestMember` 새 요청 분기 | `single` 역할 검사. 같은 ID 재시도(:568-586)는 지금 그대로 둔다 |
| `shared/team/operations-rpc.ts:11-19` | 오류 코드 `role-has-member` 추가 |
| `server/team/tools.ts:37-42` `answer` | 오류 응답에 `sessionId`(기존 팀원)와 `guidance`를 실을 수 있게 한다. 지금은 `code`만 싣는다. B 시제품 응답 모양을 따른다(`B1-leader.json`) |
| `server/team/tools.ts:111` 설명 | 아래 문안 |
| `server/team/tools.ts:125` `team_message` 설명 | "sessionId is the team session ID from team_roster (leader.id or members[].id). An agent ID of a session in this team is also accepted." |
| `server/team/operations.ts:652-658` `communicate` | 받는 ID가 같은 팀 세션의 `agentId`와 같으면 그 세션 ID로 바꾼다. 팀 안 `agentId`는 겹치지 않는다(`shared/team/model.ts:223-234`) |

`team_request_member` 새 설명(초안):

> Request a new member of an approved role. Each request starts a new agent with fresh context; use it for work that
> must be judged independently or run in parallel. For follow-up work on something a member already did, send
> team_message to that member's session ID (members[].id in team_roster) instead. Reuse a request ID only to retry the
> same request, never for new work. A role whose staffing is "single" keeps one live member; a request for it returns
> role-has-member with that member's session ID. A request may be queued while the concurrency limit is reached.

**계획 에이전트·리드·팀원 프롬프트**

| 대상 | 바꿀 것 |
|---|---|
| `server/team/operations.ts:135` 계획 에이전트 | "역할마다 staffing을 고른다: 앞 일의 맥락을 이어 가야 하는 역할(구현, 설계 담당 등)은 single, 독립 판정이나 병렬이 필요한 역할(독립 검증 등)은 pool. canDelegate는 일 단위로 하위 팀원을 띄워 모아 보고할 역할에만 주고, 그때는 하위 팀원이 쓸 역할도 승인 역할에 넣는다." C에서 하위 역할을 빠뜨린 관찰(`C-planner.json`)에 대응한다 |
| `server/team/operations.ts:142-146` 리드 | "후속 일은 같은 팀원에게 team_message로 보낸다. 새 팀원은 독립 판정이나 병렬이 필요할 때만 요청한다. 거절 응답의 sessionId로 보낸다." |
| `server/team/operations.ts:147-151, 385` 팀원 | 과제 끝에 "Report to: <부모 세션 ID> (team lead | 요청한 팀원의 역할명)"을 서버가 넣는다. 부모 세션 ID는 `parentMemberId ?? team.leader.id`다. `single` 역할이면 "같은 세션에서 후속 일을 받는다"는 한 문장을 더한다 |

**사이드바 표시**(A 시제품 `6e42f3b`를 바탕으로)

| 대상 | 바꿀 것 |
|---|---|
| `client/team/sidebar-logic.ts:86-110` | 같은 부모 밑 같은 `roleId` 형제를 묶는 표시 전용 노드. `mergedTeamFoldNode`(:107-110)처럼 보관·삭제·끌기에 넘기지 않는다(5절 "입양" 원칙과 같음). 묶음 안의 줄 제목은 요청 ID, 메타는 `task` 첫 줄 |
| `client/team/sidebar.tsx:80-100` | 묶음 머리 줄(`역할명 ×N`, 실행 n·끝남 m), 묶음 안 줄에서 역할명 빼기 |
| `client/nested-sidebar.tsx:472-490, 1526-1565, 1786-1815, 2486-2592` | 묶음 노드 그리기, 접기 키, 접혔을 때 급한 상태 올리기(`useUrgentBelow`) |
| `shared/team/view.ts:70-96` | 필요하면 묶음용 색인. `session.id`와 `task`는 이미 `TeamAgentView`에 있다 |
| 테스트 `tests/client-team-sidebar.test.ts`, `tests/team-view.test.ts` | 묶음 노드가 보관·삭제 개수와 빈 작업 공간 계산에 들어가지 않는지 |

**테스트(먼저 실패하게 쓴다)**: `tests/team-model.test.ts`(칸 없는 옛 파일 = `pool`), `tests/team-operations.test.ts`
(`single` 거절과 sessionId, `pool`은 지금처럼, 같은 ID 재시도는 그대로, UUID로 보낸 메시지가 전달됨),
`tests/team-launch-prompt.test.ts`·`tests/team-flexible-delegation.test.ts`(프롬프트 문장), `tests/team-create-screen.test.ts`(스위치).

**구현하며 정한 정책(PR #105 독립 검증 1차 지적 반영)**

- `single` 역할의 점유자는 역할을 잡고 있는 팀원 중 **가장 최근에 만든 한 명**이다. 점유자가 아닌 같은 역할 팀원(failed가 되어 교체됐거나, missing에서 돌아온 팀원)에게 보내는 메시지는 `role-has-member`로 거절하고 점유자를 안내한다. 그 팀원을 되살려 두 명이 함께 실행되는 일을 막는다. `pool` 역할은 지금처럼 failed 팀원을 메시지로 다시 깨운다.
- 리드 교체 등으로 부모 세션이 바뀌어 **다시는 시작할 수 없는 queued 예약은 역할을 잡지 않는다.** queued 일이 새 부모를 몰래 이어받지 않는다는 기존 규칙은 그대로다(옛 요청 ID 재시도는 `request-conflict`). 그래서 새 리드는 새 요청 ID로 다시 맡긴다. 남은 예약은 사용자가 취소할 때까지 queued로 남지만 실행되지는 않는다. 시작할 수 없는 것이 확실하므로 **누적 한도(totalMembers)에서도 빼서**, 새 리드의 재배정이 한도에 막히지 않게 한다. 이 예약에 보낸 메시지에는 "다시는 시작하지 않는다. 사용자에게 취소(보관)를 요청하고 새 요청 ID로 맡겨라"라고 안내한다.
- 부모가 바뀐 **creating·creation-failed 예약은 역할과 누적 한도를 계속 잡는다.** 생성 결과가 확인되지 않아 SDK 쪽에 이미 세션이 있을 수 있으므로, 점유를 그냥 풀면 중복이 생길 수 있다(추정). 같은 요청 ID 재시도(`request-conflict`)와 retry(`parent-unavailable`)로는 풀리지 않는다. 그래서 안내는 "사용자에게 그 예약의 취소(보관)를 요청한 뒤 새 요청 ID로 맡겨라"이다. 보관은 SDK와 먼저 맞춰 본 뒤 취소하므로 중복 없이 풀린다.
- 살아 있는 팀원이 2명 이상인 역할을 `single`로 바꾸는 구성 변경은 `role-has-member`로 거절한다. 한 명 이하가 될 때까지 사용자가 직접 보관한 뒤 바꾼다(저장하는 동안 팀원을 멈추지 않는다).
- `role-has-member` 응답은 점유자 상태에 맞춰 안내한다. running·blocked·idle이면 `sessionId`와 함께 "`team_message`로 보내라"고 안내한다. 아직 세션이 없으면 `sessionId` 대신 `pendingRequestId`를 준다. 이때 queued면 "자리가 나면 스스로 시작한다"고, creating·creation-failed면 "같은 요청 ID와 과제로 재시도하라"고 안내한다. 세션이 없는 팀원에게 보낸 `team_message`(`session-unavailable`)에도 같은 안내를 붙인다.

### 9.6 실험하지 않은 것과 남은 위험

| 위험 | 지금 아는 것 | 할 일 |
|---|---|---|
| 동시 한도 초과 | idle 팀원에게 보내는 메시지는 한도가 차면 대기 없이 `concurrent-limit`로 실패한다. 새 요청은 대기열에 들어간다. `single`로 후속을 메시지로 돌리면 이 실패가 더 자주 날 수 있다 — 확인함(코드) `shared/team/model.ts:420-431`, `operations.ts:633-635`. 실험 없음 | 구현 후 한도 1로 줄여 재현한다. 오류 응답에 "자리가 나면 같은 messageId로 재시도" 안내를 넣는다(B 시제품 문구) |
| 반장 실패 | 하위 팀원이 실패한 반장에게 보내면 `failed`는 다시 깨워 전달한다. `missing`이면 `member-unavailable`로 실패한다 — 확인함(코드) `shared/team/model.ts:424-426`, `operations.ts:633-635`. 실험 없음 | 반장을 멈춘 상태에서 하위 보고를 보내 본다. 보고 대상 문장에 "닿지 않으면 리드에게"를 넣을지 정한다 |
| 리드 세션 초기화(교체) | 새 리드는 다른 세션 ID다. 옛 리드에게 걸린 대기 요청은 새 리드가 다시 맡겨야 한다(`operations.ts:381-382`). 팀원 과제에 박힌 "Report to: <옛 리드>"가 낡는다 — 확인함(코드). 실험 없음 | 보고 대상이 리드일 때는 세션 ID 대신 "현재 리드(team_roster의 leader.id)"로 적는다. 교체 후 `single` 거절이 새 리드에게도 sessionId를 주는지 시험한다 |
| 보관·삭제 | 묶음 노드는 표시 전용이어야 한다. 하위가 남은 반장은 한 명 보관이 막힌다 — 재현함(UI, `02` C 표), 확인함(코드) `server/team/archive.ts:61-74`. `single` 팀원을 보관하면 새로 띄울 수 있다(설계) | 묶음 줄 메뉴에 보관을 두지 않는다. 묶음을 펼친 상태에서 한 명 보관, 팀 닫기, 최근 보관 표시를 다시 시험한다 |
| 판 되돌리기 | 새 칸이 든 팀 파일을 옛 판 플러그인이 읽으면 strict 스키마라 저장소 전체가 닫힌다 — 확인함(코드) `server/team/store.ts:70-76` | `pool`은 쓰지 않는다(9.5). 릴리스 노트: "역할 하나라도 `single`을 쓰면, 옛 판으로 되돌렸을 때 그 팀만이 아니라 팀 파일 전체(같은 호스트의 모든 팀)를 읽지 못한다" |
| 계획 에이전트의 잘못된 선택 | 독립 검증 역할을 `single`로 고르면 B-1처럼 리드가 멈출 수 있다 — 재현함(B-1, 모든 역할 1명일 때). 역할별 선택에서는 시험하지 않음 | 재실험 과제에 그대로 넣어 계획 에이전트가 검증 역할을 `pool`로 고르는지 본다 |
| 누적 한도 | `pool` 역할은 계속 새로 띄우므로 누적 한도(기본 20)를 쓴다. idle도 센다 — 확인함 `shared/team/model.ts:365-368` | 이번 범위 밖. 한도 도달 시 리드에게 알리는 요구사항(`agent-team-requirements.md:41`)이 아직 구현되지 않았음을 남긴다 |
| 표본 | 안마다 1회, Codex 한 모델, 작은 과제 | 재실험(목표 5단계)은 같은 과제·같은 모델로 기준선과 나란히 비교한다 |

## 10. 자동 팀 감지 (2026-12-14)

- 에이전트 팀 목록은 현재 호스트의 `useAgents` 스냅샷에서 보관되지 않은 뿌리 세션을 찾는다. 뿌리의 상태가 `closed`이면 자동 팀을 만들지 않는다. 같은 호스트에서 `parentAgent`가 이 뿌리를 가리키는 보이는 자식이 하나라도 있으면 자동 팀으로 표시한다. 턴만 끝난 자식(`idle`)은 유지하고 세션이 종료된 자식(`closed`)과 보관된 자식은 제외한다. 작업 공간이 달라도 명시된 부모를 따라 손자 이하를 같은 팀에 붙인다. 역할은 `role` 라벨, 없으면 세션 제목이다. 프로젝트는 팀장 작업 공간을 기준으로 찾는다.
- 부모를 확인할 수 없으면 작업 공간·역할·제목으로 추측하지 않는다. 종료된 세션(`closed`), 보관된 세션, 숨은 도우미(`background`), Atrium 팀 세션(`atrium.team.session` 메타데이터나 라벨, `atrium.team-session-id` 라벨)은 뺀다. 제외된 부모를 건너뛰어 자식을 연결하지 않는다.
- 자식이 없는 뿌리는 `backgroundWork.count`가 양수이거나 공급자 내장 서브에이전트가 실행 중인 동안만 표시한다. 일반 대화 실행이나 완료·실패 기록만으로는 표시하지 않는다.
  - `backgroundWork.count`는 셸·모니터 말고 하트비트도 센다. 하트비트만 있는 세션은 지금 일하는 중이 아니고 팀 화면에도 보일 작업이 없으므로, 수가 양수인 세션만 기존 Paseo 백그라운드 작업 목록(`agent.backgroundWork.subscribe`, 팀 화면이 쓰는 것과 같은 구독)을 열어 셸·모니터 수를 확인한다. 확인된 수가 0이거나 아직 답이 없으면 백그라운드 작업 0으로 본다. 카드와 화면의 "백그라운드 작업 N"도 확인된 셸·모니터 수다(2026-12-14).
- 자동 팀은 매번 다시 계산하며 팀 기록이나 종료 이력을 만들지 않는다. 목록의 현재 탭과 검색에 포함하고, 사이드바 배지에도 포함한다(2026-12-15 변경: 일하는 자동 팀은 업무 수행 중 수에, 팀 밖 세션의 답변 대기는 답변 대기 수에 들어간다). 점과 팀원 수는 팀장을 포함한 Paseo 세션 기준이다. 카드의 상대 시각은 팀장 세션의 마지막 갱신 시각(`updatedAt`)이다. 작업 장부 진행률과 최근 활동은 표시하지 않는다.

### 내장 서브에이전트만 실행하는 단일 세션이 안 보이는 경우

목록은 `useExistingSubagents(hostId)`로 같은 클라이언트의 Atrium 트리 사이드바나 팀 맵이 받은 `sidebar.subagents` 요약을 메모리에서 읽는다. 목록을 열어도 새 서버 구독은 생기지 않는다. 사이드바에서 부모 행을 접어도 요약은 유지된다.

다음 경우에는 내장 활동만 있는 세션이 목록에 나타나지 않는다.

- ‘서브에이전트 줄’ 설정이 꺼져 있거나 요약을 받는 화면이 하나도 열려 있지 않다. 예를 들어 Paseo 기본 사이드바만 쓰고 Atrium 트리와 팀 맵이 모두 닫혀 있을 때다.
- 플러그인 자체 데몬의 호스트를 아직 확인하지 못했거나 다른 호스트의 목록을 보고 있다.
- 첫 요약을 기다리거나 연결이 끊겨 유효한 요약이 없다. 중첩 서브에이전트처럼 [기존 요약에 잡히지 않는 활동](design/subagent-rows.md)도 감지할 수 없다.

이 경우에도 보이는 Paseo 자식이 있거나 해당 뿌리 세션에 실행 중인 셸·모니터가 있으면 스냅샷만으로 표시한다.

### 읽기 전용 운영 화면

목록에서 자동 카드를 누르면 같은 화면에서 호스트와 뿌리 세션으로 팀을 다시 찾는다. ‘팀 목록으로’를 누르면 검색과 목록 선택이 유지된다. 뿌리가 종료·보관되거나 마지막 자식이 종료·보관되고 뿌리에 남은 활동도 없으면 비활성 안내를 보인다. 자식의 턴이 끝나도 그 세션이 보이는 동안은 팀을 유지한다.

- 운영 탭에 상태별 세션 수와 팀 맵을 표시한다. 자세히 보기는 `NodeGraph`, 간략히 보기는 `CompactRoleRow`를 쓴다. 보기 설정과 자동 전환 기준(세션 8개)은 일반 팀과 같다. 팀장은 중립색이고 역할 색은 맵에 처음 나온 순서대로 정한다. 내장 서브에이전트는 소속 세션 옆에 실행 수만 표시한다.
- 노드를 누르면 폭 960px 이상에서는 맵 옆 패널, 그보다 좁으면 시트로 상세를 연다. 같은 부모의 같은 역할을 묶은 노드에서는 각 세션의 제목과 상태를 확인하고 ‘대화 열기’로 이동한다. 구성이나 팀 동작, 메시지 입력은 제공하지 않는다.
- 자동 팀 화면을 열면 스냅샷의 백그라운드 작업 수가 양수인 세션에만 일반 팀의 기존 Paseo 구독(`agent.backgroundWork.subscribe`)을 연결한다. 호스트와 에이전트만으로 읽을 수 있다. 맵 아래 접힌 줄에 실제 셸·모니터 수를 표시하고, 펼치면 세션별 목록과 필터, 명령 상세를 제공한다. 작업이 사라지거나 화면을 나가면 구독을 해제한다. 팀 기록이 필요한 작업 선택·종료 동작은 제공하지 않는다.
