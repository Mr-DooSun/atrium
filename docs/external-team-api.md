# 외부 프로그램용 에이전트 팀 계약 (버전 1)

상태: **버전 1 (2026-12-30 확정). 모두 구현했다.**

**2026-12-31 변경: 토큰 제거.** 출시 전이라 버전은 1 그대로다. 이전 판을 보고 구현하던 쪽은 다음을 고친다.

| 곳 | 이전 | 지금 |
|---|---|---|
| 모든 `external.v1.team.*` 입력 | `token` | `program`: 프로그램이 스스로 정한 고정 이름(3절). `token`을 보내면 `invalid-input` |
| `external.info` 입력 | `{ token? }` | `{}` |
| `external.info` 출력 | `program: { name } \| null` | 없음. `enabled`만 보고 정한다 |
| 오류 | `unauthorized` | 없음. 꺼져 있으면 `disabled`, 이름이 없거나 형식이 틀리면 `invalid-input` |
| `requestId`의 범위, 팀 상한 5개 | 토큰을 받은 프로그램마다 | `program` 이름마다 |
| 사용자가 할 일 | 프로그램을 추가하고 토큰을 옮겨 적기 | 스위치 하나 켜기 |

같은 컴퓨터의 외부 프로그램이 Atrium 에이전트 팀을 만들고, 상태를 읽고, 리드에게 메시지를 보내고, 취소하고, 닫는 방법이다. 이 문서만 보고 부르는 쪽을 구현할 수 있어야 한다. 여기 없는 Atrium의 다른 RPC(`team.*` 등)는 내부용이며 예고 없이 바뀐다.

용어:

- **외부 프로그램**: 이 계약으로 Atrium을 부르는 프로그램.
- **프로그램 이름**(`program`): 외부 프로그램이 스스로 정해 요청마다 보내는 고정 이름. 비밀이 아니며 신원을 증명하지 않는다.
- **프로필**: Paseo에 등록된 제공자 ID. 예시의 `claude`, `claude-second`, `codex-work`는 가상의 이름이다.
- **리드 / 팀원**: 팀을 이끄는 세션 하나와, 리드가 역할에 맞춰 부르는 세션들.

## 1. 한눈에 보기

```text
external.info                 지원 버전과 켜짐 확인
external.v1.team.create       팀을 만들고 바로 시작
external.v1.team.status       상태 읽기
external.v1.team.message      리드에게 메시지
external.v1.team.cancel       모든 세션을 멈춤 (아직 닫지 않음)
external.v1.team.close        세션을 보관하고 팀을 닫음
```

보통의 흐름:

```text
create → status 반복 → (state = completion-pending) → 보고 확인 → close → status 반복 → closed
                     └ 그만두려면 cancel → status 반복 → (state = cancelled) → close → closed
```

- 팀은 부르는 쪽이 정한 `requestId`로 가리킨다. 응답을 못 받았으면 같은 요청을 그대로 다시 보내면 된다. 팀은 하나만 생긴다.
- 오래 걸리는 일(시작, 멈춤, 닫기)은 접수만 하고 바로 답한다. 끝났는지는 `status`로 본다.
- 이 계약으로 만든 팀에는 구성안을 짜는 세션(플래너)이 없다. 구성은 부르는 쪽이 준다.

## 2. 연결과 켜진 판 찾기

새 서버나 포트는 없다. Paseo 데몬의 WebSocket에 붙어 플러그인 RPC를 부른다. 확인한 조합은 Node.js와 `@getpaseo/client` 0.22.4, Paseo 0.22.4다. Paseo 0.23의 출시 노트에 따르면 암호 등으로 보호된 데몬에서 플러그인 RPC를 부르려면 연결에 `daemon.manage` 권한이 필요하다. `DaemonClient`는 이 패키지의 `internal` 경로에 있으므로 버전을 고정해서 쓴다.

```js
import { randomUUID } from "node:crypto";
import { DaemonClient } from "@getpaseo/client/internal/daemon-client";

const client = new DaemonClient({
  url: "ws://127.0.0.1:6767/ws",   // Paseo 설정의 daemon.listen
  clientId: randomUUID(),          // "plugin:"으로 시작하면 데몬이 거절한다
  clientType: "cli",
  // password: "...",              // 데몬에 암호를 건 경우 (타입으로만 확인, 실제로는 시험하지 않음)
});
await client.connect();
```

Atrium은 운영판(`atrium`)과 개발판(`atrium-dev`)의 플러그인 ID가 다르다. 켜진 판을 이렇게 찾는다.

```js
async function findAtrium(client) {
  const running = (await client.listPlugins())
    .filter(p => ["atrium", "atrium-dev"].includes(p.id) && p.enabled && p.status === "running");
  const found = [];
  for (const { id } of running) {
    try {
      const info = await client.invokePluginRpc(id, "external.info", {});
      if (info.status === "ok" && info.versions.includes(1)) found.push({ id, info });
    } catch { /* 이 계약을 모르는 이전 Atrium */ }
  }
  if (found.length !== 1) throw new Error(found.length ? "Atrium 두 판이 함께 켜져 있음" : "지원하는 Atrium이 없음");
  return found[0];
}
```

찾은 뒤에는 `info`를 보고 정한다.

| `info` | 할 일 |
|---|---|
| `enabled`가 `false` | 사용자가 기능을 켜지 않았다. 사용자에게 Atrium 설정에서 켜 달라고 알리고 멈춘다 |
| `enabled`가 `true` | 계속한다 |

- 연결할 때마다 한 번 찾고, `invokePluginRpc`가 예외를 던지면 다시 찾는다. 사용자가 도중에 다른 판으로 바꿀 수 있다. 두 판은 같은 데이터를 쓰므로 바뀐 뒤에도 같은 `requestId`로 이어진다.
- 두 판이 모두 답하면 멈추고 사용자에게 알린다. 함께 켜 두는 것은 지원하는 구성이 아니고, 순서를 지키는 잠금도 판마다 따로다.
- 모르는 메서드, 꺼진 플러그인, 끊긴 연결은 응답이 아니라 **예외**로 온다. 예외 문장은 Paseo가 정하므로 내용으로 분기하지 않는다.
- 팀은 연결한 데몬의 컴퓨터에서만 만든다. 그 데몬에 연결된 다른 호스트에는 만들 수 없다.

### 시간 제한

데몬은 플러그인 RPC를 30초 뒤 실패로 끝낸다. 클라이언트의 기본 제한은 60초다. **시간 초과와 끊김은 실패가 아니라 "모름"이다.** 일이 이미 접수됐을 수 있으므로 새 ID를 만들지 말고 같은 요청을 다시 보낸다.

## 3. 허용과 프로그램 이름

