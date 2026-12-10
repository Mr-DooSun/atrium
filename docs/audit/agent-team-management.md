# 에이전트 팀 관리·생명주기 독립 QA

기준: 목표 §11 (21개 완료 조건), PR #89 (`91f9aca`), 2026-12-10.
검증 원칙: 운영 사용자 데이터나 실제 팀은 삭제하지 않는다. Git fixture는 임시 디렉터리에서만 생성·정리한다. 실제 Dev UI 검증은 리더가 지정한 합성 프로젝트/세션 및 검증 환경으로 제한한다.

## 기준선

- `/tmp/atrium-team-baseline.log`: Atrium 861개 중 860 통과, 1 실패. `tests/exec.test.ts:36`에서 존재하지 않는 명령의 spawnError를 ENOENT로 기대했지만 PATH 조회 과정에서 EACCES 발생.
- 리더가 절대경로 missing fixture로 수정한 후 해당 suite 24/24 통과했다고 보고. 전체 통합 재실행은 별도 검증한다.
- 기존 PR #89 테스트와 새 회귀 파일은 구분한다. 기존 테스트 제목/시나리오가 존재하는 것만으로 최신 통합 통과를 선언하지 않는다.

## 완료 조건별 매트릭스

상태: **통과** = 독립 실행 결과로 확인, **대기** = 테스트/검토 경로는 정했으나 통합 결과 미확인, **UI 대기** = 실제 Dev 확인 필요. 일부 테스트의 통과는 완료 조건 전체 통과와 구별한다.

