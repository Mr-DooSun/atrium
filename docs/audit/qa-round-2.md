# QA 2회차 — 최종 판정 및 미검증 범위

| ID | 결과 | 심각도 | 요약 | 근거 |
|---|---|---|---|---|
| QA-1-01 | 보류 | 높음 | fixture 전환·초기 Bypass 확인; 실제 공급자 초기값과 새 팀 시작 잠금은 미확인 | `32-ai-before-complete.png`, `33-ai-after-complete.png` (5af49d8), `44-final-fresh-lead-default.png`, `45-final-fresh-role-default.png` (5ff040a) |
| QA-1-02 | 고침 | 보통 | 390px에서 다섯 노드 관계 표시 | `25-map-390.png` (5af49d8), `41-final-dashboard-390-en-dark.png` (5ff040a) |
| QA-1-03 | 고침 | 낮음 | 새 브랜치가 이름 기반 slug와 6자리 해시로 생성됨 | `54-final-atrium-390-ko-dark.png`, `44-final-fresh-lead-default.png` (5ff040a) |
| QA-1-04 | 고침 | 높음 | 일반 대화 보관 후 되살리고 메시지 확인 | `29-restore-success.png` (5af49d8; 새 삭제 수정 1678473은 미검증) |
| QA-1-05 | 고침 | 보통 | 공통 운영 지시 접힘 | `27-pane-collapsed.png` (5af49d8; 최종 빌드에서 재시험 안 함) |
| QA-1-06 | 고침 | 낮음 | 비선택 패널의 보조 머리 버튼 숨김 | `28-panes-headers.png` (5af49d8; 최종 빌드의 분할 패널은 재시험 안 함) |
| QA-2-01 | 고침 | 낮음 | 세션 상세에 내부 ID 대신 Bypass 표시 | `39-final-inspector-768-en-light.png` (5ff040a) |
| QA-2-02 | 고침 | 낮음 | 팀장 노드에 목표가 추가되어 빈 영역이 줄어듦 | `final/14-nested-map.png` (5ff040a; 짧은 목표 기준) |
| QA-2-03 | 고침 | 보통 | 영어 목록에 영어 상대 시간 표시 | `37-final-list-768-en-light.png` (5ff040a) |
| QA-2-04 | 고침 | 낮음 | 좁은 영어 목록에서 Needs sign-off 전체 표시 | `37-final-list-768-en-light.png` (5ff040a) |

- 기존 결과는 `5af49d8`, 최종 화면 재검증은 `5ff040a` 격리 빌드다. 작업 중 HEAD는 서버 삭제 수정만 추가된 `1678473`으로 이동했으나 실행 중이던 격리 데몬을 교체하지 않았으므로 그 서버 수정은 시험하지 않았다. 실제 사용자 데이터는 사용하지 않았다.
- 아래 이전 기록은 당시 판정 보존용이며, 최종 상태는 위 표와 맨 아래 최종 재검증을 따른다.

## 재검증 근거

- QA-1-01: 팀 구성 도우미에서 fixture-a의 `echo-large / High / Bypass`를 선택해 fixture-b로 전환하자 세 값이 유지됐다. `21-ai-before.png`, `22-ai-after.png`. 보강한 전후 캡처 `32-ai-before-complete.png`, `33-ai-after-complete.png`에서 프로필과 세 값이 함께 보인다. 직접 편집에서 새 팀장에 fixture-a를 선택하고 역할을 추가하자 둘 다 Bypass가 표시됐다 (`23-role-default.png`는 역할 영역). fixture는 같은 ACP와 같은 모드 목록을 쓰므로 Claude/Codex 실제 공급자의 기본 모드와 지원되지 않는 모드 전환 시 경고·시작 잠금·재선택 해제는 아직 검증하지 않았다. QA-1-01 전체 고침으로 판정하지 않는다.
- QA-1-02: 중첩 포함 5개 노드가 390px에서 모두 표시된다 (`25-map-390.png`).
- QA-1-03: 390px Atrium 트리에서 `atrium-team/<hex>` 줄이 여러 팀에서 반복된다 (`24-sidebar-390.png`). worktree 구별의 필요성은 별개로, 읽기 어려움과 소음은 남는다.
- QA-1-04: 일반 새 대화에서 `QA2 restore fixture` 전송, 행 메뉴로 보관, 최근 보관에서 되살리기. 일반 목록에 재등장한 대화를 열어 `Fixture response.`를 확인했다 (`29-restore-success.png`).
- QA-1-05: Reviewer 패널에 요약과 `지시 펼치기`, 역할·작업이 보이며 긴 공통 지시는 접혔다 (`27-pane-collapsed.png`).
- QA-1-06: 두 패널에서 선택하지 않은 Reviewer 머리는 상태와 닫기만 상시, 선택된 팀장에는 보조 버튼이 표시된다 (`28-panes-headers.png`). 1회차의 상시 아이콘 밀도는 개선됐다.