기본은 꺼짐이다. 사용자가 Atrium 설정의 "외부 프로그램"에서 스위치를 켜면 이 컴퓨터의 외부 프로그램이 이 계약을 쓸 수 있다. 프로그램마다 따로 켜고 끄지는 않는다.

- 꺼져 있으면 `external.info`를 뺀 모든 요청이 다른 검사보다 먼저 `disabled`로 거절된다.
- 꺼짐에서 켜짐으로 바뀌면 Paseo 알림을 보낸다.
- 사용자가 끄면 다음 요청부터 거절된다. 이미 접수한 시작·취소·닫기는 끝까지 하고, 도는 팀은 멈추지 않는다. 그 뒤로는 사용자가 Atrium 화면에서 다룬다. 한도 전환과 한도 뒤의 자동 재개는 끈 순간부터 하지 않는다. 다시 켜면 같은 이름과 `requestId`로 이전 팀을 다시 볼 수 있다.

### 프로그램 이름

`external.info`를 뺀 모든 요청에 `program`을 넣는다. 소문자로 시작하고 소문자, 숫자, 하이픈만 쓰는 1~60자다(`^[a-z][a-z0-9-]*$`). 예: `sample-runner`.

- **신원 확인이 아니라, 여러 프로그램의 팀이 실수로 섞이지 않게 나누는 값이다.** `requestId`와 팀 상한은 이름마다 따로이고, 다른 이름으로 만든 팀은 `not-found`다.
- **바꾸지 않는 고정값으로 쓴다.** 이름이 바뀌면 이전 팀을 찾지 못하고(`not-found`), 같은 `requestId`로 `create`를 다시 불러도 있는 팀을 돌려주지 않고 **같은 일을 하는 팀을 하나 더 만든다.** 버전, 실행 번호, 컴퓨터 이름처럼 바뀌는 값을 이름에 넣지 않는다.
- 다른 프로그램과 겹치지 않을 이름을 고른다. 두 프로그램이 같은 이름을 쓰면 서로의 팀을 읽고, 취소하고, 닫을 수 있다.

### 자동 승인의 범위

이 계약으로 만든 팀만 사용자 승인 없이 시작하고 닫는다. 사람이 만든 팀은 어떤 이름으로 불러도 `not-found`이고, 그 승인 절차는 그대로다. 사용자는 외부 프로그램이 만든 팀도 화면에서 보고, 말을 걸고, 멈추고, 닫을 수 있다.

### 막는 것과 못 막는 것

**이 계약에는 부르는 쪽이 누구인지 확인하는 장치가 없다.** 스위치를 켜면 Paseo 데몬에 붙을 수 있는 모든 프로세스가 쓸 수 있다.

| | |
|---|---|
| 막는다 | 스위치가 꺼져 있을 때 이 계약을 쓰는 것 |
| 막는다 | 이 계약으로 사람이 만든 팀을 읽고 바꾸는 것 |
| 실수만 막는다 | 다른 프로그램의 팀을 건드리는 것. 이름을 똑같이 적으면 된다 |
| 실수만 막는다 | 팀을 너무 많이 만드는 것. 상한은 이름마다라서 이름을 바꾸면 피할 수 있다 |
| 못 막는다 | 데몬에 붙을 수 있는 프로세스가 Atrium의 **내부 RPC**로 직접 팀을 만들고 승인하는 것. 이 계약 이전부터 그랬고 스위치와 무관하다 |
| 못 막는다 | 그런 프로세스가 설정 화면이 쓰는 RPC를 불러 **스스로 스위치를 켜는 것**. 알림으로 드러날 뿐이다 |
| 못 막는다 | 같은 사용자 권한의 프로세스가 Atrium의 파일을 고치는 것 |

Paseo 0.22.4는 플러그인에 RPC를 넘길 때 부른 쪽의 정보를 주지 않는다. `clientId`와 `clientType`도 부르는 쪽이 정하는 값이다. Paseo 0.23은 RPC 처리기에 `account`와 `origin`을 주지만, 암호 없는 데몬에서 외부 스크립트가 훅에 남긴 값은 모두 소유자(`owner`)였다(RPC 처리기에서는 확인하지 않음). 그래서 Atrium은 화면에서 온 호출과 다른 프로세스의 호출을 구별할 수 없다. 데몬에 아무나 붙지 못하게 하려면 Paseo의 데몬 암호를 쓴다. 암호는 연결 전체에 걸리며 외부 프로그램도 알아야 한다.

스위치를 켜면 외부 프로그램이 이 컴퓨터에서 **사람이 지켜보지 않는 에이전트를 실행할 수 있다.** `mode`를 비우면 권한을 묻지 않고 실행하는 모드로 시작한다. 설정 화면은 스위치 옆에서 이 점을 알린다.

## 4. 공통 규칙

### 요청과 응답

입력과 출력은 JSON 객체다. 모든 응답에 `status`가 있다.

```ts
type Ok<T> = { status: "ok" } & T;
type Failure = {
  status: "error";
  code: string;          // 11절
  retryable: boolean;    // 같은 요청을 그대로 다시 보내면 될 수 있는가
  fields?: string[];     // 문제가 된 입력의 위치. "invalid-input", "profile-unavailable",
                         // "model-unavailable"에 있다. 값은 싣지 않는다
};
```

오류에는 원본 오류 문장, 파일 경로, Paseo SDK의 오류가 들어가지 않는다.

### ID

`requestId`, `messageId`, 역할의 `id`는 `[a-zA-Z0-9_-]`로 된 1~128자다.

- `requestId`는 **`program` 이름마다 따로**다. 다른 이름으로 같은 값을 써도 겹치지 않는다.
- 한 번 쓴 `requestId`는 그 팀이 닫히거나 기록이 지워져도 다시 쓸 수 없다. 새 팀에는 새 ID를 쓴다.
- 부르는 쪽은 `create`를 보내기 **전에** `requestId`를 저장해 둔다.

### 버전

- 메서드 이름의 `v1`이 큰 버전이다. 기존 호출을 깨는 변경은 `v2`로 새로 만들고, `external.info`의 `versions`에 지원하는 버전을 모두 싣는다.
- 버전 1 안에서는 **응답 필드, 열거값, 오류 코드, 선택 입력이 늘 수 있다.** 있던 것의 뜻을 바꾸거나 없애지 않는다.
- 부르는 쪽은 모르는 응답 필드를 무시한다. 모르는 값은 이렇게 다룬다.

| 모르는 값 | 다루는 법 |
|---|---|
| `state` | 끝나지 않은 상태로 보고 계속 읽는다. 닫거나 새로 만들지 않는다 |
| `outcome` | 완료로 치지 않는다 |
| `questions[].kind` | 사람에게 보여 준다 |
| 오류 `code` | `retryable`만 보고 정한다 |
| `limit.state` | 사람을 기다리는 것으로 본다 |