| # | 완료 조건 | 독립 검증·기존 증거 경로 | 현재 |
|---|---|---|---|
| 1 | 사이드바 상단 팀 관리 접근 | 상단 메뉴 클릭 → 관리 화면, 다른 메뉴 및 일반 세션 회귀 | 통과 (등록/실 UI 전역 메뉴) |
| 2 | 프로젝트별 통합 조회 | 같은 이름의 여러 팀, 프로젝트 A/B, 동일 ID의 다른 호스트; `team-lifecycle-regression.test.ts` legacy raw JSON + index; 관리 목록 실제 조회 | 통과 (목록·검색 실 UI, 호스트/프로젝트 테스트) |
| 3 | 상태별 검색·필터 | 운영/완료대기/구성중/종료, 이름·프로젝트 검색과 필터 동시 적용, 결과 없음 | 통과 (상태 필터·검색 실 UI) |
| 4 | 관리 화면 프로젝트 선택·신규 | 선택한 프로젝트에만 draft 생성, 기존 세션/작업 위치 변경 없음; 비Git 및 Git 프로젝트 확인 | 통과 (프로젝트 선택·새 초안 저장) |
| 5 | 팀 만들기 화면 저장 팀 영역 제거 | 신규 화면과 관리 목록 책임 분리, 기존 저장 팀 접근 가능 | 통과 (저장 목록 제거·중복 액션 수정 실 UI) |
| 6 | 실행 승인 후 구성 도우미 자동 종료·정리 | `team-operations.test.ts` planner proposes only a draft; 팀장만 실행, helper archive, 일반 origin 세션 보존 | 통과 (회귀 및 실제 격리 SDK 승인) |
| 7 | 초기화 실패 후 재시도 | `team-operations.test.ts` ambiguous leader create / workspace failure; 실패 후 기존 ID/워크스페이스를 재사용하고 중복 생성 없음 | 통과 (초기화 실패·동일 예약 재시도 회귀 fixture; 실제 실패 GUI 재현 미실시) |
| 8 | 팀 이름·팀장 이름 중복 제거 | 같은 이름/다른 이름, 구형 팀장 제목 및 사용자 제목을 구분하여 트리 표시 | 통과 (Dev role-centric tree 실 UI) |
| 9 | 불필요한 # 접두사·내부 ID 제거 | 사용자 입력 "# User-defined name" 원형 보존(독립 fixture); 시스템 생성 접두사만 정리, 실경로/브랜치 식별과 내부 workspace ID 숨김, 일반 세션 영향 없음 | 통과 (Q-01 실 UI 해결 및 사용자 # 원형) |
| 10 | 종료된 팀 사이드바 자동 제거 | 독립 partial closure fixture: closing은 유지, closed 기록은 index에서 제외; 변경 구독 및 UI 자동 갱신 확인 | 통과 (Q-01 실 UI 해결·팀 heading 실시간 제거) |
| 11 | 종료 팀 별도 목록 | legacy closedAt 없는 구형 종료 기록도 ended 분류, updatedAt 대체; ended 검색 및 목록 상세 확인 | 통과 (ended 탭 및 종료 시각 실 UI) |
| 12 | 기존 상세·복제 유지 | 종료 레거시 팀의 구성만 복제, 세션·worktree·closedAt 미복제, 동시 재요청 한 건만 생성; 실제 상세/복제 확인 | 통과 (상세 및 독립 복제 초안·역할 실 UI) |
| 13 | 팀 전용 worktree 격리 | `team-sessions.test.ts` isolated deterministic worktrees, ordinary directories, legacy bindings, foreign identity; 같은 프로젝트 여러 팀의 전용 branch/worktree 및 비Git 루트 유지 | 회귀 및 격리 SDK smoke 통과 |
| 14 | 미커밋·미병합 작업 보존 | `team-cleanup.test.ts` dirty/ignored/unmerged/locked/hidden changes; 조기 종료·일반 세션/terminal 사용 시 보존 | 회귀 및 격리 SDK smoke 통과 |
| 15 | 안전한 worktree 정리 | `team-cleanup.test.ts` integrated clean, leaf-first, idempotent, ambiguous archive/lost response, foreign occupancy + symlink + pagination, active terminals | 회귀·실제 명시 정리 RPC 및 UI confirmation 통과 |
| 16 | 운영 레거시 팀·일반 세션 유지 | raw PR #89 JSON migration-free load, shared workspace ownership 미추정, 명시적 agent ID만 연결, archived helper/ordinary origin 미연결; 실제 UI 일반 메뉴 확인 | 회귀 및 다른 active 팀 보존 실 UI 통과 |
| 17 | 재시작 복구 | 독립 fixture store 재생성 후 active/closing/closed 역사 및 시각 보존; stale revision 거부; SDK/앱 실제 재연결 | 통과 (격리 daemon 재시작 및 Dev plugin reload 보존) |
| 18 | 호스트·프로젝트 격리 | 두 host 파일에 같은 team/agent ID, 같은 host 내 두 프로젝트, 종료·복제 시 외부 레코드 바이트/내용 불변; `team-view/team-sessions/team-cleanup` 추가 검증 | 회귀 및 격리 SDK smoke 통과 |
| 19 | 전체 타입 검사·회귀 | `npm run typecheck`, `npm run typecheck:tests`, `npm test`, team suite | 통과 (1195/1195, 타입 2종) |
| 20 | Atrium Dev 실 UI 동작 | 리더와 합성 fixture에서 메뉴→필터→생성→승인→상세/복제→종료/실패 재시도→앱 재시작 검증. 사용자/운영 데이터 미변경 | 통과 (격리 Dev 및 운영 Dev 실제 UI, 최종 완료 승인 문구 확인) |
| 21 | README/CHANGELOG/설계 | 관련 기능/기록 보존/안전 정리/호스트 범위 문서와 구현 일치 검토 | 통과 (candidate 변경 검토) |

## 독립 회귀 테스트

`node --import tsx --test tests/team-lifecycle-regression.test.ts`: 4/4 통과 (초기 구현 시점).

- 원시 PR #89 v1 JSON에 신규 optional 필드 없이 운영/종료 팀을 구성. 조회 자체가 파일을 변경하지 않는지 바이트 단위 확인.
- 종료 팀 구성 복제 시 다른 프로젝트를 명시하고, 두 store 인스턴스의 동일 ID 동시 요청 중 한 건만 저장. 원본/다른 호스트를 그대로 유지.
- partial closure를 저장하고 새 store 생성으로 재시작 모델링. stale revision 거부, 최종 closure의 명시적 closedAt 영속화, 실행 workspace/세션 ID 이력 보존, sidebar index 제외를 확인.
- store 재생성은 실제 앱/daemon 재시작의 대체가 아니며 UI 검증은 별도로 수행한다.