## 새 발견

### QA-2-01 — 세션 상세 AI 요약에 실행 모드 내부 ID 노출

- 심각도 낮음 · 읽기 어려움 · 화면. 재현: 넓은 대시보드의 팀장 노드를 선택. 기대: 이해 가능한 모드 이름. 실제: 우측 팀 세션 패널에 `fixture-a · echo · bypassPermissions`가 표시된다. 근거 `26-inspector-id.png`. 기준 문서의 내부 값 기본 숨김 규칙에 어긋난다.

### QA-2-02 — 데스크톱 팀장 노드가 두 줄에 비해 높음

- 심각도 낮음 · 정보 과다(공간 밀도) · 화면. 재현: 1440px 대시보드에서 팀 맵을 본다. 기대: 제목·상태에 맞는 높이로 전체 맵을 읽는다. 실제: 팀장 노드의 제목·상태 아래 빈 공간이 크게 남는다. 근거 `14-nested-map.png`; 넓은 폭 고정 높이는 다른 노드와 정렬하는 의도일 수 있어 UX 개선 후보로 표시한다.

## 그 밖의 확인

- 목표만 입력하고 고급 설정을 열면 짧은 이름 `데이터 파이프라인의 오류를 찾아`가 미리 보이고, 이름 필드에 `파이프라인 점검`을 입력해 편집할 수 있었다 (`20-name-detail.png`, 실제 제안 복구 화면의 편집된 이름). 자동 제안 미리보기는 고급 설정 안에 있다.
- 격리 lifecycle 스모크와 브라우저 스모크 18단계 통과. `01`~`18` PNG는 브라우저 스모크의 화면 증거다. 한국어 넓은 화면, 일부 420px 화면과 밝은 화면 중심이므로 전체 조합을 보증하지 않는다.

### QA-2-03 — 영어 팀 목록에 한국어 상대 시간 표시

- 심각도 보통 · 읽기 어려움 · 화면. 재현: 격리 Paseo 설정에서 App language를 English로 바꾸고 768px에서 에이전트 팀 목록을 연다. 기대: 영어 화면의 경과 시간도 영어. 실제: 목록의 시간은 `5분 전`, `7분 전` 등 한국어로 남는다. 근거 `30-list-768-en-light.png`. 시스템 로캘은 한국어였으므로 앱 언어와 시스템 로캘이 다를 때의 결과다.

### QA-2-04 — 좁은 목록에서 완료 승인 대기 상태 말줄임

- 심각도 낮음 · 읽기 어려움 · 화면. 재현: 영어·밝음·768px에서 완료 승인 대기 팀이 있는 목록을 연다. 기대: 주의가 필요한 상태가 완전히 읽힌다. 실제: 상태가 `Awaiting completion ap...`로 잘리고 제목도 잘린다. 근거 `30-list-768-en-light.png` 마지막 행. 전체 문구는 접근성 트리에 존재하나 화면상 식별이 어렵다.

- 추가 화면: `30-list-768-en-light.png`, `31-dashboard-768-en-light.png`는 영어·밝음·768px. 나머지 언어/폭/테마 조합은 계속 확인 필요.

## AI 경로 추가 확인 (5af49d8)

