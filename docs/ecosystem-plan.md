# Atrium 생태계 나누기 작업 계획

Atrium 한 플러그인에 들어 있는 기능을 "Atrium(중심)"과 "위성 플러그인"으로 나눈다.
나중에 만들 에이전트 팀은 처음에는 Atrium 안의 모듈로 시작한다.

## 원칙

- **꼭 붙어 있어야 하는 기능은 Atrium에, 혼자 쓸모 있는 기능은 위성 플러그인으로.**
- Paseo 플러그인 SDK(0.16.1)에는 플러그인끼리 부르는 통로가 없다. RPC(`invoke`, `subscribe`)는
  자기 플러그인 서버만 부르고, `paseo-plugin.json`에는 의존 플러그인 칸이 없다. 그래서 위성
  플러그인은 **혼자서 완전히 돌아가야 하고**, 연계는 Paseo 데이터를 같이 읽거나 공유 파일을
  "있으면 읽는" 방식으로만 한다.
- 플러그인 id `atrium`은 바꾸지 않는다. 바꾸면 기존 설치 사용자가 업데이트를 받지 못한다.

## 목표 구조

| 플러그인 | id | 담는 기능 |
|---|---|---|
| Atrium | `atrium` | 사이드바 트리, 서브에이전트 줄, 세션 그룹, 접기, worktree 배지, 보관 되살리기, 삭제, 프로젝트 순서·색, 채팅, 패널(분할 보기). 나중에 에이전트 팀 |
| Atrium Toolbox | `atrium-toolbox` (0단계에서 확정) | `/mcp`, `/plugins`, 사용량 한도 |

사용량을 Toolbox에 합치는 이유: `server/usage`가 `server/adapters/{claude,codex,antigravity}`와
`server/core/profiles`를 쓴다. 따로 떼면 어댑터를 두 벌 두게 된다.

저장소 구조(0단계 결과로 고침, 결정 기록 참고):

```
atrium/                       Atrium은 저장소 루트에 그대로 둔다
├─ paseo-plugin.json, index.client.tsx, index.server.ts, client/, server/, shared/
├─ plugins/atrium-toolbox/    Toolbox (마켓플레이스 artifact.pluginPath)
│  ├─ paseo-plugin.json, index.client.tsx, index.server.ts
│  └─ client/, server/, shared/   공통 파일의 복사본 포함
└─ scripts/sync-common        공통 파일을 Toolbox로 복사, 테스트가 같은지 검사
```

- Atrium을 `plugins/atrium/`로 옮기지 않는다. 마켓플레이스 업데이트는 설치 때의 `pluginPath`와
  새 판의 `pluginPath`를 비교해 다르면 `Registry artifact source changed; reinstall to approve the
  new source`로 거부한다(getpaseo/paseo v0.16.1 `managed-source.ts` `assertRegistryArtifactIdentity`).
- `packages/shared/`를 두지 않는다. Paseo 컴파일러는 플러그인 루트 밖, 그리고 루트 안이라도
  `client/`·`server/`·`shared/`·`index.*` 밖의 모듈 import를 거부한다(`compiler-build.ts`
  `directoryTarget`). 그래서 공통 파일은 **Atrium 쪽 파일이 원본**이고 Toolbox에는 같은 상대
  위치에 복사본을 둔다. 복사본이 원본과 다르면 테스트가 실패한다.

## 코드 나누기 기준 (현재 main 기준 조사 결과)

| 지금 위치 | 갈 곳 | 메모 |
|---|---|---|
| `client/toolbox/*`, `shared/toolbox/*`, `server/toolbox.ts` | Toolbox | |
| `server/adapters/*` | Toolbox | |
| `server/core/{adapter,profiles,run-profile,source,stub}.ts` | Toolbox | 어댑터 쪽만 씀 |
| `server/usage/*`, `shared/usage/*` | Toolbox | |
| `server/core/{worktree,pane-layout}.ts` | Atrium | 사이드바·패널만 씀 |
| `server/core/{exec,cwd}.ts` | 공통 | 0단계: `cwd`는 `server/core/worktree.ts:7`도 씀 |
| `server/core/{host-id,paseo-bin}.ts` | Atrium | 0단계: 지금 Atrium만 씀 |
| `client/provider-icons.ts` | 공통 | `client/toolbox`가 씀 |
| `client/look.ts` | 나눔 | 0단계: Toolbox가 쓰는 것은 `palette`, `Palette`, `ROW`, `providerMark`뿐. 이것만 공통 파일(예: `client/theme.ts`)로 떼고, `projectOrderKey`·`WorktreeInfo`에 묶인 나머지는 Atrium에 둔다 |
| 나머지 `client/*`, `server/*`, `shared/*` | Atrium | |
| `docs/toolbox-plan.md`, `docs/antigravity.md`, `docs/usage-monitor.md` | Toolbox | |

