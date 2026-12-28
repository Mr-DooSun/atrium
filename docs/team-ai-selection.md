# 팀 AI 선택·기본값 동작 메모

`atrium-team/team-ai-selection` 브랜치에서 바뀐 동작입니다. 관련 코드는 `shared/team/ai-compat.ts`, `client/team/ai-selection.ts`·`ai-select.tsx`·`form.ts`·`team-name.ts`, `server/team/operations.ts`·`provider-catalog.ts`·`tools.ts`입니다.

## 1. 프로필만 바꾸면 나머지 값은 유지

- 같은 계열의 프로필 A에서 B로 바꾸면 `providerId`만 바뀝니다. 모델·추론 강도·실행 모드는 B가 같은 값을 지원하면 그대로 남습니다.
- B가 지원하지 않는 값만 바뀝니다. 모델·추론 강도는 가장 가까운 값으로 바꾸고, 실행 모드는 추측하지 않습니다(아래).
  - 모델: 이름 토큰이 겹치는 모델을 고릅니다. 계열·등급 이름(claude, opus 등)을 버전 숫자보다 우선합니다. 겹치는 모델이 없으면 B의 기본 모델로 바꿉니다.
  - 추론 강도: none < minimal < low < medium < high < xhigh < max 순서에서 가장 가까운 값을 고릅니다. 거리가 같으면 낮은 쪽을 고릅니다.
  - 모드: 모드 ID는 공급자마다 뜻이 달라(예: Claude acceptEdits ≠ auto, Codex auto는 workspace-write) 순서로 비교하지 않습니다. B가 같은 ID를 지원하면 그대로 둡니다. 이전 모드가 팀 기본 모드(bypassPermissions/full-access)이고 B에도 팀 기본 모드가 있으면 그것으로 바꿉니다. 그 밖에는 `atrium:choose-mode`(미선택)로 두고 알립니다. 미선택 모드는 저장은 되지만 approve, 실행 중 팀의 구성 변경 승인, 팀원 생성, 세션 생성에서 모두 `mode-required`로 거절합니다. 실행할 때 modeId를 생략하는 경로는 없습니다. null(사용자가 고른 "공급자 기본값")은 그대로 둡니다.
- 값이 바뀌면 선택기 아래에 `aiAdjusted` 알림(바뀐 항목: 모델 · 추론 · 모드)이 나옵니다. 다른 값을 고치면 알림이 사라집니다. 팀장·역할·제안 검토·수정 화면은 모두 같은 선택기를 쓰므로 똑같이 동작합니다.
- 서버 `team_propose`도 같습니다. 기존 역할이나 정해진 팀장의 `providerId`만 바뀐 제안은 같은 규칙으로 맞춥니다. 프로필 균형 분배(`preferClaudeHeadroom`)는 원래부터 같은 모델·추론·모드가 있는 프로필로만 옮기며, 회귀 테스트로 고정했습니다.
- 처음 프로필을 고를 때(이전 값 없음)만 공급자 기본값에서 시작합니다. QA가 재현한 "PB1 Opus/High/Bypass → PB4에서 세 값이 모두 기본값이 됨"의 원인은 프로필을 바꿀 때마다 `selectTeamProvider`가 세 값을 null로 만든 것이었습니다.

## 2. 실행 모드 기본값 = 무인 모드(명시값으로 저장)

- 모드가 null이면 실행할 때 `modeId`를 보내지 않습니다. 그러면 공급자 기본 모드로 풀립니다. Claude는 `default`(Always Ask, 처음 쓰는 도구마다 권한을 물음), Codex는 `auto`(Default Permissions, 요청 시 승인)입니다. 팀이 권한 요청에서 멈추는 원인이었습니다.
- 그래서 새 팀장·새 역할은 null 대신 명시값을 저장합니다. 공급자가 지원하면 Claude는 `bypassPermissions`, Codex는 `full-access`입니다.
  - 화면: 빈 팀장·역할 칸에서 처음 프로필을 고를 때, 그리고 "역할 추가"로 만든 역할에 적용합니다. 플래너 선택에는 적용하지 않습니다.
  - 서버: `team_propose`에서 새 역할과 새로 정해지는 팀장의 `modeId`가 null이면 채웁니다. 플래너 카탈로그 그룹마다 `teamDefaultModeId`를 줍니다.
- 사용자가 고른 값(“공급자 기본값” 포함)과 기존 역할의 값은 덮어쓰지 않습니다.
- 플래너 지시문에서 "Keep permissions minimal", "do not pick elevated permissions"를 없앴습니다.

## 3. 팀장 AI는 플래너가 목표에 맞춰 제안