## 격리 SDK/daemon 실동작 기준선

운영 Dev checkout 변경 금지 지시를 준수했다. 설치 대상은 임시 home 아래 bare clone의 커밋된 PR #89 ref이며, 가짜 ACP provider만 활성화한 loopback daemon이다. daemon server ID가 임시 home의 server-id와 일치하는 것을 확인한 뒤 RPC를 호출했다. 종료 시 테스트 전용 daemon만 정지하고 임시 home을 제거했다.

- 원본 smoke: `/tmp/atrium-qa-smoke-baseline.log`, exit 0, 5개 PASS. 두 팀 별도 worktree/branch/파일, 서로 다른 팀원, plugin reload, 안전한 clean member 삭제 및 dirty/primary 보존 확인.
- 확장 smoke: `/tmp/atrium-qa-smoke-extended.log`, exit 0, 7개 PASS. 추가로 세 번째 팀의 미병합 커밋 보존, 별도 비Git 프로젝트 루트 실행 및 파일 보존, 실제 격리 daemon stop/start 후 기존 팀/agent/workspace ID 유지 및 정상 완료/종료를 확인했다.
- 두 실행 모두 제품 설치 ref는 PR #89(91f9aca). 확장된 smoke script와 fake provider는 현 작업 디렉터리 버전으로 실행. 신규 통합 제품에 대해서는 통합 커밋에서 다시 실행한다.
- 원시 레거시 fixture와 실제 sidebar logic을 조합한 추가 테스트도 4/4 통과: 생성형 접두사의 단일 제거, 사용자 # 원형 보존, 다른 일반 세션이 달린 트리 미제거, 공유 legacy workspace 미제거.
- 실제 Atrium Dev GUI는 리더의 환경 판단 대기이며 이 smoke의 통과를 GUI 통과로 계산하지 않는다.

- 통합 ref 전용 옵션 `node scripts/team-isolated-smoke.mjs <branch> --management` 준비 완료: 명시적 종료 시각, primary/member inspection, unsafe clean/record delete 거부, retained member가 safe로 바뀐 후 정리, safe primary cleanup evidence, stale revision 및 레코드만 삭제 확인. 이 옵션은 신규 API가 없는 PR #89에는 실행하지 않았다.

### 격리 Web UI 검증 절차

운영 Dev를 전혀 변경하지 않고 합성 UI를 검증하려면 통합 커밋 이후 다음을 실행한다.

```sh
node scripts/team-isolated-smoke.mjs <통합-로컬-브랜치> --management --hold-ui
```

- smoke 검증 성공 이후에만 UI hold 진입. 임시 home, loopback 포트, 가짜 ACP provider, Git/비Git 합성 프로젝트만 사용. 기존 종료 팀에 더해 비Git 운영 팀, 완료 확인 대기 팀, 사용자 이름이 `#`로 시작하는 구성중 팀을 추가한다.
- `UI READY`에 출력된 loopback URL과 `UI HOLD`에 출력된 PID를 검증자에게 전달한다. 브라우저에서 해당 URL만 사용하며 운영 서버/계정/사용자 데이터를 연결하지 않는다.
- UI 검증이 끝나면 해당 PID에 SIGTERM을 보내거나 실행 터미널에서 Ctrl-C. 최대 20분 후에도 자동으로 정리한다. 기존 스크립트의 finally에서 합성 에이전트 보관, 격리 daemon 정지, temp home 삭제를 수행한다. `PASS: isolated daemon stopped`, `PASS: temporary fixture home removed`를 확인한다.
- 정리 실패 시 생성된 fixture home을 출력하고 보존한다. 이 경우 출력된 임시 home과 daemon identity를 확인한 뒤 해당 home으로만 stop을 재실행하고, 정지 확인 후 해당 디렉터리만 제거한다. 실제 사용자 home이나 다른 daemon의 파일은 삭제하지 않는다.

