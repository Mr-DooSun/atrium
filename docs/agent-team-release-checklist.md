# Atrium Team 출시 준비 기록

**사용자 승인 버전:** Atrium 0.18.0. Toolbox는 이번 범위가 아니며 별도로 출시한다. 기준은 [요구사항](agent-team-requirements.md), [구현 계획](agent-team-implementation-plan.md), [RELEASING.md](../RELEASING.md)이다.

## 기능 PR

| 순서 | 범위 | PR |
|---|---|---|
| 1 | 팀 도메인 | [#67](https://github.com/Mr-DooSun/atrium/pull/67) |
| 2 | 저장소와 RPC | [#68](https://github.com/Mr-DooSun/atrium/pull/68) |
| 3 | 세션·worktree | [#69](https://github.com/Mr-DooSun/atrium/pull/69) |
| 4 | 운영 도구 | [#70](https://github.com/Mr-DooSun/atrium/pull/70) |
| 5 | 구성 UI | [#71](https://github.com/Mr-DooSun/atrium/pull/71) |
| 6 | 사이드바 | [#72](https://github.com/Mr-DooSun/atrium/pull/72) |
| 7 | 관리와 종료 | [#73](https://github.com/Mr-DooSun/atrium/pull/73) |
| 8 | 통합 검증과 출시 준비 | [#74](https://github.com/Mr-DooSun/atrium/pull/74) |
| 9 | 새 탭 메뉴 | [#75](https://github.com/Mr-DooSun/atrium/pull/75) |
| 10 | 행 옵션과 프로젝트 이름 | [#76](https://github.com/Mr-DooSun/atrium/pull/76) |
| 11 | 계층 들여쓰기 | [#77](https://github.com/Mr-DooSun/atrium/pull/77) |
| 12 | 이니셜 제거와 여백 복원 | [#78](https://github.com/Mr-DooSun/atrium/pull/78) |
| 13 | 프로젝트 설정 및 새 작업 팝업 | [#79](https://github.com/Mr-DooSun/atrium/pull/79) |
| 14 | 새 작업 팝업 디자인 | [#80](https://github.com/Mr-DooSun/atrium/pull/80) |
| 15 | 열린 터미널 점유 시 worktree 보존 | [#81](https://github.com/Mr-DooSun/atrium/pull/81) |

## 변경 사항 요약

- 동일 작업 공간에 여러 독립 팀을 구성하고, 계획 AI·팀장·역할별 팀원의 Paseo 프로필과 모델을 선택한다. 구성안을 대화로 수정하고 명시적으로 승인한 뒤 실행한다.
- 실제 부모·자식 세션 관계와 worktree를 유지하면서 팀 내 위임, 제어, 메시지, 관리 화면, 한도 및 상태 복구를 제공한다.
- 팀장 완료 보고와 사용자 확인 뒤 팀 세션을 보관한다. 조건을 충족한 팀 소유 worktree만 정리 대상으로 삼고 불확실한 변경은 보존한다.
- 기존 paseo-agent-team 기록 자동 이전 및 연동이 없다. 사용량 소진 감지, 계정 자동 전환 및 자동 재개는 후속 개발이다. 실행 한도는 Atrium 관리 경로에 한정되며 원자적 SDK archive 전제조건은 제공되지 않는다.

## 개발 브랜치 통합 검증 결과

- `npm run typecheck`, `npm run typecheck:tests`, `npm run sync:common -- --check`: 통과.
- `npm test` (기본 PATH, PASEO_HOME 해제): Atrium 816/817 통과. 알려진 시스템 권한 오류 1건: `spawn atrium-definitely-not-installed-xyz EACCES` (`tests/exec.test.ts`). 실패로 후속 Toolbox 검사가 실행되지 않음.
- `npm test` (PATH에서 `/usr/local/bin` 제외, PASEO_HOME 해제 및 별도 임시 PASEO_HOME 설정 각각): Atrium 817/817, Toolbox 307/307 통과. 테스트를 삭제하거나 생략하지 않았다.
- `node scripts/team-isolated-smoke.mjs feat/team-validation`: 커밋 `70c6ebf` 기준 로컬 bare clone 관리 설치, 동일 작업 공간의 두 팀 구성·승인, 프로필이 다른 팀원과 각각의 worktree, 플러그인 재로드 후 저장 상태·세션 ID 유지, 완료 승인과 보관, 깨끗한 worktree 삭제·변경 파일 유지, 격리 데몬 종료 모두 PASS. 실제 계정 대신 가상 ACP 공급자 두 개를 사용했다.
- 격리 웹 클라이언트(PR7, `6b1a8e8`): 사이드바 팀 표시, 구성 화면 진입, 프로필 선택, 초안 저장, 기존 팀의 완료 승인 대기·실행 한도·세션·worktree 상태 표시를 확인했다. 실제 Claude/Codex 호출, 사용량 기반 계정 재선택, 모든 기기·언어의 시각 검증은 하지 않았다. 출시 후보에서 브라우저 콘솔과 4절의 전체 출시 점검을 다시 수행한다.
- 독립 검토에서 지적한 작업 공간 참조 및 실패 정리, 기본 모델 식별자 중복 등은 수정했다. Toolbox 소스와 실제 사용자 설정은 변경하지 않았다.

## 출시 전 확인

- [x] 각 기능 PR 독립 검토 및 검사 결과, 통합 검증 결과를 최종 확인한다. `npm run typecheck`, `npm run typecheck:tests`, `npm test`, `npm run sync:common -- --check`; 원래 PATH의 EACCES 결과와 `/usr/local/bin`을 제외한 결과를 함께 기록한다. 테스트를 생략하지 않는다.
- [x] RELEASING 3절·4절에 따라 격리 데몬 설치와 클라이언트 로드를 확인하고 검증 범위 및 미검증 항목을 명시한다. 시험에 띄운 에이전트는 보관한다. 실제 계정 데이터는 출력하지 않는다.
- [x] 팀 문구 9개 언어, i18n-parity·locale-quality 및 listing/manifest/Data access 정합성을 검사한다. Toolbox 변경이 없는지 확인한다.

## v0.18.0 최종 후보 검증

- 타입 검사(앱·테스트), 공통 파일 동기화 검사, 독립 출시 후보 검토: 통과.
- 기본 PATH: Atrium 832/833, 기존 EACCES 1건. `/usr/local/bin` 제외 PATH: Atrium 833/833, Toolbox 307/307 (PASEO_HOME 해제 및 임시 홈 설정 각각).
- 격리 스모크: 두 팀의 구성·승인·별도 worktree·프로필, 리로드 후 세션 ID 유지, 보관과 clean/dirty worktree 정리, 데몬 종료 모두 PASS. 가상 ACP 공급자 사용.
- 격리 웹 UI의 영문 최신 화면으로 이미지 4종을 촬영하고 독립 검토했다. 사용자 데이터나 인증정보는 포함하지 않았다. 실제 Claude/Codex 호출 및 모든 기기·언어의 시각 확인은 범위 밖이다.
- 영문 marketplace description, README 링크, 이미지, 버전, CHANGELOG, Toolbox 소스 미변경을 검증했다.

## 사용자 승인 후 실행할 순서 (RELEASING 8절)

1. 사용자가 기능 PR 머지를 승인하면 의존 순서로 머지하고 실제 diff를 확인한다. 각 부모 PR의 squash merge 뒤 다음 PR을 최신 `origin/main`로 재배치하고 base를 main으로 바꿔 이미 머지된 변경이 중복되지 않는지 확인한 후 필수 검사를 다시 실행한다. 최신 `origin/main`에 release worktree를 생성한다.
2. 승인한 Atrium 버전으로 루트 `package.json`과 CHANGELOG Unreleased 및 비교 링크를 확정한다. Toolbox 버전은 그대로 둔다. 3절·4절 검사와 소개글, 기능, Data access, 검색성 검증을 다시 한다.
3. 버전 PR 검토 및 사용자 승인 뒤 squash merge하고 검증한 트리와 머지 트리를 대조한다.
4. 사용자 승인 뒤 확정 CHANGELOG 항목을 notes 파일로 만들고, 버전 PR 머지 SHA에 Atrium 태그 및 GitHub Release를 생성한다. 제안 버전을 승인한 경우의 예시: `gh release create v0.18.0 --target <merge-sha> --title "Atrium v0.18.0" --notes-file <notes-file>`.
5. 사용자 승인 뒤 getpaseo/plugins의 기존 `mr-doosun/atrium`을 업데이트한다. 제안 버전 예시: Source `https://github.com/Mr-DooSun/atrium/tree/v0.18.0`, Git reference `v0.18.0`, pluginPath 생략, commit은 태그의 머지 SHA, 기존 Sidebar·Workspaces·Orchestration·Utils 카테고리 유지. 계정 인증정보 접근 및 Toolbox 전용 기능의 capabilities가 유입되지 않았는지 검토한다.
6. 등록 심사와 배포를 확인한다. 실사용 데몬 업데이트·설치는 별도 확인 후 수행한다.

사용자가 기능 PR 머지와 v0.18.0 출시 및 마켓플레이스 갱신을 승인했다. #67–81은 독립 검토 후 머지되었다. 공개 레지스트리의 심사 및 반영은 외부 유지보수자에게 달려 있다. 실사용 데몬 조작은 이번 범위가 아니다.