- 반대로 **입력의 모르는 필드는 거절한다**(`invalid-input`). 부탁한 것이 조용히 무시되지 않게 하기 위해서다. 새로 생긴 선택 입력은 `external.info`의 `features`에 이름이 있을 때만 보낸다.

## 5. `external.info`

```ts
입력: {}
출력: Ok<{
  versions: number[];              // 예: [1]
  enabled: boolean;                // 사용자가 기능을 켰는가
  features: string[];              // 예: ["limit-resume", "limit-retry", "profile-switch"]
  hostId: string;
}>
```

| `features`의 값 | 뜻 |
|---|---|
| `profile-switch` | 한도 때 다음 프로필로 바꾼다. 연결된 Paseo가 지원할 때만 있다 (0.23.0 이상) |
| `limit-resume` | 한도가 풀린 뒤 스스로 이어 간다 |
| `limit-retry` | 풀리는 시각을 모르는 한도도 간격을 두고 스스로 다시 시도한다. 없으면 `reset-unknown`인 세션은 사람이 손대야 이어진다 |

Paseo를 올리면 값이 늘 수 있으므로 연결할 때마다 다시 읽는다.

## 6. `external.v1.team.create`

팀을 만들고 시작을 접수한다.

```ts
입력: {
  program: string;                 // 3절의 고정 이름
  requestId: string;
  project: { id: string } | { path: string };
  name: string;                    // 1~200자. 화면의 팀 이름, 브랜치 이름의 재료
  goal: string;                    // 팀의 목표. 리드와 팀원 모두에게 전해진다
  lead: { instructions?: string; ai: Ai };
  roles: Role[];                   // 빈 배열이면 리드 혼자 일한다
  members: {                       // 인원 상한
    concurrent: number;            // 동시에 일하는 팀원 수 (리드 제외)
    total: number;                 // 팀이 끝날 때까지 만들 수 있는 팀원 수
    delegationDepth?: number;      // 팀원이 다시 팀원을 부르는 깊이. 기본 1 (리드만 부름)
  };
  profiles: Profile[];             // 쓸 수 있는 프로필. 앞에 있을수록 먼저 쓴다. 1개 이상
}

type Ai = {
  profile: string;                 // profiles에 있는 id
  model?: string;                  // 없으면 그 프로필의 기본 모델
  reasoning?: string;              // 없으면 모델의 기본값
  mode?: string;                   // 없으면 사람이 지켜보지 않아도 되는 모드
};
type Role = {
  id: string;                      // 팀 안에서 하나뿐
  name: string;                    // 1~200자
  instructions: string;
  ai: Ai;
  staffing?: "single" | "pool";    // 기본 "single": 한 명이 이어서 맡음. "pool": 요청마다 새 팀원
  canCreateWorktree?: boolean;     // 기본 false
  canDelegate?: boolean;           // 기본 false
};
type Profile = {
  id: string;
  model?: string; reasoning?: string; mode?: string;  // 한도 때 이 프로필로 넘어가면 쓸 설정
};

출력: Ok<{ created: boolean; team: Team }>            // Team은 7절
```

예:

```json
{
  "program": "sample-runner",
  "requestId": "job-20261230-001",
  "project": { "path": "/Users/me/code/sample" },
  "name": "로그인 오류 고치기",
  "goal": "로그인 화면이 빈 비밀번호를 받아들이는 문제를 고치고 시험을 추가한다. PR까지만 만든다.",
  "lead": { "instructions": "검토가 끝난 뒤에 완료를 보고한다.", "ai": { "profile": "claude" } },
  "roles": [
    { "id": "build", "name": "구현", "instructions": "고치고 시험을 추가한다.", "ai": { "profile": "claude" } },
    { "id": "review", "name": "검토", "instructions": "구현에 참여하지 않고 확인한다.", "ai": { "profile": "codex-work" } }
  ],
  "members": { "concurrent": 2, "total": 4 },
  "profiles": [{ "id": "claude" }, { "id": "claude-second" }, { "id": "codex-work" }]
}
```

규칙:

- **프로젝트**는 Paseo에 이미 등록되어 있어야 한다. `path`는 등록된 프로젝트의 루트와 같은 폴더여야 하며, 하위 폴더나 그 프로젝트의 worktree는 받지 않는다. 없으면 `project-not-found`이고 새로 등록하지 않는다. ID는 `client.listProjects()`의 `projectId`다.
- Git 프로젝트면 프로젝트 폴더에 **지금 체크아웃된 커밋**에서 팀 전용 브랜치(`atrium-team/…`)와 worktree를 만든다. 커밋하지 않은 변경은 들어가지 않는다. Git이 아닌 폴더면 그 폴더에서 바로 일한다.
- **크기 상한**을 넘으면 `invalid-input`이다. 글자 수는 JavaScript 문자열의 `length`다.

| 필드 | 상한 |
|---|---|
| `name`, `roles[].name` | 200자. 공백만으로는 안 된다 |
| `goal` | 50,000자. 공백만으로는 안 된다 |
| `lead.instructions`, `roles[].instructions` | 각 20,000자 |
| `roles` | 20개. `id` 중복은 안 된다 |
| `profiles` | 1~20개. `id` 중복은 안 된다 |
| `ai`와 `profiles`의 `model`, `reasoning`, `mode` | 각 200자 |
| `project.id`, `project.path` | 각 4,096자. `path`는 **절대 경로**만 된다. 상대 경로와 `~`는 `invalid-input`이다 |
| `members.concurrent` | 0~20의 정수 |
| `members.total` | 0~100의 정수 |
| `members.delegationDepth` | 1~5의 정수 |
| 입력 전체 | UTF-8 JSON으로 1 MiB |

  Paseo의 전송 한계(로컬 WebSocket 메시지 100 MiB)는 이보다 훨씬 크다. 목표는 리드와 모든 팀원의 첫 지시에 들어가므로 상한보다 짧을수록 좋다. 긴 자료는 저장소의 파일로 두고 위치를 적는다.
- `lead.ai.profile`과 모든 `roles[].ai.profile`은 `profiles`에 있어야 한다. 없으면 `invalid-input`이다.
- `mode`를 비우면 프로필이 제공하는 "묻지 않고 실행" 모드를 쓴다. 그런 모드가 없으면 프로필의 기본 모드를 쓰며, 이때는 권한을 묻느라 팀이 멈출 수 있다.
- 이름마다 끝나지 않은 팀은 **최대 5개**다. 되풀이하는 버그 같은 실수를 막는 장치다. 넘으면 `team-limit`이며 팀을 만들지 않는다. 있는 `requestId`를 다시 부르는 것은 세지 않는다.
- `created`는 이 호출이 팀을 새로 접수했으면 `true`, 이미 있던 팀이면 `false`다. 부르는 쪽의 동작은 어느 쪽이든 같다.
- 팀 시작은 응답 뒤에 이어진다. 처음 응답의 `state`는 보통 `starting`이다.