PR #89에서 `--hold-ui` 옵션 자체를 검증했다(`/tmp/atrium-qa-hold-ui-baseline.log`): 임시 loopback Web UI HTTP 200, 합성 운영/완료대기/구성중 팀 준비, SIGTERM 종료 후 daemon stop 및 temp home 삭제 성공, exit 0, 해당 포트 재접속 실패(curl exit 7). 이 검증은 Web UI의 접근 가능성과 수명 관리 검증이며 최신 UI 자체의 클릭 검증은 아니다.

최신 통합 정책은 팀 종료 시 clean worktree도 보존하므로 `--management` 모드는 종료 직후 clean/dirty/unmerged 보존 확인 뒤 명시적 safe clean RPC로 삭제를 검증하도록 준비했다.

## 통합 candidate 독립 검증 (69d6e472e14d9f363987a2e9814d35fc8b3c10f1)

브랜치 `atrium-team/9ca32bbaaee675e5`가 해당 커밋을 가리키는지 확인했다. 운영 Dev source 및 실제 사용자 home은 변경하지 않았다.

| 검증 | 결과 | 로그 |
|---|---|---|
| npm run typecheck | exit 0 (Atrium/Toolbox) | `/tmp/atrium-qa-candidate-typecheck.log` |
| npm run typecheck:tests | exit 0 (Atrium/Toolbox) | `/tmp/atrium-qa-candidate-typecheck-tests.log` |
| npm test | exit 0: Atrium 885/885, Toolbox 307/307, 총 1192/1192 | `/tmp/atrium-qa-candidate-test.log` |
| isolated --management --hold-ui | 모든 smoke 검증 단계 PASS, UI READY. UI 검증 후 정리 대기 | `/tmp/atrium-qa-candidate-smoke.log` |

- PR #89의 EACCES 기준선 실패가 candidate 전체 통과로 해소되었다.
- `--hold-ui`는 RELEASING.md와 같은 folder source 개발판을 임시 home/atrium-live에만 설치한다. manifest ID/name과 dev-label을 개발판으로 설정하고 node_modules도 복사한다. daemon runtime list의 ID, 표시명, directory source identity 및 canonical path 대조 통과. SDK 버전에 따라 source 필드가 생략되므로 harness는 `installation.identity.kind`도 확인하도록 수정했다. 설치된 제품 소스는 candidate commit 그대로이며 허가된 임시 개발 표시 2개 파일만 변경했다.
- 네 팀 실제 승인/생성, Git팀 3개의 전용 branch/worktree, 비Git 별도 프로젝트, 가짜 멤버 profile, reload와 실제 daemon restart 복구 통과.
- 종료 직후 clean/dirty/unmerged 및 primary worktree를 보존하고 에이전트는 보관함을 확인했다. 종료된 팀 inspect의 상태 및 dirty/unmerged/nonGit clean 거부, retained가 있을 때 record delete 거부, 안전한 member/primary 명시 정리와 증거, stale revision 거부 후 레코드만 삭제, 다른 팀·비Git 파일 보존을 실제 RPC로 확인했다.
- README/CHANGELOG 및 설계 문서의 신규 목록·팀 분류·격리·도우미 보관 타이밍·종료/정리 분리·레코드 삭제 정책이 구현과 일치하는지 확인했다.
- UI hold가 준비되어 리더에게 URL과 PID를 전달했다. 실제 GUI 탐색/클릭 기계적 검증은 리더의 결과를 반영한 후에만 완료로 표시한다.

### 동일 runtime ID의 디렉터리 source 전환 별도 검증

`/tmp/atrium-qa-source-switch.log`: 현재 UI hold daemon과 별개의 임시 홈/loopback daemon에서 candidate를 두 디렉터리 A/B에 복제하여 둘 다 동일 manifest ID `atrium-dev`를 지정했다.