- 원인: 새 폼은 팀장 칸을 비워 두고 저장할 때 플래너 AI를 복사합니다(`inherited`). 플래너가 `leaderAi`를 주지 않으면 이 복사값이 그대로 팀장으로 실행됐습니다. 또 `team_roster`가 이 복사값을 팀장 AI로 보여 줘서 플래너가 자기 값을 다시 고르게 만들었습니다. 코드에 gpt-6.2-sol 같은 고정 기본값은 없었습니다. QA가 본 'gpt 6.2 sol 기본값'은 플래너가 `modelId`를 null(프로필 기본 모델)로 두거나 기본 모델을 그대로 고른 결과로 보입니다.
- 바뀐 점:
  - 팀장이 아직 정해지지 않았으면 `team_propose`가 `leaderAi` 없이 오는 제안을 `leader-ai-required`로 거절합니다.
  - `team_roster`는 정해지지 않은 팀장을 `leaderAi: null`로 보여 줍니다.
  - 플래너 카탈로그에서 `isDefault` 표시를 뺐습니다.
  - 플래너 지시문에 "작업 성격 → 모델·추론" 선택 근거를 넣었습니다. `modelId`·`thinkingOptionId`를 항상 명시하고, 목록 첫 모델이나 기본 모델이라는 이유로 고르지 말고, 요약에 선택 이유를 쓰게 했습니다.
  - 편집 화면은 정해지지 않은 팀장을 "프로필 선택" 상태로 보여 줍니다. 팀장이 정해질 때까지 시작 버튼이 잠기고 `leaderAiRequired` 안내가 나옵니다.
- 사용자가 고른 팀장(`leaderAiSource: "user"`)은 플래너가 바꾸지 않습니다. 출처가 없는 예전 초안의 팀장도 사용자 값으로 봅니다. 화면·approve·플래너 지시문·roster가 모두 같게 다룹니다.

## 4. 팀 이름 자동 생성

- 이름을 비워 두면 목표의 첫 문장·절에서 요청 표현("해 주세요", "please", "하고싶어" 등)을 떼어 짧은 이름을 만듭니다. 폭 32칸 기준이며 한글은 2칸으로 셉니다. 저장할 때 `nameSource: "auto"`로 기록합니다.
- 고급 옵션의 팀 이름 칸에는 생성된 이름이 미리보기로 나옵니다. 사용자가 입력하면 `nameSource: "user"`가 되고, 칸을 비우면 다시 자동이 됩니다. 검토 화면 제목에서도 고칠 수 있습니다.
- `nameSource`가 `"auto"`일 때만 플래너가 `team_propose`의 `teamName`으로 더 나은 짧은 이름(최대 40자)을 줄 수 있습니다. 사용자가 입력한 이름과 이 필드가 생기기 전의 초안 이름은 바꾸지 않습니다.
- 요청 표현 목록은 언어 데이터라서 `client/team/strings.ts`의 `teamNameFillers`에 있습니다. 서버·shared에 한글 리터럴을 두지 않는 규칙을 지키기 위해서입니다.

## 5. 유연한 위임

- 플래너 지시문에서 "구현 담당 + 독립 검증" 고정 구성을 없앴습니다. 작은 변경은 역할 하나로도 충분하고, 큰 작업만 실제 경계에 따라 나눕니다. reviewer/backend/frontend/QA/verification 역할은 필요할 때만 둡니다. 새 역할은 `canDelegate`가 켜진 채 시작하고(`NEW_ROLE_PERMISSIONS`), 독립 판단이나 혼자 해야 하는 일처럼 이유가 있을 때만 플래너가 낮춥니다. `canCreateWorktree`는 따로 줍니다. 이미 초안에 있는 역할의 권한은 플래너가 `permissionChanges`에 적은 역할만 바뀝니다.
- 리더 지시문에 "작업 크기에 비례해 위임하고, 고정된 검토·QA 단계는 없다"는 내용을 넣었습니다. 위임 권한이 있는 팀원에게는 "작업이 클 때만 하위 위임"을 알려 줍니다.
- 제안 검증에서 역할 틀을 강제하는 코드는 원래 없었습니다. Claude·GPT를 섞으라는 첫 제안 규칙(`mixed-provider-required`)은 공급자 다양성 규칙이라 그대로 둡니다.

## 회귀 테스트

| 항목 | 파일 |
|---|---|
| 1 | `tests/team-profile-switch.test.ts` |
| 2 | `tests/team-default-mode.test.ts` |
| 3 | `tests/team-leader-ai.test.ts` |
| 4 | `tests/team-name.test.ts` |
| 5 | `tests/team-flexible-delegation.test.ts` |

스모크 fixture(`tests/fixtures/team-echo-agent.cjs`)는 이제 팀장이 정해지지 않았으면 `leaderAi`를 줍니다. fixture 프로필은 추론 강도 3개·모델 2개·Claude형 모드를 광고해서 프로필 변경 시 값이 유지되는지 확인할 수 있습니다.

## 브라우저 스모크 (2026-12-11, 격리 데몬)

`node scripts/team-isolated-smoke.mjs atrium-team/team-ai-selection --management --hold-ui`(임시 HOME, loopback, fixture 프로필만)로 띄운 실제 Web UI에서 확인했습니다.