### 검사 순서

1. 스위치가 켜져 있는가
2. 입력의 형식과 크기
3. 이미 있는 `requestId`인가. 있으면 아래 표대로 답하고 끝낸다
4. 새 요청일 때만: 프로젝트, 프로필과 모델, 팀 수 상한

- 있는 팀을 다시 부를 때는 그사이 프로필이 꺼졌거나 상한에 닿았어도 그 팀을 돌려준다.
- 1~4에서 거절된 `create`는 `requestId`를 쓴 것으로 치지 않는다. 고쳐서 같은 ID로 다시 보낼 수 있다.

### 같은 요청 ID로 다시 부르기

| 상황 | 결과 |
|---|---|
| 내용이 같음 | 있는 팀을 돌려준다. 시작이 끊겼거나 실패했으면 이어서 시도한다 |
| 내용이 다름 | `request-conflict`. 있는 팀은 바뀌지 않는다 |
| 이미 닫힌 팀 | 닫힌 팀을 돌려준다. 다시 시작하지 않는다 |
| 사용자가 기록을 지운 팀 | `team-removed` |

- "내용"은 입력 전체다. 객체의 키 순서는 상관없고 배열의 순서는 상관있다. 생략한 필드와 기본값을 적은 필드는 **다른 내용**이다. 처음 보낸 입력을 저장해 두었다가 그대로 다시 보낸다.
- 만드는 도중 연결이 끊기거나 Atrium·데몬이 다시 시작해도 팀은 하나다. 팀 ID를 `program`과 `requestId`로 정하고, 팀을 만들기 전에 요청을 먼저 기록하기 때문이다. 끊긴 시작은 다음 `create`나 `status`가 이어 간다.
- 예외가 하나 있다. 팀의 작업 폴더를 만드는 바로 그 순간에 데몬이 강제로 죽으면 Paseo가 결과를 알 수 없게 되어, 그 팀은 끝내 시작할 수 없다. `startProblem`이 `start-interrupted`(`retryable: false`)로 알린다. **`cancel`한 뒤 새 `requestId`로 다시 만든다.** Atrium은 짐작으로 두 번째 폴더를 만들지 않는다. 저장소에 `atrium-team/…` 브랜치 하나와, 때에 따라 그 브랜치의 worktree 폴더가 남을 수 있다. 에이전트가 시작되기 전이라 그 안에 작업은 없다. Atrium이 자동으로 지우지 않으므로 필요 없으면 사용자가 Git으로 지운다.

## 7. `external.v1.team.status`

```ts
입력: { program: string; requestId: string }
출력: Ok<{ team: Team }>
```

세션의 실제 상태를 Paseo에서 다시 읽고 답한다. 팀이 하는 일은 바꾸지 않지만, 이미 접수한 시작·멈춤·닫기가 끊겨 있으면 이어 간다.

```ts
type Team = {
  requestId: string;
  teamId: string;                  // 화면과 기록에서 쓰는 ID. 부를 때는 requestId를 쓴다
  name: string;
  project: { id: string; path: string | null };
  state: State;
  outcome: "completed" | "cancelled" | "ended-by-user" | null;  // closed일 때만 값이 있다
  startProblem: { code: string; retryable: boolean } | null;
  createdAt: string; updatedAt: string; closedAt: string | null; // ISO 8601 UTC
  tasks: TaskSummary;
  questions: Question[];
  report: { id: string; text: string } | null;
  workspace: Checkout | null;      // 팀 전용 worktree. 아직 없거나 이번에 확인하지 못하면 null
  worktrees: Checkout[];           // 팀원용으로 따로 만든 worktree
  sessions: Session[];
  limit: Limit | null;
  close: { ready: boolean; blockedBy: string[] };
};
```

### `state`

| 값 | 뜻 | 다음 |
|---|---|---|
| `starting` | 접수됨. 리드가 아직 준비되지 않음 | `active` |
| `active` | 진행 중 | `completion-pending` |
| `paused` | **사용자가** 화면에서 멈춤 | 사용자가 다시 시작하면 `active` |
| `completion-pending` | 리드가 완료를 보고함. `report`가 있음 | `close`하면 `closing`. 리드가 다시 일하면 `active` |
| `cancelling` | 취소를 받아 세션을 멈추는 중 | `cancelled` |
| `cancelled` | 모두 멈춤. 세션은 아직 보관되지 않음 | `close`하면 `closing` |
| `closing` | 세션을 보관하는 중 | `closed` |
| `closed` | 끝. 더 바뀌지 않는다 | 없음 |

- **세션이 쉰다고 완료가 아니다.** `completion-pending`만 완료 보고다.
- `completion-pending`은 되돌아갈 수 있다. 사용자나 부르는 쪽이 리드에게 말을 걸거나 리드가 일을 더 시작하면 `active`가 되고 `report`는 `null`이 된다.
- `report.id`는 보고할 때마다 새로 정해진다. 글이 앞의 보고와 똑같아도 다르며, 다시 읽거나 데몬이 다시 시작해도 바뀌지 않는다.
- 사용자가 화면에서 직접 닫으면 부르는 쪽이 `close`하지 않아도 `closed`가 된다. `outcome`은 완료 보고를 받아들여 닫았으면 `completed`, 취소를 거쳤으면 `cancelled`, 보고 없이 끝냈으면 `ended-by-user`다.
- `starting`에서 멈춰 있으면 `startProblem`을 본다. `retryable`이면 `create`를 그대로 다시 보내 이어 가고, 아니면 `cancel`한 뒤 고쳐서 새 `requestId`로 만든다. `start-interrupted`는 내용을 고칠 필요 없이 새 `requestId`면 된다. 코드는 11절의 것을 쓴다.
- 리드가 첫 턴부터 사용 한도에 걸리면 `state`는 `starting`에 머물고, `limit`에 값이 있으며 `startProblem`은 `null`이다. 취소하지 말고 기다린다. 한도가 풀리거나 프로필이 바뀌면 시작을 이어 간다.

### `tasks` (장부 요약)

```ts
type TaskSummary = {
  total: number;
  counts: { todo: number; in_progress: number; blocked: number; review: number; done: number; dropped: number };
  items: { id: string; title: string; status: string; sessionId: string | null }[];  // 최대 300개
};
```

메모, 완료 기준, 산출물은 싣지 않는다.

### `questions` (사람을 기다리는 물음)

```ts
type Question = {
  id: string;
  kind: "permission" | "question" | "plan" | "lead-idle";
  sessionId: string;
  text: string;                    // 최대 4000자. 잘리면 끝에 "…"
  options: string[];               // 고를 것이 있으면
};
```