- **동일 모드 유지:** `32-ai-before-complete.png` fixture-a → `33-ai-after-complete.png` fixture-b. `echo-large / High / Bypass` 유지.
- **미지원 모드:** 격리 환경에서 토큰 복사 없이 Claude와 Codex 공급자를 켰다. 이미 실행 중인 *합성* 팀의 구성 편집에 새 역할을 추가하고 Codex `Auto-review`를 고른 뒤 같은 모드가 없는 fixture-a로 바꾸었다. `모드 선택 필요` 칩·경고와 비활성 `구성 변경 승인`이 나타났으며 (`35-mode-missing.png`), Bypass를 재선택하면 경고가 사라지고 구성 변경 승인 버튼이 활성화됐다 (`36-mode-reselected.png`). 테스트 변경은 버렸다. **새 팀 시작 버튼의 잠금과 해제는 화면에서 직접 확인하지 않았다.** `tests/team-ai-selection-review.test.ts`의 `review 2-A: the server saves an unselected mode from a profile switch but refuses to start or update with it`와 `review 3: startPlanner refuses an unselected planner mode before allocating a workspace or reserving`이 관련 서버 거부를 확인하며, 해당 파일 10개 테스트가 통과했다. 두 fixture 프로필 자체에는 서로 다른 모드 목록을 설정하는 인자·환경 변수가 없어 이 경로는 실제 공급자 카탈로그와 합성 프로필 간 전환으로 시험했다.
- **실제 Claude/Codex 기본 모드:** 격리 홈에 사용자 인증 정보를 복사하지 않고 공급자를 활성화했다. 합성 팀의 새 역할에서 fixture-a Bypass → Claude는 Bypass (`34-claude-role.png`), Claude Bypass → Codex는 Full Access로 표시됐다. 이는 기존 설정을 전환하며 보존·대응한 값이므로 **새 팀장·역할의 초기 기본값 검증이 아니다**. 새 팀 폼에서 실제 공급자로 플래너·팀장·에이전트를 생성하지 않는 조건에서 초기 팀장·역할을 열지 못해 초기 기본값은 미판정이다. 사용자 계정 인증 정보 복사는 범위 제외이며, 실제 공급자 에이전트 실행·승인도 하지 않았다.
- 전체 화면 매트릭스 및 QA-1-03/QA-2-02/03/04 재판정은 리더의 최종 통합 통보 이후로 연기.

## 최종 통합 후 재검증 (실행 빌드 5ff040a)

- **QA-1-03 고침:** 격리 저장소에서 새 팀 목표로 제안을 받으면서 primary 브랜치가 `atrium-team/check-fresh-default-perm-5ef02c`로 생성됐다. Atrium 트리의 다른 새 팀은 `atrium-team/fixture-ui-active-742fd2`다 (`54-final-atrium-390-ko-dark.png`). 이름이 길면 사이드바 폭 때문에 끝이 말줄임되는 것은 여전히 보인다 (`44-final-fresh-lead-default.png`); 기존 16자리 불투명 문자열은 제거됐다.
- **QA-2-01 고침:** 팀 대시보드에서 팀장 세션 선택. 768px 상세에 `fixture-a · Fixture echo · Bypass`가 표시된다 (`39-final-inspector-768-en-light.png`). 이전 `bypassPermissions` 내부 ID가 보이던 증상은 이 fixture에서 재현되지 않았다. 모바일 상세 캡처 `42`는 시트 표시 중 찍혀 요약을 가리므로 증거에서 제외한다.
- **QA-2-02 고침:** 1440px 팀 맵의 팀장 노드가 이름·상태에 이어 실제 목표도 표시한다 (`final/14-nested-map.png`). 목표가 짧은 fixture이고 두 줄로 긴 목표가 표시되는 상황은 별도 시험하지 않았다.
- **QA-2-03/04 고침:** 영어·밝음·768px 목록에 `13 sec. ago`와 `Needs sign-off`가 표시된다 (`37-final-list-768-en-light.png`).
- **새 초기 모드:** 빈 새 팀 폼에서 fixture-a 플래너를 골라 합성 제안을 요청한 뒤 제안 없음 → 직접 편집으로 연다. 빈 팀장에 fixture-a를 처음 선택하면 `Bypass` (`44-final-fresh-lead-default.png`), 곧바로 역할 추가하면 상속된 fixture-a에서 `Bypass` (`45-final-fresh-role-default.png`). 팀은 시작하지 않았다. 이는 fixture의 결과이며 실제 Claude/Codex의 새 팀 기본값을 증명하지는 않는다.
- `scripts/team-isolated-smoke.mjs ... --management --archive-rpc --hold-ui`와 이 데몬에 연결한 `scripts/team-browser-smoke.mjs`의 18단계가 통과했다. 스크린샷은 `final/01-directory.png`부터 `final/18-map-light.png`까지다.

### 화면 조합과 한계

아래 파일명은 `docs/audit/qa-round-2/` 기준이다. `—`는 실제로 해당 조합을 확인하지 않았다는 뜻이다. 캡처된 범위에서 목록·제안의 주 버튼과 행은 겹치지 않았고, 모바일 제안은 세로 스크롤과 고정 시작 버튼이 보인다. 이는 미확인 영역이나 모든 터치 타깃의 44pt 충족까지 보장하지 않는다.

