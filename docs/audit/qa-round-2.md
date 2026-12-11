# QA 2회차 — 진행 중

| ID | 결과 | 심각도 | 요약 | 근거 |
|---|---|---|---|---|
| QA-1-01 | 부분 고침 · 추가 확인 필요 | 높음 | fixture-a→b 모델·추론·모드 유지, 기본 모드 일부 확인 | `32-ai-before-complete.png`, `33-ai-after-complete.png`, `23-role-default.png` |
| QA-1-02 | 고침 | 보통 | 390px에서 다섯 노드 관계가 한 화면에 표시 | `25-map-390.png` |
| QA-1-03 | 남음 | 낮음 | 생성 브랜치의 긴 16자리 문자열이 사이드바에 상시 표시 | `24-sidebar-390.png`, `26-inspector-id.png` |
| QA-1-04 | 고침 | 높음 | 일반 대화 보관 후 되살리고 원래 메시지 확인 | `29-restore-success.png` |
| QA-1-05 | 고침 | 보통 | 공통 운영 지시 접힘, 역할과 작업은 표시 | `27-pane-collapsed.png` |
| QA-1-06 | 고침 | 낮음 | 비선택 패널의 보조 머리 버튼 숨김 | `28-panes-headers.png` |
| QA-2-01 | 남음 | 낮음 | 세션 상세에 실행 모드 내부 ID 노출 | `26-inspector-id.png` |
| QA-2-02 | 남음 | 낮음 | 대시보드 팀장 노드에 사용하지 않는 세로 공간이 큼 | `14-nested-map.png` |
| QA-2-03 | 새 문제 | 보통 | 영어 팀 목록의 상대 시간이 한국어로 표시됨 | `30-list-768-en-light.png` |
| QA-2-04 | 새 문제 | 낮음 | 좁은 팀 목록의 완료 승인 대기 상태가 잘림 | `30-list-768-en-light.png` |

- 대상: `atrium-team/integration` `5af49d8e447a0d147c9190b93ec33ab212f02e46`, 격리 PASEO_HOME, 합성 ACP만 사용.
- **부분 결과**: 전체 폭·언어·테마와 AI 예외 경로는 아직 미완료. 통합 빌드와 설치 앱을 혼동하지 않는다.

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