- A 설치 및 running 확인. CLI에서 B를 같은 ID로 설치하면 exit 1, `Plugin ID "atrium-dev" is already configured`. SDK `installDirectoryPlugin`도 거부. A disable 후에도 B install은 거부.
- 합성 A를 명시적으로 remove한 뒤 B를 설치하면 동일 runtime ID로 B running. A/B의 소스 파일은 각각 유지되었다. 별도 테스트 daemon stop 및 temp 삭제 확인.
- Paseo 플러그인 제거는 저장된 플러그인 설정도 삭제할 수 있으므로 실제 운영에서 source를 바꾸려면 사용자 승인과 설정 보존·복구 검토가 필요하다. 이번 테스트는 운영 source나 설정을 변경하지 않았다.

### 최초 candidate 실 UI 확인 (리더 수행)

리더가 격리 `Atrium Dev`에서 전역 메뉴, 상태 필터/검색, 사용자 입력 # 이름, ended dirty/unmerged 보호 및 clean confirmation, 프로젝트 선택 및 새 초안 저장, role-centric 팀 트리를 확인했다. 합성 fixture만 사용했다.

**Q-01 (재현됨, 미해결):** 이미 종료된 팀의 추가 worktree(팀원이 보관되며 빈 workspace가 됨)가 프로젝트 일반 트리로 다시 노출되고 내부 `wks` ID가 표시된다. 목표 #9, #10의 실 UI 조건을 만족하지 못한다. 재현 경로: 종료 완료된 `fixture-unmerged` 등의 보존된 추가 worktree를 포함하는 Git 프로젝트의 sidebar를 확인한다. 기대: 종료팀 소유임이 명시적으로 확인되는 빈 추가 workspace는 일반 트리에 나타나지 않으며, 일반 세션/사용자 소유 workspace는 계속 표시된다. 실제: 종료된 팀의 추가 workspace 빈 항목 및 내부 ID 노출. 독립 UI/서버 검증에 통과했더라도 이 렌더 결함은 별도 실패로 유지한다.

- 리더가 sidebar 담당자에게 수정 요청 완료. QA는 생산 코드 변경 없이 후속 candidate 회귀 및 실 UI 확인을 대기한다.
- 기존 UI hold는 유지 중(HTTP 200 확인). 후속 candidate 전환/종료는 리더 지시에 따라 처리한다.

### 추가 최초 candidate 실 UI 증거 (리더 수행)

