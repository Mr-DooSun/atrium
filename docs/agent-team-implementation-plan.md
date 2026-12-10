# Atrium Team 1판 구현 계획

기준: [요구사항](agent-team-requirements.md), [SDK 정적 검증](agent-team-sdk-check.md).
상태: 사용자 승인 이후 구현·통합 검증 진행. 출시 승인 전 중단점과 PR 현황은 [출시 준비 초안](agent-team-release-checklist.md)을 참조한다.

## 목표와 범위

하나의 프로젝트에 여러 팀을 만들어 운영한다. 새 팀의 전용 실행 작업 공간은 구성안 요청 또는 승인 시 생성한다. AI 계획자, 팀장 및 역할별 팀원이 Paseo에 등록된 provider/profile ID와 모델·추론 설정을 사용한다. 팀 ID로 소속을 식별하고 실제 Paseo 부모 관계와 worktree 위치는 별개로 유지한다. 사용량 소진 자동 감지·계정 전환·자동 재개는 후속 기능이다.

## 모듈

- shared/team: 도메인 모델, 검증, 상태 전이, 한도 계산, RPC 계약, 순수 트리 투영.
- server/team: 영속 저장, 생성 및 제어, 팀 도구, worktree 소유/정리, 복구, 상태 구독, registerTeam.
- client/team: 팀 생성·구성 대화, AI 선택, 팀 관리 패널, 팀 상태/역할 표시, registerTeam.
- index 서버/클라이언트 진입점은 등록과 정리만 담당한다. Toolbox와 공통 복사 파일은 건드리지 않는다.

## PR 순서

| PR | 변경 범위 | 완료 조건 |
|---|---|---|
| 1. 팀 도메인 | shared/team, 단위 테스트 | 팀 ID, 여러 팀, 역할 중복, 위임 깊이, 유한/무제한 한도, 상태 전이 및 입력 검증 |
| 2. 저장 및 RPC | server/team 저장소, RPC, registerTeam(server) | 팀별 영속화, 재시작 복구, 동시 쓰기·중복 방지, 손상 데이터 오류, 호스트 범위 격리 |
| 3. 세션 및 Worktree 생성 | server/team 생성·제어, SDK 어댑터 | 계획자/팀장/팀원 생성 시 명시적 부모·라벨·메타데이터 및 provider/profile ID 전달; 실제 작업 위치, 멱등성, 메시지와 중단/재개 |
| 4. 팀 운영 도구 | server/team 도구·상태·권한 | 팀원 생성 요청의 역할·한도 검증, 동일 팀 위임, 범위 초과 사용자 승인, 결과 보고, 팀 상태 구독 및 복구 |
| 5. 구성 화면 | client/team 및 registerTeam(client) | 자연어 목표, provider/profile·모델·effort 선택, 대화형 제안 수정, 승인 전 팀원 실행 금지, 복제·취소, 9개 언어 |
| 6. 사이드바 연동 | client/nested-sidebar.tsx, client/team, 필요한 순수 트리 도우미 | 같은 프로젝트의 N팀, 대기 역할 및 상태 표시, 기존 일반 세션/실제 부모 기반 보관·삭제 보존, worktree 배지, Create Team 메뉴 |
| 7. 관리 및 종료 | client/team 관리 패널, server/team 종료·정리 | 팀/개별 제어, 역할 수정, 사용자 완료 확인, 안전한 worktree 정리, 실패/미반영 보존 |
| 8. 통합 검증 및 출시 초안 | tests, 문서, CHANGELOG | 격리 데몬 검증 결과, 9개 언어 검사, 회귀 테스트, 출시 체크리스트 초안. 출시하지 않음 |

각 PR에는 해당 기능의 Unreleased 항목과 필요한 OVERVIEW Data access 변경을 포함한다. 사용자 승인 전에 머지하거나 출시하지 않는다.

## 진행 방식

- 각 작업은 origin/main 기반 별도 worktree. 의존 PR은 순차적으로 작업하며 선행 브랜치 변경을 적층한다. 머지 승인 전 PR base를 선행 PR 브랜치로 지정하여 각 PR의 diff가 단일 변경 단위만 나타내도록 한다. origin/main 갱신 시 rebase하고, 선행 PR이 실제 머지된 뒤에만 독립 base로 전환한다.
- nested-sidebar 및 공통 진입점 등 동일 파일 변경은 병렬 진행하지 않는다.
- PR별 새 독립 검토 담당에게 diff와 완료 조건을 제공한다. 팀장은 직접 diff·테스트 결과를 확인하며 수정 사항은 재검토한다.
- SDK 사용 불가 또는 요구사항/1판 범위 변경 필요 시 작업을 중단하고 사용자에게 선택지와 추천을 제시한다.
- 실사용 데몬과 사용자 설정은 변경하지 않는다. 에이전트 실행은 RELEASING.md 3절 격리 데몬 및 임시 홈에서 최소 구성으로 실행하고 종료 후 보관한다.

## 완료 조건 및 검사

- npm run typecheck / npm run typecheck:tests / npm test / npm run sync:common -- --check
- /usr/local/bin 권한 EACCES 본래 테스트 결과와 PATH에서 해당 경로를 제외한 결과 모두 보고. 테스트 삭제·skip 금지.
- i18n-parity·locale-quality, runtime-imports, common-files 및 RELEASING.md 4절 검사. 격리 데몬 관리 설치 running 및 클라이언트 로드 확인.
- 팀 두 개가 같은 프로젝트에 공존하고 각각 다른 worktree에서 작업하는 사례, 동일 역할 복수 생성, 위임, 범위 제한, 재시작 복구, 일반 세션 보존.
- 등록된 프로필 ID로 계획자/팀원 생성 확인. 인증정보를 읽거나 저장·출력하지 않는다.
- 완료 확인 후 조건을 통과한 Atrium 소유 worktree만 정리. 미커밋/미반영/사용 중인 worktree는 보존한다.
- 각 PR의 한 일·링크·검사 원문·미완료 및 이유·계획 변경점을 보고한다.

## 최종 중단점

CHANGELOG 초안과 RELEASING.md 8절 출시 순서를 제시한 뒤 사용자 승인을 기다린다. 머지, 버전, 태그, Release, 등록 및 실사용 플러그인 업데이트는 하지 않는다.