| `kind` | 뜻 | 답하는 곳 |
|---|---|---|
| `permission` | 도구 실행 권한을 묻는다 | Paseo에서 사람이 |
| `question` | 세션이 답을 고르거나 적어 달라고 한다 | Paseo에서 사람이 |
| `plan` | 계획을 승인해 달라고 한다 | Paseo에서 사람이 |
| `lead-idle` | 팀 전체가 쉬는데 리드가 완료를 보고하지 않았다. `text`는 리드의 마지막 말 | 사람이 Paseo에서, 또는 `message`로 |

버전 1에는 앞의 셋에 답하는 메서드가 없다. 사용자에게 Paseo에서 답해 달라고 알린다. `lead-idle`은 글로 물은 것인지 그냥 멈춘 것인지 Atrium이 구별하지 못하므로 `text`를 사람에게 보여 주는 것이 안전하다.

### `workspace`, `worktrees`

```ts
type Checkout = {
  branch: string | null;           // 아래 설명. Git이 아니거나 읽지 못하면 null
  path: string | null;
  state: "pending" | "present" | "removed";
};
```

`removed`는 폴더가 정리됐다는 뜻이다. 브랜치는 남아 있다.

`workspace` 전체가 `null`인 것은 폴더가 없어졌다는 뜻이 아니다. 아직 만들지 않았을 때뿐 아니라, Paseo가 3초 안에 답하지 않거나 답하지 못했을 때도 `null`이다. 다음 `status`에서 다시 나올 수 있으므로, `null`을 한 번 받았다고 폴더가 없어진 것으로 보지 말고 앞서 받은 값을 그대로 둔다. Atrium이 정리했거나 사용자가 Paseo에서 작업 공간을 지웠으면 `state`가 `removed`다. 누가 폴더만 직접 지우면 `state`는 `present`로, `path`는 그대로 남고 `branch`가 `null`이 되므로, `present`라고 폴더가 반드시 있는 것은 아니다.

`branch`의 뜻은 자리마다 다르다.

| | `branch` |
|---|---|
| `workspace` (`present`) | **그 폴더에 지금 체크아웃된 브랜치.** 에이전트가 브랜치를 바꾸면 따라 바뀌며, 최대 5초 늦을 수 있다. 체크아웃된 브랜치가 없거나(detached HEAD), Git이 아니거나, 제때 읽지 못하면 `null`이다. 읽지 못한 것은 다음 `status`에서 다시 나올 수 있으므로, `null`을 한 번 받았다고 브랜치가 없어진 것으로 보지 않는다 |
| `workspace` (`removed`) | 팀을 만들 때의 브랜치. Atrium은 만들 때의 브랜치가 체크아웃된 폴더만 정리하므로, 정리할 때 체크아웃돼 있던 브랜치이기도 하다. 사용자가 작업 공간을 직접 지웠으면 `branch`와 `path`가 모두 `null`이다 |
| `worktrees[]` | 상태와 관계없이 **만들 때의 브랜치.** 그 뒤 폴더에서 브랜치를 바꿔도 따라 바뀌지 않는다 |

### `sessions`

```ts
type Session = {
  id: string;
  kind: "lead" | "member";
  roleId: string | null;
  status: "queued" | "starting" | "working" | "waiting" | "idle" | "failed" | "missing" | "ended";
  profile: { requested: string; actual: string | null; model: string | null };
};
```

- `waiting`은 사람의 답을 기다린다는 뜻이다. 같은 `sessionId`의 `questions`를 본다.
- `profile.actual`은 **지금 실제로 쓰는** 프로필이다. 한도 전환이나 사용자가 손으로 바꾼 것이 반영된다. 세션이 없거나 읽지 못하면 `null`이다. 사용자가 고른 프로필은 `profiles` 밖일 수 있다.
- 이전 리드였던 세션도 `ended`나 `missing`으로 나올 수 있다. 지금 리드는 끝나지 않은 `lead` 하나다.

### `close`

`ready`가 `true`면 지금 `close`가 받아들여질 상태다. `cancelled`라도 사용자가 화면에서 세션에 다시 일을 시켰으면 `ready`는 `false`이고 `blockedBy`에 `sessions-working`이 있다. 끝나기를 기다리거나 `cancel`을 다시 불러 멈춘다. `blockedBy`는 `close`가 돌려줄 오류 코드들이다. 읽은 뒤에 바뀔 수 있으므로 `close`의 응답이 최종이다.

### 얼마나 자주 읽나

| 상태 | 권고 간격 |
|---|---|
| `starting`, `cancelling`, `closing` | 3~5초 |
| `active`, `completion-pending`, `cancelled` | 15~30초 |
| `questions`가 있거나 `paused` | 30~60초 |
| `limit.state`가 `waiting` | `resetsAt`까지. `null`이면 30~60초 |
| `limit.state`가 `needs-person` | 5분. 사람이 손대지 않아도 풀릴 수 있다(9절) |
| `closed` | 그만 읽는다 |

한 팀에 요청을 겹쳐 보내지 않는다. 예외가 나면 2초부터 60초까지 간격을 늘리며 다시 시도한다. 버전 1에는 변경을 밀어 주는 구독이 없다.

## 8. `message`, `cancel`, `close`

### `external.v1.team.message`

리드에게 메시지를 보낸다. 팀원에게는 보낼 수 없다.

```ts
입력: { program: string; requestId: string; messageId: string; text: string }   // 1~100000자
출력: Ok<{ delivery: "accepted" | "already-accepted" | "unconfirmed"; team: Team }>
```

- `messageId`는 팀 안에서 메시지마다 다르게 정한다. 응답을 못 받았으면 **같은 `messageId`와 같은 글**로 다시 보낸다. 이미 받은 메시지는 `already-accepted`이며 리드에게 다시 가지 않는다. 글이 다르면 `message-conflict`다.
- `unconfirmed`는 전달됐는지 아직 모른다는 뜻이다. 같은 요청을 5초 이상 뒤에 다시 보내 확인한다. 새 `messageId`로 보내면 같은 지시가 두 번 갈 수 있다.
- 리드가 일하는 중이면 하던 일에 끼어들어 전달된다.
- `completion-pending`에서 보내면 보고가 취소되고 `active`로 돌아간다.
- **리드 자신이** 사용 한도로 `switching`이나 `waiting`이면 `limit-waiting`이다. 팀원만 기다리는 중이면 리드에게 그대로 전달한다. 그 밖에 `starting`이면 `not-ready`, `paused`면 `team-paused`, 취소했거나 닫는 중이거나 닫혔으면 `team-ended`다.

### `external.v1.team.cancel`

모든 세션을 멈춘다. 되돌리는 메서드는 없다.

```ts
입력: { program: string; requestId: string }
출력: Ok<{ team: Team }>
```