| 화면 | 1440 · 어두움 · ko | 768 · 밝음 · en | 390 · 어두움 · en |
|---|---|---|---|
| 팀 목록 | `final/01-directory.png` | `37-final-list-768-en-light.png` | `40-final-list-390-en-dark.png` |
| 대시보드·상세 | `final/14-nested-map.png`, `final/03-session-inspector.png` | `38-final-dashboard-768-en-light.png`, `39-final-inspector-768-en-light.png` | `41-final-dashboard-390-en-dark.png`; 상세 캡처 미완료 |
| 팀 만들기 | `final/07-goal.png` | `50-final-create-768-en-light.png` | `43-final-create-390-en-dark.png` |
| 제안 검토 | `final/09-proposal.png` | `51-final-proposal-768-en-light.png` | `52-final-proposal-390-en-dark.png` |
| 사이드바 | Atrium 트리 `53-final-atrium-1440-ko-dark.png` | 기본 트리 `37-final-list-768-en-light.png`; Atrium 트리 — | 기본 트리 `47-final-sidebar-390-en-dark.png`; Atrium 트리는 한국어 `54-final-atrium-390-ko-dark.png`, 영어 — |
| Panes | 빈 화면 `55-final-panes-empty-1440-ko-dark.png` | 빈 화면 `49-final-panes-empty-768-en-light.png` | 빈 화면 `48-final-panes-empty-390-en-dark.png` |

Panes의 실제 분할 배치는 세 조합에서 재검증하지 않았다. 이전 5af49d8의 분할 캡처 `28-panes-headers.png`만 있다. 390px Atrium 트리는 한국어로 열어 확인했으나 영어 조합은 미확인이다. 960px 이상 옆 상세는 한국어 넓은 캡처 기준이며 모바일·768px은 별도 상세 화면/시트다. 긴 브랜치명은 둘째 줄에서 말줄임될 수 있다.

### 미완료 후속

- `1678473`에서 'General 대화 보관 → 같은 General의 다른 대화 삭제 → 보관 대화 복원'은 실행하지 않았다. 기존 QA-1-04의 고침 판정은 삭제 단계를 포함하지 않는 `5af49d8` 결과로 한정한다.
- 실제 공급자의 새 팀장·역할 초기 기본 모드 및 새 팀의 미지원 모드 시작 버튼 잠금·재선택 해제는 화면으로 미검증이다. 앞의 AI 경로 기록과 테스트 근거를 참조한다.

## 보충(1678473)

격리 PASEO_HOME의 합성 ACP와 브라우저에서 실행했다. 아래 PNG는 모두 `docs/audit/qa-round-2/`에 있다.

1. **Panes 두 개: 확인.** fixture-ui-active 팀장과 Reviewer의 행 메뉴에서 각각 `Open in panes`를 선택했다. 1440·어두움·한국어에서는 두 패널이 나란히 보이고 선택되지 않은 머리의 보조 버튼은 숨겨지며 두 운영 지시는 미리보기와 `지시 펼치기`로 접혀 있다 (`supplement-panes-1440-ko-dark.png`). 768·밝음·영어에서는 두 패널이 연결되어 있음을 표시하고 한 패널씩 보여준다 (`supplement-panes-768-en-light.png`). 390·어두움·영어에서도 한 번에 하나씩 보이며 다음 버튼으로 Reviewer까지 이동했다 (`supplement-panes-390-en-dark.png`, `supplement-panes-390-reviewer.png`). 캡처된 머리와 대화·입력란에 겹침이나 의도하지 않은 가로 잘림은 보이지 않았다. 768에서는 두 번째 패널로의 전환을 별도로 재시험하지 않았다.
2. **Atrium 트리: 확인.** Sidebar 설정에서 Atrium Dev 보기를 고르고 768·밝음·영어, 390·어두움·영어에서 프로젝트·워크스페이스·하위 Reviewer 관계를 확인했다 (`supplement-tree-768-en-light.png`, `supplement-tree-390-en-dark.png`). 두 캡처에서 행과 버튼이 겹치지 않았다.
3. **General 보관·삭제·복원: 통과.** 같은 격리 General에서 fixture-a로 `General QA A`와 `General QA B keep response`를 각각 만들어 응답을 받았다. B의 `Fixture response.`를 확인하고 (`supplement-general-b-before.png`) B를 보관했다. A의 `Delete session` 확인창에서 삭제한 뒤 (`supplement-general-delete-a.png`) 최근 보관의 B를 Restore하여 열었다. B의 원래 질문과 `Fixture response.`가 다시 보였다 (`supplement-general-b-restored.png`). 사용자 데이터에는 접근하지 않았다.