테스트 분류:

- Toolbox: `antigravity-*`, `claude-*`, `codex-adapter`, `paseo-native`, `plugin-source`, `profiles`,
  `toolbox-*`(`toolbox-i18n` 포함), `client-toolbox-native`, `usage-*`, `command-display`
  (0단계: `client/toolbox/action-flow.tsx`만 검사)
- 양쪽에 필요: `exec`, `home-guard`, `listing`, `i18n-parity`, `locale-quality`, `runtime-imports`,
  `server-english-strings`, `client-korean-literals`, `client-contributions`, `tests/helpers/*`
  → 공통 검사로 두고 각 플러그인에 대해 돌게 한다. 0단계: `client-contributions`는 Toolbox·패널·배지를
  함께 검사하므로 나누면 Toolbox 등록 검사를 잃지 않게 한다. `i18n-parity`는 지금 Atrium 번역만,
  `locale-quality`는 양쪽 번역을 한꺼번에 읽으므로 대상별로 나눈다. `tests/helpers/client-sandbox.ts`와
  `runtime-imports`는 `process.cwd()`·루트 glob 기준이라 플러그인 루트를 받게 고친다.
- 공통 파일 복사본 검사(새로 만듦): Atrium 원본과 Toolbox 복사본이 같은지.
- 나머지: Atrium

## 단계

```
0 확인 → 1 뼈대 → ┬ 2 Toolbox 분리 → 3 릴리스 체계 → 4 출시(사용자 승인 후)
                  └ 5a 에이전트 팀 설계 ───────────────→ 5b 구현(별도 계획)
```

### 0. 먼저 확인 (코드 없음)

결과에 따라 구조가 바뀌므로 맨 먼저 한다. 결과는 이 문서의 "결정 기록"에 적는다.