- `closing`과 `closed`를 뺀 모든 상태에서 받는다. 완료를 보고한 팀도 취소할 수 있다. 이미 취소했거나 닫힌 팀이면 바꾸지 않고 지금 상태를 돌려준다. 다만 취소한 팀에서 다시 일하는 세션이 있으면 `cancel`이 그 세션을 또 멈추고, 그동안 `state`는 `cancelling`이다.
- 취소를 먼저 기록하고 세션을 멈춘다. `cancelled`가 되기 전에는 아직 일하는 세션이 있을 수 있다. 멈추지 못한 세션은 다음 `status`가 다시 멈춘다.
- 리드가 만들어지기 전에 취소하면 정리할 세션이 없으므로 바로 `closed`가 될 수 있다. 이때 `close`를 불러도 안전하다.
- 취소는 세션을 보관하지 않는다. 정리하려면 `close`를 부른다.
- 취소한 뒤 **사용자가 화면에서 팀을 다시 시작하면** 취소는 없던 일이 되고 `active`가 된다. 사람의 결정이 우선이다.

### `external.v1.team.close`

세션을 보관하고 팀을 닫는다.

```ts
입력: { program: string; requestId: string; reportId?: string }
출력: Ok<{ team: Team }>
```

받아들이는 조건은 **둘 중 하나**이고, 일하는 세션이 없어야 한다.

1. `state`가 `completion-pending`이고 `reportId`가 지금 `report.id`와 같다.
2. `state`가 `cancelled`다. 이때 `reportId`는 넣지 않는다.

`closing`과 `closed`에서 다시 부르면 바꾸지 않고 지금 상태를 돌려준다.

| 거절 | 뜻 | 할 일 |
|---|---|---|
| `not-finished` | 보고도 취소도 없다 | 기다리거나 `cancel` |
| `report-changed` | 읽은 뒤 보고가 바뀌었거나 `reportId`가 없다 | `status`로 새 보고를 확인 |
| `sessions-working` | 일하거나, 사람의 답을 기다리거나, 메시지 전달을 확인하는 세션이 있다 | 잠시 뒤 다시 |
| `other-sessions` | 팀 세션 아래에 사람이나 다른 도구가 연 세션이 있다 | 사용자가 화면에서 정리 |

완료 보고 직후에는 리드의 마지막 턴이 아직 끝나지 않아 `sessions-working`이 잠깐 나올 수 있다. 일하는 세션을 억지로 닫는 선택지는 없다. 그만두게 하려면 `cancel`한 뒤 닫는다.

### 닫은 뒤 남는 것

| | |
|---|---|
| 팀 기록, 장부, 완료 보고 | 남는다. 사용자가 화면에서 지울 때까지 `status`로 읽힌다 |
| 세션의 대화 기록 | 남는다. 세션은 삭제가 아니라 보관이며 Paseo에서 열어 볼 수 있다 |
| 브랜치와 커밋 | 남는다 |
| 병합되지 않았거나 커밋하지 않은 변경이 있는 worktree | 폴더째 남는다 |
| 만들 때의 브랜치가 아닌 다른 브랜치로 바꾼 worktree | 폴더째 남는다 |
| 변경이 없고 커밋이 기준 브랜치나 원격에 있는 worktree | 닫은 뒤 폴더를 정리한다. 브랜치는 남는다. 응답보다 늦게 끝날 수 있다 |
| 팀의 임시 폴더 | 정리한다. 안에 지켜야 할 작업이 있으면 남는다 |

`closed`가 된 뒤에도 `workspace.state`와 `worktrees[].state`는 잠시 뒤 `removed`로 바뀔 수 있다. 결과물이 필요하면 폴더가 아니라 브랜치에서 가져온다.

## 9. 사용 한도와 프로필

> 이 절의 동작은 `external.info`의 `features`에 이름이 있을 때만 있다. `limit-resume`이 없으면 `limit`은 항상 `null`이고, 한도에 걸린 세션은 `failed`로 보인다. `limit-retry`가 없으면(0.56.0) 아래의 '다시 시도'는 없고, `reset-unknown`인 세션은 사람이 손댈 때까지 멈춰 있다.

세션이 사용 한도에 걸리면 `profiles`의 순서대로 다음 프로필로 바꿔 이어 간다. 바꿀 수 없으면 풀리는 시각까지 기다렸다가 이어 간다.

```ts
type Limit = {
  state: "switching" | "waiting" | "needs-person";
  resetsAt: string | null;         // 이어 갈 수 있는 가장 이른 시각. 모르면 null
  sessions: {
    sessionId: string;
    profile: string;               // 한도에 걸린 프로필
    reason: "all-profiles-limited" | "no-allowed-profile" | "switch-unsupported" | "switch-failed" | "reset-unknown" | null;
    resetsAt: string | null;
  }[];
};
```

| `limit.state` | 뜻 | 부르는 쪽 |
|---|---|---|
| `switching` | 다음 프로필로 옮기는 중 | 계속 읽는다 |
| `waiting` | 풀리기를 기다린다. `resetsAt`에 스스로 이어 간다. `resetsAt`이 `null`이면 이어 가라는 말을 지금 보내려는 것이다 | 그때까지 기다린다. 메시지로 재촉하지 않는다 |
| `needs-person` | 언제 이어 갈 수 있는지 Atrium이 모른다. 풀리는 시각을 몰라 멈춘 세션은 `limit-retry`가 있으면 간격을 두고 스스로 다시 시도한다(아래) | 사용자에게 알리고 계속 읽는다 |

| `reason` | 뜻 |
|---|---|
| `all-profiles-limited` | 허용한 프로필이 모두 한도다 |
| `no-allowed-profile` | 옮겨 갈 다른 프로필이 없다. 하나만 허용했거나, 나머지가 꺼져 있거나 맞는 실행 모드가 없다 |
| `switch-unsupported` | 연결된 Paseo가 프로필 바꾸기를 지원하지 않는다 |
| `switch-failed` | 바꾸려 했지만 실패했다 |
| `reset-unknown` | 풀리는 시각을 알 수 없다. 항상 `needs-person`이고 `resetsAt`은 `null`이다 |