- 목표 "Atrium UX browser fixture"로 제안을 받았습니다. 플래너가 팀장을 골랐고(`leaderAiSource: planner`), 이름은 자동(`nameSource: auto`)으로 저장됐습니다. 팀장과 새 역할 세 개는 모두 `modeId: bypassPermissions` 명시값으로 저장됐습니다.
- Product designer 역할을 fixture-a / Fixture echo / High / Bypass로 둔 뒤 프로필을 fixture-b로 바꿨습니다. 모델·추론·모드가 그대로 남았고(바뀐 값이 없어 알림 없음), 저장한 기록도 `fixture-b / echo / high / bypassPermissions`였습니다.
- 스크린샷: `team-experience-evidence/ai-selection-team-name.png`, `ai-selection-profile-before.png`, `ai-selection-profile-after.png`.
- 참고: 플래그 없는 기본 모드의 "Worktree cleanup result mismatch" 실패는 변경 전 커밋(d1d666c)에서도 똑같이 재현됩니다(기존 문제). `--management` 모드는 모두 통과했습니다.

## 리뷰 1차 반영 (team-ai-selection-r2)

- **모드는 추측하지 않음(리뷰 2차에서 대체)**: 1차의 순위 비교는 없앴습니다. 규칙은 같은 ID 유지 → 팀 기본 모드끼리 대응 → 그 밖에는 미선택(`atrium:choose-mode`)이고, 미선택이면 시작을 막습니다(위 1절). 새 팀장·역할의 무인 모드 기본값은 처음 고를 때만 적용되는 규칙이라 그대로입니다.
- **서버도 팀장 미선택을 막음**: `approve`가 `leaderAiSource: "inherited"`인 초안을 `leader-ai-required`로, 미선택 모드가 있는 초안을 `mode-required`로 거절합니다. 이 검사는 플래너 상태 확인·워크스페이스 할당·저장보다 먼저 해서, 거절되면 revision과 workspaceId가 바뀌지 않습니다. 출처가 없는 예전 초안은 사용자 팀장으로 봅니다(리뷰 2차 D).
- **같은 팀장 재전송**: 이미 정해진 팀장(user/planner)과 같은 값을 플래너가 다시 보내면 새 선택으로 보지 않습니다. 출처와 프로필이 그대로이고 균형 분배도 하지 않습니다. 균형 분배는 이번 제안에서 새로 고른 팀장에만 적용합니다.
- **기본 모델 해석**: 모델이 null(기본)이면 이전 프로필에서 실제로 쓰던 모델을 기준으로 맞춥니다. 대상 프로필의 기본 모델이 다르면 같은 모델을 명시합니다. 대상에 기본 표시가 없으면 가장 가까운 모델을 고르고, 그 모델이 지원하는 추론 강도로 맞춥니다.
- **서버 보정 안내**: `team_propose`가 프로필 변경 때문에 값을 보정하면 `composition.aiAdjustments`(`roleId`, 팀장은 null)에 기록합니다. 도구 결과에는 `adjusted`로 돌려주고, 제안 검토 화면은 해당 역할 줄에 `aiAdjusted` 알림을 한 줄 보여 줍니다. 다음 제안이나 사용자의 저장으로 사라집니다.
- **보류: 기록 단위 격리**: 정리(cleanup) 소유권 검사와 함께 설계해야 해서 이번 범위에서 뺐습니다. 1차의 격리 구현은 되돌렸습니다. 읽을 수 없는 기록이 있으면 예전처럼 저장소 전체가 `storage-corrupt`입니다. `leaderAi` 키가 없는 예전 형식 기록은 깨진 기록이 아니므로, 읽을 때 플래너 값을 팀장으로 채우고 `inherited`로 표시하는 마이그레이션은 유지합니다.
- 회귀 테스트: `tests/team-ai-selection-review.test.ts`(1차 2~5번, 2차 A~D)와 `tests/team-sessions.test.ts`의 미선택 모드 실행 거부. 각각 그때의 integration에서 실패를 확인한 뒤 고쳤습니다.

## 리뷰 3차 후속 (team-ai-selection-r4)

- `startPlanner`도 플래너 모드가 미선택이면 워크스페이스 할당·예약·저장보다 먼저 `mode-required`로 거절합니다. 거절되면 revision·workspaceId·플래너 예약이 그대로라 플래너 선택기가 잠기지 않습니다(`tests/team-ai-selection-review.test.ts` review 3).
- 보류: `team_roster`의 팀장·역할 AI에는 미선택 sentinel(`atrium:choose-mode`) 원문이 그대로 보입니다. 플래너가 '다시 골라야 하는 모드'임을 알아야 하므로 의도한 동작입니다. 지시문이 그 뜻을 설명하고, 사용자에게는 내부 값 대신 '실행 모드를 다시 골라야 한다'고 말하도록 했습니다.