- 완료 승인 대기 팀 heading → 팀 관리 패널 → 완료 승인·종료 동작으로 해당 팀 heading이 프로젝트 트리에서 실시간 제거되는 것을 확인했다. ended 탭에서 종료 시각 표시 및 다른 팀의 active 상태 유지도 확인했다. #10의 팀 heading 제거는 통과이나 Q-01의 추가 worktree 빈 행 결함은 별도로 미해결이다.
- 종료 팀 상세/복제 모달에서 별도 독립 초안 및 구성·역할 복제를 확인했다(#12 통과).

**Q-02 (재현됨, 미해결):** 종료 확인 대화상자에 과거 정책인 자동 worktree 정리 안내가 남아있고 초안 화면에서 액션이 중복 표시된다. 기대: 종료는 기록 및 worktree 보존이고 정리는 명시적 별도 요청임을 오류 없이 설명하며 초안 액션을 중복 표시하지 않는다. 실제: 이전 자동 정리 안내, 중복된 draft 액션. #5/#20의 UI 품질 검증을 보류한다. UI 담당자가 수정 중이며 후속 candidate에서 최신 문구와 단일 액션을 재확인한다.

Q-01은 sidebar 담당자가 수정 완료 보고했으나 추가 active Git workspace ID 표시는 검토 중이다. 독립 QA는 후속 candidate 및 실제 UI 재확인이 있기 전까지 해결로 분류하지 않는다.

## 후속 candidate (a586841094dc3021c7c520457ba6fbef086c1de8)

- 리더가 UI 조작을 중지한 후 기존 격리 daemon의 ID/설치 source canonical path를 재확인했다. Dev manifest와 dev-label 두 변경을 임시 home에 백업한 뒤 오직 그 격리 source만 fetch/checkout(detached SHA) 했다. 변경 patch가 동일함을 확인하고 해당 loopback daemon의 `atrium-dev`만 reload했다. 운영 Dev는 변경하지 않았다.
- reload 전후 8개 fixture의 팀 ID, 프로젝트/작업 공간, 상태, 세션/팀원 및 worktree ID/상태가 동일했다. SDK에서 running, `Atrium Dev` 표시명, 동일 directory source 확인.
- 추가로 합성 Git 프로젝트에 `Fixture Git active badge` team을 만들고 기존 가짜 profile의 팀장이 idle인 active 상태, 전용 Git worktree가 임시 home 아래에 있음을 확인했다. 리더에게 기존 UI 주소 재개 가능 및 새 fixture 이름을 전달했다.
- 로그: `/tmp/atrium-qa-reload-a586841.log`. 최종 전체 검사·fresh smoke 및 Q-01/Q-02 실 UI 재확인은 진행 중.

### 후속 candidate 최종 자동 검사

| 검증 | 결과 | 로그 |
|---|---|---|
| npm run typecheck | exit 0 (Atrium/Toolbox) | `/tmp/atrium-qa-final-typecheck.log` |
| npm run typecheck:tests | exit 0 (Atrium/Toolbox) | `/tmp/atrium-qa-final-typecheck-tests.log` |
| npm test | exit 0: Atrium 888/888, Toolbox 307/307, 총 1195/1195 | `/tmp/atrium-qa-final-test.log` |
| fresh --management (별도 격리 daemon) | exit 0, 10개 PASS, daemon stop 및 temp 제거 | `/tmp/atrium-qa-final-smoke.log` |

### Q-01, Q-02 후속 실 UI 검증

- **Q-01 해결 확인 (리더 수행):** Git 프로젝트에 일반 main과 active 팀만 표시되고 보존된 `fixture/team-managed-c` 빈 행이 보이지 않는다. 새 synthetic active Git 팀의 팀장에는 실제 branch만 시각 렌더되며 내부 workspace folder chip은 제거되었다. 전체 경로의 접근성 상세는 유지된다. 일반 세션과 실행 팀이 정상 표시된다.
- **Q-02 부분 해결 확인 (리더 수행):** 초안 상세에 초안 삭제 한 개, 팀 refresh 한 개만 표시되고 saved list가 없다. 조기 종료 confirmation의 안내가 모든 worktree와 팀 기록을 보존하고 관리 화면에서 별도 정리를 수행하는 최신 정책과 일치한다. 완료 승인 confirmation 안내 문구는 추가 확인 대기.
- 추가 완료 승인 UI 확인용 `Fixture completion approval final`을 동일 격리 daemon에 가짜 provider로 생성하여 completion-pending 및 실제 보고서, leader idle 상태를 확인했다. 기존 active 팀 상태/leader ID 불변. 로그 `/tmp/atrium-qa-final-ui-completion.log`. 리더에게 UI 검증 재개 안내 완료.

### 최종 audit freeze 및 환경 정리

- 사용자가 Chrome에서 실제 업무를 진행 중이므로 추가 GUI 조작은 중지했다. Q-02의 조기 종료 문구와 초안 액션은 후속 candidate 실제 UI에서 확인 완료. 완료 승인 문구는 `client/team/management-panel.tsx:209`에서 완료 여부로 `confirmCompletionHint` / `abortTeamHint`가 선택되고, `client/team/strings.ts` 9개 locale 모두 세션 보관, 모든 worktree·팀 기록 보존, 관리 화면의 명시적 정리를 명시하는 것을 독립 코드 검토로 확인했다. `tests/team-management-ui.test.ts`의 완료 승인 stale revision 차단, 현재 승인 후 close, closing retry 및 조기 종료 별도 confirmation 테스트는 최종 전체 회귀에서 통과했다. 앞선 candidate에서 실제 완료 승인 동작·트리 제거·종료 시각 표시도 통과했다.
- `Fixture completion approval final`의 completion-pending 상태, 실제 보고서, leader idle, 이전 active 팀 불변을 별도 실제 RPC로 검증했다(`/tmp/atrium-qa-final-ui-completion.log`). 이를 이용한 최종 완료 승인 문구의 **실제 브라우저 표시만 미검증**이다. Q-02는 코드/테스트·조기 종료 실 UI 검증으로 수정 확인하되 해당 GUI 범위는 미검증으로 남긴다.
- 최종 후보 `a586841094dc3021c7c520457ba6fbef086c1de8`의 전체 타입 검사와 1195/1195 회귀, 별도 fresh --management smoke 10개 PASS 및 정리 확인을 최종 자동 검증 결과로 동결한다.
- UI 조작 없이 검증을 종료하라는 리더 지시에 따라 원래 UI hold 스크립트에 SIGTERM을 보냈고, 해당 격리 daemon stop 및 temp home 삭제 로그를 확인했다. 스크립트 exit 0, temp home 부재, PID 종료, 포트 55524 재접속 실패(curl exit 7). 추가 합성 fixture 포함 모두 격리 home 안에서 제거되었다. 운영 Dev checkout(기존 61개 로컬 변경)과 기존 실제 사용자 저장소/세션/Chrome은 조작하지 않았다.
- 로그 `/tmp/atrium-qa-candidate-smoke.log`의 최종 두 줄: PASS: isolated daemon stopped / PASS: temporary fixture home removed.
- 최종 매트릭스는 자동 검증과 실 UI 확인을 구분한다. 실패 초기화의 실제 GUI 재현 및 후속 최종 완료 승인 문구의 실제 브라우저 렌더 확인은 수행하지 않았다. 그 외 확인된 범위에서 Q-01은 해결, Q-02는 후속 코드/테스트 및 관찰된 조기 종료·초안 UI로 해결 확인했다.

운영 Dev 등록/source 전환은 별도 사용자 승인 대기 상태이며 이번 QA 범위에서는 수행하지 않는다. 기존 사용자 checkout과 설치 등록을 보존한다. 최종 독립 QA 문서 freeze 완료.

## 운영 Atrium Dev 반영 (사용자 승인 후)

- 구현 후보 `a586841094dc3021c7c520457ba6fbef086c1de8`을 새 독립 worktree `<isolated-dev-checkout>`에 준비하고 개발판 manifest 및 Dev label만 적용했다.
- 사용자 승인 후 기존 설정, 팀 자료 및 원본 Dev 변경사항의 패치를 `<private-backup-directory>`에 권한 0700으로 백업했다. 기존 소스와 미커밋 변경사항은 그대로 두었다.
- 기존 `atrium-dev` 등록만 제거하고 동일 ID로 새 directory source를 등록했다. CLI에서 `Atrium Dev / running`과 새 경로를 확인했다. 나머지 플러그인 등록은 변경 전후 동일했다.
- 실제 Paseo 클라이언트에서 해당 Dev를 허용하고 전역 에이전트 팀 메뉴, 기존 운영 팀·완료 승인 대기 팀 목록과 역할 중심 프로젝트 트리, 일반 세션의 표시를 확인했다. 실제 완료 승인 확인 창에서 모든 worktree 및 팀 기록 보존, 별도 명시 정리 안내가 올바르게 렌더링됨을 확인하고 취소했다. 실제 팀 종료/삭제/정리는 실행하지 않았다.
- 백업과 현재 팀 저장소를 대조하여 기존 6/6 팀의 프로젝트, workspace, 상태 및 세션/worktree 식별자가 모두 유지되었음을 확인했다. 원본 Dev HEAD, tracked diff SHA256 및 untracked 파일 해시 또한 기존과 완전히 일치했다.
- 초기화 실패는 모의 회귀 테스트에서 안전하게 재현했다. 실제 운영 에이전트에는 오류를 유발하지 않았다. SDK archive에는 원자적 precondition이 없으므로 마지막 확인 후 외부 프로세스가 작업 공간을 변경하는 경쟁 가능성은 남아 있다.
- PR 생성·main 병합·공식 릴리스는 미수행.