- 한도에 걸린 세션이 없으면 `limit`은 `null`이다. 여러 세션이 걸렸으면 `state`는 `needs-person`, `waiting`, `switching` 순으로 앞선 것이다.
- `profiles`에 없는 프로필로는 절대 바꾸지 않는다. 새 프로필에 맞는 실행 모드가 없으면 그 프로필은 건너뛴다. 지금 세션의 실행 모드를 알 수 없을 때도 `profiles`에 `mode`를 적은 프로필로만 옮긴다.
- `waiting`의 `resetsAt`은 허용한 프로필 가운데 가장 먼저 풀리는 시각이다.
- **풀리는 시각을 모르는 채 한도에 걸린 프로필**은 간격을 두고 다시 시도한다(`limit-retry`).
  - 마지막으로 한도에 걸린 때부터 **1시간** 뒤에 이어 가라는 말을 한 번 보낸다. 또 걸리면 **2시간**, **4시간** 뒤에, 그 뒤로는 **5시간**마다 다시 시도한다. 그 팀의 세션이 그 프로필에서 턴을 하나 끝내면 1시간부터 다시 센다. 횟수와 다음 시각은 데몬이 다시 시작해도 남는다.
  - 기다리는 동안 상태는 `needs-person`, `reset-unknown`, `resetsAt: null` 그대로다. 다음에 시도할 시각은 알려 주지 않는다. 시도하면 `limit`이 `waiting`(`resetsAt`과 `reason`이 `null`)이나 `switching`을 거쳐 `null`이 되고, 또 걸리면 `switching`을 거쳐 `needs-person`으로 돌아온다. 대개 잠깐이지만, 동시에 일할 수 있는 팀원 수가 찼으면 자리가 날 때까지 `waiting`에 `resetsAt: null`로 남는다. 그래서 `null`이 한 번 보였다고 풀린 것으로 치지 말고, 사용자에게 같은 일을 시도마다 다시 알리지 않는다.
  - 그 사이 사용량 보고에서 시각을 알게 되면 다시 시도하지 않고 그 시각을 쓴다(`waiting`). 시각을 아는 다른 프로필이 먼저 풀리면 그쪽으로 이어 간다. 반대로 `waiting`이어도, 시각을 모르는 프로필을 시도할 때가 먼저 오면 `resetsAt` 전에 시도한다.
  - 취소한 팀과 누가 먼저 이어 간 세션에는 시도하지 않는다. 사용자가 멈춘 팀은 그동안 시도하지 않고, 다시 시작하면 이어진다. **스위치를 끄면 기다리던 것을 모두 지우므로, 다시 켜도 그 세션은 시도하지 않는다.** 사람이 이어 가야 한다.
- 이어 가는 말은 `resetsAt`보다 **1분쯤 뒤에** 보낸다. 제공자가 시각을 반올림해 알리기 때문이다. 기다리던 프로필이 먼저 풀리면 원래 프로필이면 그대로, 다른 프로필이면 옮겨서 이어 간다.
- 동시에 일할 수 있는 팀원 수가 찼으면 자리가 날 때까지 더 기다린다.
- 바꾸기를 지원하지 않는 Paseo(0.23 미만)에서는 `waiting`과 `switch-unsupported`이며, `resetsAt` 뒤에 **같은 프로필로** 이어 간다.
- 한도로 기다리는 중에도 `cancel`할 수 있다. 취소하면 풀린 뒤에도 이어 가지 않는다. 리드 자신이 `switching`이나 `waiting`일 때 온 `message`만 `limit-waiting`으로 거절한다. 팀원만 기다리면 리드는 메시지를 받는다.
- 한도에 걸리기 **전에** 사용자가 목록에 없는 프로필로 바꿔 둔 세션도, 그 프로필에서 한도에 걸리면 `profiles`의 프로필로 옮긴다.
- 한도에 걸린 뒤 **사용자가 손으로** 프로필을 바꾸거나 메시지를 보냈으면 Atrium은 그 세션에 손대지 않는다.
- 사용자가 스위치를 끄면 바꾸기와 재개를 하지 않는다(3절).

프로필을 바꿀 때 알아 둘 것:

- 세션 ID와 Paseo의 대화 기록은 그대로다. 그러나 새 프로필의 모델은 최근 대화의 **글 사본만** 받는다(최대 80항목, 10만 자). 그보다 앞의 내용과 도구 실행의 자세한 결과는 모를 수 있다.
- Atrium은 원래 지시를 다시 보내지 않는다. "팀 기록을 다시 읽고 이어서 하라"는 말만 새 ID로 한 번 보낸다.
- 모델, 추론, 실행 모드는 `profiles`에 적은 값을 쓴다. 적지 않은 값은 지금 세션의 것을 새 프로필에 맞춰 옮긴다. 다만 지금 모델이 새 프로필에 없으면 **그 프로필의 기본 모델**을 쓴다. 다른 모델로 바뀌면 안 되면 `profiles`에 `model`을 적는다. 그 모델이 없는 프로필은 건너뛴다.
- 옮긴 뒤 원래 프로필이 풀려도 되돌리지 않는다. 다음에 한도에 걸리면 `profiles`의 맨 앞부터 다시 고른다.

한도로 보는 것과 다시 시작할 때:

- 한도 오류로 **실패한 턴**만 한도로 본다. 서버의 일시적인 요청 제한, 결제, 크레딧, 대화 길이 초과는 한도가 아니며 세션은 `failed`로 보인다. 문구가 분명하지 않으면 한도로 치지 않는다.
- 풀리는 시각은 오류 문구에서 읽고, 없으면 Paseo의 사용량 보고에서 찾는다. 둘 다 없거나 서로 다른 시각이 적혀 있으면 모르는 것으로 본다.
- 하던 단계를 저장한 뒤에 움직이므로 데몬이 다시 시작해도 이어 간다. Paseo 0.23부터는 스스로 이어 가고, **그보다 낮은 버전에서는** 재시작 뒤 이 계약의 첫 요청이나 Paseo의 첫 턴이 있어야 이어 간다. 그래서 기다리는 동안에도 `status`를 계속 읽는다.
- 이미 취소했거나 사용자가 멈춘 팀은 다시 시작한 뒤에도 이어 가지 않는다. 사용자가 멈춘 팀을 화면에서 다시 시작하면 남은 대기도 이어진다.
- **남는 틈**: 한도 뒤에 세션을 재개하는 다른 도구가 같은 순간에 메시지를 보내면, 이어 가라는 말이 두 번 갈 수 있다. 원래 지시가 두 번 가지는 않는다.

## 10. 저장과 복구

부르는 쪽이 의존하면 안 되는 구현 정보지만, 문제가 생겼을 때의 동작은 계약이다.

- 외부 팀 정보(`program`, `requestId`, 내용 해시, 프로필 순서, 취소, 보낸 메시지의 ID와 해시, 한도 대기)는 Atrium 팀 기록이 아니라 **별도 파일**에 둔다. 팀 기록의 형식은 바꾸지 않으므로 이전 버전 Atrium으로 되돌려도 모든 팀이 읽힌다. 그동안 외부 팀은 일반 팀으로 보이고 이 계약은 응답하지 않는다.
- 스위치의 설정은 파일 하나, 외부 팀은 **팀마다 파일 하나**다. 파일 하나가 깨져도 다른 팀은 영향을 받지 않는다. 운영판과 개발판이 함께 쓴다.