- [x] getpaseo/plugins 마켓플레이스가 한 저장소의 하위 폴더를 플러그인 하나로 등록할 수 있는지
      (https://paseo.sh/docs/plugins/publishing.md, getpaseo/plugins 저장소의 기존 등록 예시).
      안 되면 Toolbox는 저장소를 따로 만든다.
      → 지원함(`artifact.pluginPath`, 예: `52216108/next-input`·`52216108/turn-speed`가 한 저장소).
      단 기존 설치의 경로를 바꾸면 업데이트가 거부되므로 Atrium은 루트에 둔다.
- [x] git 소스 설치(`paseo plugin install <git>`)가 하위 폴더를 지원하는지.
      → 지원함. `git:Mr-DooSun/atrium:plugins/atrium-toolbox --ref <tag>`(옛 형식 `--path`).
- [x] 사용량 소스 ID를 어떻게 넘길지. → (a). 결정 기록 참고. 같은 ID를 두 플러그인이 등록하면 나중에 켠 쪽이
      `Duplicate usage source`로 실패한다(RELEASING.md 3절). 안:
      (a) Atrium에서 사용량을 빼는 판과 Toolbox 첫 판을 같은 날 내고 같은 ID 유지,
      (b) Toolbox는 새 ID를 쓰고 Atrium은 한 판 동안 유지 후 제거.
      사용자 설정(계정, 표시 여부)이 ID에 묶여 있는지도 확인한다.
- [x] Toolbox의 id·이름 확정(`atrium-toolbox` / Atrium Toolbox).
      → 마켓플레이스 id `mr-doosun/atrium-toolbox`, 개발판 id `atrium-toolbox-dev`. 겹치는 등록 없음.

완료 조건: 위 네 가지 결정이 "결정 기록"에 적혀 있고 사용자가 확인했다.
(2026-12-07 사용자 확인 완료)

### 1. 뼈대와 공통 코드 (PR 1개, 사용자에게 보이는 변화 없음)

0단계 결과로 고침: Atrium은 루트에 그대로 두고 옮기지 않는다.

- [x] 공통 코드를 정리한다: `client/look.ts`에서 Toolbox가 쓰는 부분(`palette`, `Palette`, `ROW`,
      `providerMark`)을 공통 파일로 떼고 import를 고친다. 공통 목록: `server/core/{exec,cwd}.ts`,
      `client/provider-icons.ts`, 위 공통 테마 파일(목록은 한 곳에 적는다).
- [x] `plugins/atrium-toolbox/` 빈 뼈대와 공통 파일 복사 스크립트·복사본 검사 테스트를 만든다.
      Atrium 쪽 `tsconfig*`, 테스트 glob, `runtime-imports`, `tests/helpers/client-sandbox.ts`,
      `listing` 테스트가 `plugins/`를 섞어 읽지 않고 플러그인 루트를 받아 돌게 한다.
- [x] `package.json` 스크립트를 플러그인별·전체로 돌 수 있게 한다
      (`typecheck`, `test`, `typecheck:tests`).
- [x] 마켓플레이스 패키지 내용이 그대로인지 확인한다(`files`, 루트 manifest). git 설치는 저장소
      전체를 받으므로 `plugins/atrium-toolbox/`가 Atrium 번들에 섞이지 않는지 확인한다.
- [x] 개발판(`atrium-dev`, `../atrium-live`)이 그대로 설치·실행되는지 확인한다.

완료 조건: 전체 typecheck와 테스트 통과, 개발판에서 사이드바·패널·`/mcp`·`/plugins`·사용량이
전과 똑같이 동작.

1단계 결과(PR #57): 공통 목록은 `scripts/plugins.ts`, 복사는 `npm run sync:common`(`-- --check`), 검사는
`tests/common-files.test.ts`(복사본이 같은지, 공통 파일이 공통 밖을 import하지 않는지, 목록에 없는 옛 복사본).
`providerMark`는 원래 `client/provider-icons.ts`에 있어서 `look.ts`에서 뗀 것은 `palette`·`Palette`·`ROW`·`isDark`.
테스트는 `ATRIUM_PLUGIN`으로 플러그인 루트를 고른다(`tests/helpers/plugin-root.ts`). 개발판 확인은 실사용 데몬 대신
격리 데몬(0.19.2)에서 main과 나란히 설치해 비교했다(RPC 30개·사용량 출력 같음, 사이드바·패널·`/mcp`·`/plugins` 열림).
`tests/exec.test.ts` 1건은 이 컴퓨터의 `/usr/local/bin` 권한 때문에 main에서도 EACCES로 실패한다(환경 문제).

이 단계는 파일을 대부분 옮기므로 **다른 코드 작업과 동시에 하지 않는다.**

### 2. Toolbox 분리

- [x] 위 "코드 나누기 기준"대로 `plugins/atrium-toolbox/`로 옮긴다.
- [x] 새 `index.client.tsx`(`registerToolbox`), `index.server.ts`(`registerToolbox`, `registerUsage`).
- [x] 새 `paseo-plugin.json`: 이름, 소개글(검색어: MCP, plugins, marketplace, usage limits,
      Claude Code, Codex, Antigravity, multi-account), 8개 언어 번역, 아이콘, 스크린샷
      (`listing-03-plugins`, `listing-04-install-review`, `listing-05-usage` 옮김), README, OVERVIEW.
- [x] Atrium에서 toolbox·usage 등록을 빼고, 소개글·스크린샷·README·OVERVIEW에서 해당 내용을 뺀다.
- [x] 옮김 안내: 한두 판 동안 Atrium이 "Atrium Toolbox로 옮겼어요"를 알린다(8개 언어). 안내를 언제
      지울지 CHANGELOG에 적는다. 0단계: Paseo는 같은 이름의 플러그인 슬래시 명령이 여럿이면 먼저
      등록된 것만 남기므로(`client-slash-commands/model.ts`) Atrium이 `/mcp`·`/plugins`를 계속 등록하면
      Toolbox 명령을 가릴 수 있다. 그래서 같은 이름 명령은 쓰지 않고 사이드바 알림으로 한다(결정 기록).
- [x] 사용량 ID는 0단계 결정대로.
- [x] `listing` 테스트가 두 플러그인 모두에 대해 돈다.

완료 조건: 두 플러그인을 각각 혼자 켜도, 같이 켜도 모두 정상. 같이 켰을 때 사용량 중복 등록 없음.

2단계 결과(PR #59 코드, #60 소개글): 옮긴 Toolbox 파일은 내용 변경 없는 이름 바꾸기(사용량 ID·계정 키 그대로). Atrium은 서버 RPC 30개→16개, 슬래시 명령 없음.
Toolbox 문서(`toolbox-plan.md`, `antigravity.md`, `usage-monitor.md`)는 `plugins/atrium-toolbox/docs/`로 옮김. 서버 진입점 등록 테스트가 Atrium의 사용량 소스 0개,
Toolbox의 `claude-profiles`·`codex-profiles`를 고정한다. 격리 데몬(0.19.2): Atrium만·Toolbox만·둘 다 정상, 중복 등록 없음.
옛 Atrium(0.15 이하)과 Toolbox를 같이 켜면 데몬이 나중 것을 거부한다(`Duplicate usage source`, 설치 되돌림). 중복 검사는 `contribute` 뒤 데몬에서 일어나
Toolbox 코드로 막을 수 없으므로 "Atrium 먼저 업데이트" 안내로 둔다(결정 기록).

### 3. 릴리스 체계를 플러그인별로

- [x] 플러그인별 버전, CHANGELOG(`plugins/*/CHANGELOG.md`), 태그 규칙
      (예: `atrium-v0.16.0`, `atrium-toolbox-v0.1.0`)을 정한다.
- [x] 개발판 id(`atrium-toolbox-dev`)와 worktree 위치를 정한다.
- [x] `RELEASING.md`를 고친다(역할 표, 실사용 데몬의 운영판·개발판 표, 출시 순서).

완료 조건: RELEASING.md만 보고 두 플러그인을 각각 낼 수 있다.

3단계 결과(PR #61): Atrium CHANGELOG는 루트 `CHANGELOG.md`, Toolbox는 `plugins/atrium-toolbox/CHANGELOG.md`. 태그는 Atrium `vX.Y.Z`(기존 이력 유지),
Toolbox `atrium-toolbox-vX.Y.Z`. 개발판 `atrium-toolbox-dev`는 `../atrium-toolbox-live`의 `plugins/atrium-toolbox`. 첫 분리 출시는 Atrium 먼저,
마켓플레이스 Atrium이 0.16.0 이상을 가리킨 뒤 Toolbox. 그 뒤로는 서로 독립.

### 4. 출시 (사용자 승인 후에만)

- [x] Toolbox 첫 판과 사용량을 뺀 Atrium 판을 0단계에서 정한 순서로 낸다.
- [x] PR 머지 → 버전·CHANGELOG 확정 → 태그·GitHub Release → getpaseo/plugins 등록.
- [x] 등록 전에 두 소개글의 검색성을 점검한다. (등록 전에 점검했다는 기록은 없다. 2026-12-12에 다시 확인했다.)

4단계 결과: 0단계 결정 (a)의 순서대로 냈다.
- Atrium v0.16.0(태그 `v0.16.0` = dcaf5e6, #63)이 먼저 마켓플레이스에 올라갔다.
  getpaseo/plugins 04b06b82(#4690), 2026-12-06 20:09Z.
- 그다음 Toolbox v0.1.0(태그 `atrium-toolbox-v0.1.0` = 8f6b824, #64)을 제출하고(issue #4706, 12-06 22:59Z) 등록했다.
  getpaseo/plugins 3f7518fd(#4707), 12-07 00:05Z. pluginPath `plugins/atrium-toolbox`, 심사 passed.
- Toolbox GitHub Release는 Latest로 표시하지 않았다.
- 마켓플레이스에 올라간 Atrium v0.22.0은 `index.server.ts`에서 사용량 소스를 등록하지 않는다.
  그래서 Toolbox v0.1.0과 같이 켜도 `claude-profiles`·`codex-profiles`가 겹치지 않는다.
- 2026-12-12 검색성 점검(docs/listing-audit.md 1.2절 규칙): Toolbox 소개 한 문장에 RELEASING.md가 요구한 검색어 8개
  (MCP, plugins, marketplace, usage limits, Claude Code, Codex, Antigravity, multi-account)가 모두 있다.
  Atrium 소개는 #112에서 트리 사이드바·분할 보기 중심의 한 문장과 8개 언어 번역으로 다시 썼다.

### 5a. 에이전트 팀 설계 (문서만, 1단계 이후 2~3단계와 동시에 가능)

`docs/agent-team-plan.md`를 쓴다.

- [x] 지금 쓰는 agent team 플러그인과 Atrium 사이드바가 어디서 잘 안 맞는지 실제 사례로 정리.
- [x] 팀 정보(팀 이름, 팀원, 역할, 부모, 상태)를 Paseo 에이전트 데이터(라벨, 메타데이터,
      부모 관계)만으로 나타낼 수 있는지 조사. 서브에이전트 줄(`server/subagents.ts`,
      `shared/subagents/*`)이 데이터를 읽는 방식을 참고한다.
- [x] 결론: 사이드바가 "읽기만" 하면 되면 나중에 `atrium-agent-team`으로 뗄 수 있다.
      실시간 상태나 줄에서 팀 동작 호출이 필요하면 Atrium 안에 둔다.
- [x] Atrium 안 모듈 구조 초안: `client/team/`, `server/team/`, `shared/team/`, `registerTeam`.
- [x] 화면 초안: 사이드바 줄, 패널 연계, 그룹과의 관계.

완료 조건: 사용자가 설계를 확인하고 5b 구현 계획을 따로 세울 수 있다.

5a 결과(PR #58, `docs/agent-team-plan.md`, 사용자 확인): 팀 보기는 읽기만 하지만 Atrium 안 모듈(`team`)로 둔다. 다른 플러그인이 Atrium 트리에
줄을 넣을 방법이 SDK에 없고, 따로 떼면 남는 별도 화면은 지금 쓰는 팀 플러그인에 이미 있다. 5b는 문서의 질문 11개로 따로 계획한다.

## 지켜야 할 것

- RELEASING.md를 따른다. 원본 체크아웃의 `main`에서 작업하지 않고 작업마다 worktree를 만든다.
  PR은 squash 머지, 머지 전 rebase.
- 실사용 Paseo 데몬에서 운영판과 개발판은 한 번에 하나만 켠다.
- 실제 사용자 설정(`~/.claude*`, `~/.codex`, `~/.paseo`)은 읽기만 한다. 설치·삭제 시험은
  임시 홈에서 한다(`plugins/atrium-toolbox/docs/toolbox-plan.md`의 안전 규칙).
- 출시(머지 이후 버전·태그·등록)는 사용자 승인 후에만.

## 결정 기록

| 날짜 | 결정 | 근거 |
|---|---|---|
| 2026-12-07 | Atrium id 유지, Toolbox만 위성으로 분리 | 기존 사용자 업데이트 유지, Toolbox는 사이드바와 주고받는 것이 거의 없음 |
| 2026-12-07 | 사용량은 Toolbox에 합침 | `server/usage`가 어댑터와 `core/profiles`에 의존 |
| 2026-12-07 | 에이전트 팀은 Atrium 안 모듈로 시작 | 플러그인끼리 부르는 통로가 없음 |
| 2026-12-07 | 한 저장소 유지. Atrium은 루트에 두고 Toolbox만 `plugins/atrium-toolbox`(마켓플레이스 `artifact.pluginPath`) | 마켓플레이스는 하위 폴더 등록을 지원(getpaseo/plugins `scripts/lib/record.ts` `pluginPath`, 등록 예 `52216108/next-input`). 하지만 기존 설치의 경로가 바뀌면 업데이트를 거부(getpaseo/paseo v0.16.1 `managed-source.ts` `assertRegistryArtifactIdentity`) |
| 2026-12-07 | `packages/shared` 대신 Atrium 파일을 원본으로, Toolbox에 복사본 + 같은지 검사 | 컴파일러가 플러그인 루트 밖·`client/server/shared` 밖 import를 거부(`compiler-build.ts` `directoryTarget`) |
| 2026-12-07 | Toolbox git 소스는 `git:Mr-DooSun/atrium:plugins/atrium-toolbox --ref atrium-toolbox-v<x>` | Paseo CLI `plugin install --help`(`:plugin/path` 접미사, 옛 `--path`), `plugin-source-reference.ts` |
| 2026-12-07 | 사용량은 (a): `claude-profiles`·`codex-profiles`와 계정 키·window ID를 그대로 Toolbox로. Atrium에서 사용량을 뺀 판을 먼저 내고 Toolbox를 낸다. 안내: Atrium을 먼저 업데이트한 뒤 Toolbox 설치 | 사용량 카드 순서·숨김·사이드바 고정은 플러그인 id가 아니라 `sourceId:account.key`(report ID)에 묶임(paseo app `usage/preferences.ts`, server `usage-sources/index.ts:213`). 같은 ID 중복은 데몬이 거부하므로 중복 카드도 생기지 않음. (b)는 이 설정을 모두 잃음 |
| 2026-12-07 | Toolbox id `atrium-toolbox`, 이름 Atrium Toolbox, 마켓플레이스 id `mr-doosun/atrium-toolbox`, 개발판 `atrium-toolbox-dev` | getpaseo/plugins에 겹치는 등록 없음, id 규칙 충족 |
| 2026-12-07 | 코드 나누기 표 수정: `server/core/cwd.ts` 공통, `host-id`·`paseo-bin` Atrium, `client/look.ts`는 공통 테마 부분만 떼어 냄. 테스트: `command-display` Toolbox, `client-contributions` 공통 | 0단계 import 조사(121파일, 순환 의존 없음) |
| 2026-12-07 | 1단계: 공통 파일 원본은 Atrium, 목록 `scripts/plugins.ts`, 복사본 검사 테스트로 강제. 루트 `tsconfig*`는 `plugins/` 제외, 스크립트는 `:atrium`·`:toolbox`와 전체 | PR #57, 컴파일러 import 경계 |
| 2026-12-07 | 옮김 안내는 같은 이름 슬래시 명령을 쓰지 않음. 한두 판 동안 Atrium 사이드바에 한 번 보이는 "Atrium Toolbox로 옮겼어요" 알림(8개 언어) + CHANGELOG·OVERVIEW | 같은 이름 플러그인 명령은 먼저 등록된 것만 남아 Toolbox `/mcp`를 가릴 수 있음 |
| 2026-12-07 | 옛 Atrium과 Toolbox 동시 켜기는 막지 않고 "Atrium 먼저 업데이트" 안내 | 사용량 소스 중복 검사는 데몬이 `contribute` 뒤 `publishUsageSources`에서 던져 Toolbox 코드(try/catch)로 피할 수 없음(격리 데몬 확인, PR #59). 데몬 내부 파일을 읽는 우회는 판마다 깨질 수 있어 쓰지 않음 |
| 2026-12-07 | 태그: Atrium `vX.Y.Z` 유지, Toolbox `atrium-toolbox-vX.Y.Z`(GitHub Release는 `--latest=false`) | getpaseo/plugins는 태그 형식을 제한하지 않고 태그-커밋 일치만 심사, 업데이트는 commit·pluginPath로 판단. 제출 URL ref에 `/` 금지(PR #61) |
| 2026-12-07 | Atrium CHANGELOG는 루트에 둠(`plugins/*/CHANGELOG.md` 대신) | Atrium이 루트에 남음 |
| 2026-12-07 | 에이전트 팀은 읽기만 하는 Atrium 안 모듈(`team`), `atrium-agent-team`으로 떼지 않음 | SDK에 다른 플러그인이 Atrium 트리에 줄을 넣는 통로가 없음. 별도 화면은 팀 플러그인에 이미 있음(PR #58) |
| 2026-12-12 | Atrium 표시 이름을 `Atrium: Agent Tree Sidebar`로 바꾸고 소개 한 문장을 트리 사이드바와 분할 보기 중심으로 좁힘(번역 8개). id `atrium`은 그대로 | 마켓플레이스 검색이 이름과 소개를 색인하므로 검색어(sidebar, tree, subagent, worktree, split-view, panes)를 이름과 소개에 둠. id를 바꾸면 기존 사용자가 업데이트를 못 받음 |
