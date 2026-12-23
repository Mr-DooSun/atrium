# Atrium이 없는 호스트 지원 계획

작성 2026-12-23. 대상: 사이드바를 그리는 Atrium(예: Mac mini의 `atrium-dev`)이, Atrium이 설치되지 않은 다른 호스트(예: 맥북 프로)를 다루는 일.
근거는 코드 읽기와 SDK 타입(`@getpaseo/plugin`, `@getpaseo/client` 0.22.4) 읽기다. 두 호스트를 실제로 붙여 돌려 본 것은 아니다.

먼저 끝난 일: dev 판이 정식판 `atrium`만 있는 호스트를 그 설치로 다루기 (#220).

## 1단계: 사이드바 · 세션 (Atrium 없이 되어야 함)

이미 되는 것: 세션 · 워크스페이스 · 프로젝트 목록, 일반 세션 보관(`client/team/remote-archive.ts`), 프로젝트 순서 · 그룹 · 이름(그리는 데몬 파일에 저장), 프로젝트 숨기기, 이름 바꾸기, 답장 · 완료 수, 권한 응답, 워크스페이스 열기, 백그라운드 작업.

| # | 지금 | 고칠 방법 | 크기 |
|---|---|---|---|
| B1 | 호스트 필터에 늘 "?"(팀 상태 알 수 없음). `host-registry.ts` `snapshot()`이 설치 없음을 `unavailable`로 돌리고 `not-installed`는 어디서도 안 씀 (`client/host-attention.ts:46`) | 확인을 몇 번 해도 Atrium 응답이 없는 호스트는 `not-installed`로 두고, 필터에는 문제로 세지 않는다. 확인 중과 설치 없음을 나누는 기준(예: 앱 연결 후 N초)을 정한다 | 작음 |
| B2 | 세션 없는 worktree 워크스페이스 보관이 숨겨짐 (`nested-sidebar.tsx:2761`, `archive.tsx:139-145`) | `getPaseoClient(host).workspaces.ref(id).refresh()`로 dirty · ahead를 먼저 보여 주고, 동의하면 `workspaces.archive(id)`(경고가 오면 `force`). 이 호출은 미리 보기가 아니므로 묻는 것이 먼저다. `!ownHost`일 때 전부 막히는 것(`archive.tsx:141`)도 같이 | 중간 |
| B3 | worktree · 브랜치 배지, 아래 브랜치 수가 없음 (`client/worktrees.ts:34-66`은 자기 호스트만 물음) | `useWorkspaces()` 스냅샷(`kind`, `branch`, `directory`, `projectRootPath`)과 `workspaces.list()`의 `gitRuntime`으로 만든다. detached 배지는 정보가 없어 뺀다 | 중간 |
| B4 | 서브에이전트 행 · 실행 수가 없음 (`client/team/directory-subagents.ts:54-98`이 그 호스트 Atrium 구독에 기댐) | `server/subagents.ts`가 쓰는 공개 API(`observeEvents(["agent.provider_subagents.update"])`, `agents.list`, `timeline.refetch`)와 `shared/subagents/summary.ts`의 저장소를 클라이언트에서 `getPaseoClient(host)`로 돌린다 | 큼 |
| B5 | 다른 호스트 채팅 창이 비어 있음(Atrium이 있어도) (`client/panes/pane.tsx:248`) | `agents.ref(id).timeline.subscribe/refetch`, `.send()`, `shared/chat/convert.ts` 재사용 | 큼 |
| B6 | 세션 삭제 버튼 없음 | SDK에 삭제가 없다(`archive`/`detach`만). 그대로 숨기고 보관을 안내 | 안 함 |
| B7 | 옛 Paseo 호스트에서 일반 채팅 폴더 못 만듦 | SDK로 폴더를 못 만든다. 지금 안내 그대로 | 안 함 |

## 2단계: Atrium이 없는 호스트에서 에이전트 팀

막히는 이유: 팀 기록은 그 호스트 Atrium 서버가 쓰고(`server/team/index.ts:23` `teamStoreFor`가 자기 호스트가 아니면 `host-mismatch`), 팀 도구는 그 호스트 데몬의 `agent.open.before` 훅으로만 붙는다(`server/team/tools.ts:226`). 훅과 `defineAgentTool`은 원격으로 안 된다.

SDK가 주는 것:
- 플러그인 서버의 `context.paseo.hosts.client(serverId)`로 다른 데몬의 `PaseoApi`를 얻는다(그 데몬에 호스트로 등록돼 있고 `workspace.write` 권한이 있어야 함). 앱의 `getPaseoClient(hostId)`도 같은 API.
- `agents.create`에 `labels`, `metadata`, `parent`, `worktree`, `config.mcpServers`(stdio · http · sse, `headers`)를 줄 수 있다.

| 팀 기능 | 원격 가능? | 대신할 것 |
|---|---|---|
| 팀 기록 저장 | A에서 가능 | B의 hostId로 A 디스크에 저장, 자기 호스트 검사 완화 |
| 세션 · 워크스페이스 만들기, 보내기, 타임라인 | 가능 | `createTeamSessionAdapter(paseo, hostId)`에 B의 API를 넘김 |
| 정리 · 보관 | 대부분 가능 | 로컬 파일 · git 명령을 쓰는 곳은 확인 필요 |
| 이미지 첨부 | 안 됨(A의 절대 경로) | `images`로 직접 보냄 |
| 팀 도구(보고, 메시지) | 안 됨 | 아래 설계 |
| 수명 훅(`agent.*.after`) | 안 됨 | A가 B의 에이전트를 구독해 `refreshTeam` |

설계안:
- **가. A가 B를 움직이고, B의 에이전트는 A가 여는 http MCP를 부른다.** 지금 팀 도구를 거의 그대로 유지. 세션마다 토큰을 `headers`에 넣고 A가 토큰 → 팀 · 세션으로 바꾼다(`scopedActor` 대신). 한계: B가 A에 네트워크로 닿아야 함, 토큰이 B 에이전트 설정에 남음, SDK에 MCP 서버 API가 없어 플러그인 안에서 `node:http`로 연다, A 데몬이 떠 있어야 함.
- **나. A가 B를 움직이고, B의 에이전트는 Paseo 기본 `paseo` MCP만 쓴다.** 네트워크 경로 불필요. 한계: 역할별 권한 검사를 서버에서 못 한다(어떤 에이전트든 라벨을 바꿀 수 있음), 라벨 · 글 파싱이 약하다, 공급자마다 기본 MCP가 켜져 있어야 한다.

먼저 확인할 것(작은 실험):
1. A의 플러그인 서버에서 `paseo.hosts.client(B)`가 실제로 열리는가, 권한은 무엇인가.
2. B에서 만든 에이전트에 `config.mcpServers`의 http MCP가 공급자(Claude, Codex)마다 붙는가.
3. B의 에이전트가 기본 `paseo` MCP를 받는가.

실험 결과로 가/나를 고른 뒤 구현 계획을 따로 쓴다.

## 순서 제안
1. B1(작음), B2, B3 — 한 사람이 차례로.
2. B4, B5 — 각각 따로.
3. 2단계 실험 1~3 — 결과를 이 문서에 덧붙임.