| 파일 상태 | 동작 |
|---|---|
| 설정 파일이 없음 | 꺼짐 |
| 설정 파일이 깨짐 | `external.info`를 포함한 모든 요청을 `storage-error`로 거절한다. 덮어쓰지 않고 설정 화면에서 알린다 |
| 팀 파일이 깨짐 | 그 팀만 `storage-error`. 팀은 계속 돌고 사용자가 화면에서 닫을 수 있다 |
| 팀은 있는데 팀 파일이 없음 | `record-lost`. 같은 ID로 팀을 다시 만들지 않는다. 사용자가 화면에서 닫는다 |
| 팀 파일은 있는데 팀이 없음 | 만들다 끊긴 것이면 `create`가 이어 간다. 만들어졌던 팀이면 `team-removed` |

판단할 수 없으면 새로 만들거나 닫지 않는 쪽을 고른다. 사람이 만든 팀은 이 파일들과 무관하다.

## 11. 오류 코드

`재시도`는 응답의 `retryable`과 같다. "예"는 같은 요청을 간격을 두고 다시 보내도 된다는 뜻이다.

| 코드 | 재시도 | 뜻 |
|---|---|---|
| `disabled` | 아니오 | 사용자가 외부 프로그램 기능을 켜지 않았다 |
| `invalid-input` | 아니오 | 입력이 계약과 다르다. `fields`를 본다 |
| `not-found` | 아니오 | 이 `program` 이름으로 만든 그런 팀이 없다 |
| `request-conflict` | 아니오 | 같은 `requestId`에 다른 내용 |
| `team-removed` | 아니오 | 사용자가 팀 기록을 지웠다 |
| `project-not-found` | 아니오 | Paseo에 등록된 프로젝트가 아니다 |
| `profile-unavailable` | 아니오 | 프로필이 없거나 꺼져 있다 |
| `model-unavailable` | 아니오 | 그 프로필에 없는 모델, 추론 강도, 모드다 |
| `team-limit` | 예 | 이 이름의 끝나지 않은 팀이 상한에 닿았다 |
| `not-ready` | 예 | 아직 시작 중이다 |
| `team-paused` | 예 | 사용자가 멈췄다. 다시 시작해야 받는다 |
| `limit-waiting` | 예 | 리드 세션이 사용 한도가 풀리거나 프로필이 바뀌기를 기다린다 |
| `team-ended` | 아니오 | 취소했거나 닫는 중이거나 닫혔다 |
| `lead-unavailable` | 아니오 | 리드 세션이 사라졌거나 실패했다. 사용자가 화면에서 바꾼다 |
| `lead-busy` | 예 | 앞서 리드에게 간 다른 메시지의 전달을 확인하는 중이다 |
| `message-conflict` | 아니오 | 같은 `messageId`에 다른 글 |
| `not-finished` | 아니오 | 완료 보고도 취소도 없다 |
| `report-changed` | 아니오 | 확인한 보고와 지금 보고가 다르다 |
| `sessions-working` | 예 | 일하는 세션이 있다 |
| `other-sessions` | 아니오 | 팀 밖의 세션이 팀 세션에 달려 있다 |
| `record-lost` | 아니오 | 외부 팀 정보 파일이 없어졌다 |
| `storage-error` | 아니오 | 저장된 파일을 읽거나 쓸 수 없다 |
| `workspace-failed` | 예 | 팀의 worktree를 만들거나 확인하지 못했다 |
| `start-interrupted` | 아니오 | 작업 폴더를 만드는 중에 끊겨 이 팀은 시작할 수 없다. `cancel`한 뒤 새 `requestId`로 만든다(6절). `startProblem`에만 나온다 |
| `host-unavailable` | 예 | Paseo가 지금 답하지 못한다 |
| `internal` | 예 | 그 밖의 실패. 자세한 내용은 Atrium 플러그인 로그에만 남는다 |

스위치는 다른 검사보다 먼저 확인한다. 꺼져 있으면 입력이 틀렸어도 `disabled`다.

### 재시도해도 되는 요청

| 메서드 | 응답을 못 받았을 때 |
|---|---|
| `external.info`, `status` | 언제든 |
| `create` | 같은 `requestId`, 같은 내용으로 |
| `message` | 같은 `messageId`, 같은 글로 |
| `cancel`, `close` | 언제든. 이미 됐으면 지금 상태를 돌려준다 |

## 12. 버전 1에 없는 것

- 권한 요청과 질문에 답하기, 팀원에게 직접 메시지 보내기
- 시작한 팀의 구성 바꾸기, 사용자가 멈춘 팀을 다시 시작하기
- worktree 지우기, 팀 기록 지우기
- 변경 구독, 팀 목록
- 부르는 쪽의 신원 확인, 프로그램마다 따로 켜고 끄기, 쓸 수 있는 프로젝트와 프로필 제한하기
- 목표에 이미지 붙이기, 다른 호스트에 팀 만들기

## 부록. 확인한 사실

2026-12-30, Paseo 0.22.4와 Atrium 0.55.0을 격리 데몬에서 실제로 돌렸다. AI 모델 대신 정해진 답을 하는 시험용 에이전트(`tests/fixtures/team-echo-agent.cjs`)를 썼다. 이 계약의 메서드가 아니라 **지금 있는 내부 RPC**로 확인한 결과다.

| 확인한 것 | 결과 |
|---|---|
| 외부 Node 스크립트로 만들기 → 승인 → 상태 → 메시지 → 완료 보고 → 닫기와 보관 | 됨 |
| 완료 보고 뒤 데몬 재시작 | 상태와 보고가 남음 |
| 보관한 세션의 대화 기록 | 읽힘 |
| `listPlugins()`로 켜진 판 찾기, 다른 판으로 바꾼 뒤 같은 팀 읽기 | 됨 |
| RPC 처리기가 받는 context | `paseo` 하나뿐. 부른 쪽의 `clientId`, `clientType`, 연결 정보가 없음 |
| 부르는 쪽이 정하는 `clientId`, `clientType` | 아무 값이나 받음. `plugin:`으로 시작하는 `clientId`만 거절 |
| 플러그인 설정을 외부에서 쓰기 (`settings.<id>.write`) | 됨. 화면만 쓸 수 있는 저장소가 아님 |
| 같은 ID로 `team.create` 반복 | 내용이 같든 다르든 `conflict`. 계약은 내용을 비교해 나눔 |
| 보고 없이, 일하는 중에 `team.command`의 `close` | **거절하지 않고 닫음**. 계약은 앞에서 따로 막아야 함 |
| 시작한 팀에 `team.command`의 `cancel` | `invalid-state`. 초안에만 됨. 계약의 취소는 멈춤과 닫기로 구현 |
| 이미 처리된 메시지를 같은 `messageId`로 다시 보내기 | 리드가 `running`으로 남고 풀리지 않음(8초 관찰). 계약은 보낸 ID를 저장해 다시 보내지 않아야 함 |
| 입력 형식이 틀린 호출 | 검증 라이브러리의 원문이 예외로 나옴. 계약은 안에서 검사해 `invalid-input`으로 바꿔야 함 |
