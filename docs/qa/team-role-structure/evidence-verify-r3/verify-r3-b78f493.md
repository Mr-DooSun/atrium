## PR #105 독립 검증 3차 — 통과

검증 커밋은 `b78f49375635fc3f5dc38fe6557228ef99681b03`이다. 2차 통과 조건 두 건을 충족했다. 같은 커밋의 격리 데몬에서 사이드바 접기·펼치기, single 중복 요청 거절, 에이전트 UUID로 보낸 후속 메시지와 회신까지 재현했다. 요청된 범위에서 추가 차단 문제는 발견하지 못했다.

### 자동 검사와 예약 경로

지정 체크아웃은 개발판 설치 경로로 사용했고, 검사는 해당 커밋을 내보낸 별도 사본에서 실행했다.

| 실행 또는 시나리오 | 확인 결과 |
|---|---|
| `npm test` | **재현함.** 종료 0. Atrium 1,086/1,086, Toolbox 307/307. |
| `npm run typecheck` 및 `npm run typecheck:tests` | **재현함.** 각각 종료 0. 두 패키지 모두 통과. |
| 2차 `edge:` 파일 그대로 재실행 | **재현함.** 4건 중 2건 통과, 2건은 이전 결함을 기대한 단언에서 실패. 새 기대값을 적용하고 추가 경계를 포함한 독립 검사 17/17 통과. |
| 고아 queued와 누적 한도 | **재현함.** 동시 1·누적 2에서 A 실행, single B 대기, 리드 교체, A idle 후 새 ID C가 즉시 running. B는 세 번 refresh해도 queued이며 추가 인원은 total-limit. B에 보낸 메시지는 session-unavailable과 함께 다시 시작하지 않으며 사용자 보관 및 새 ID 재배정이 가능하다고 안내한다. `server/team/operations.ts:611`, `server/team/tools.ts:57`. |
| 고아 queued가 뒤늦게 시작할 가능성 | **확인함/재현함.** 두 한도에 여유를 두고 리드를 두 차례 교체했다. 자동 refresh에서 B가 실행되지 않았으며, 명시적 retry도 parent-unavailable이고 B의 SDK 생성 호출은 0건이었다. 요청자 agentId 대조는 queued → creating 저장 전에 실행된다. archived·removed·cancelled 부모는 다시 관찰해 활성화하지 않는다. 반대로 잠시 missing인 반장은 고아 판정 대상이 아니다. 하위 예약은 한 자리를 계속 차지해 다른 요청이 total-limit로 거절됐고, 같은 반장이 idle로 돌아온 뒤 정상 실행됐다. `shared/team/model.ts:446,455`, `server/team/operations.ts:233,398,442`. |
| 고아 creating·creation-failed | **재현함.** SDK 생성 오류 또는 미확정 creating 상태에서 리드를 교체하면 여전히 점유한다. creating은 저장 레코드로 주입해 동시·누적 점유 각 1을 확인했다. pendingRequestId와 사용자 보관 후 새 ID 안내를 주고, 세션이 없음을 대조해 보관한 다음 새 요청이 성공한다. `server/team/tools.ts:58`, `shared/team/model.ts:378,384,455`, `server/team/operations.ts:408`. |
| 기존 동작 | **재현함.** 최신 적격 single 담당자 우선, 최근 담당자 보관 후 이전 적격자 복귀, pool의 failed 팀원 깨우기와 1차의 나머지 10개 시나리오 통과. |

로컬 재현 파일은 `/tmp/atrium-pr105-r3.wTFYDG/tests/r3-verification.ts`이다. 같은 디렉터리의 상위 프로젝트에서 다음 명령을 실행한다.

```sh
cd /tmp/atrium-pr105-r3.wTFYDG
node --import tsx --test --test-name-pattern='review:|edge:' tests/r3-verification.ts
```

### b78f493 실제 데몬 — 재현함

격리 서버 `srv_tR4LTi9zVXSE`의 팀 `R3고정검증`(`gmxja4geox9ok`)을 fixture에 직접 만들었다. 플러그인 설치 출력의 소스는 지정한 체크아웃이고 상태는 running, 로그에는 Plugin ready가 있었다. 9.5의 선택 규칙과 별개로 이 시험에서는 역할·모델·후속 메시지의 UUID 사용을 목표에 명시했다.

- **사이드바.** 같은 리드의 pool 팀원 세 명이 실행 중에는 `독립검증 ×3 · 실행 3`으로 펼쳐졌고, 모두 idle이 되면 `독립검증 ×3 · 끝남 3`으로 기본 접혔다. 직접 펼치자 `r3-manifest`, `r3-readme`, `r3-package`와 각 과제 첫 줄이 보였다. 다시 눌러 접힘도 확인했다. PNG는 같은 팀을 같은 폭으로 촬영했다. `/tmp/atrium-pr105-r3.wTFYDG/r3-collapsed.png`, `/tmp/atrium-pr105-r3.wTFYDG/r3-expanded.png`.
- **single 거절.** `r3-owner` 생성은 saved/running. 새 요청 `r3-owner-dup`은 `role-has-member`, `sessionId: r3-owner`와 team_message 안내를 받았다. 종료 전 실제 멤버는 pool 3명, single 1명이었다.
- **UUID 메시지.** 리드가 `r3-readme`의 실제 agentId `576dd475-80b0-4af1-980d-be76e9c41ed3`를 team_message.sessionId에 넣어 saved를 받았다. 같은 agentId에서 README 73행의 `npm run typecheck`라는 회신이 도착했다. 원본은 `/tmp/atrium-pr105-r3.wTFYDG/live-leader.json`이다.

**낮음 · 재현 문서의 설정 차이 — 재현함.** `RELEASING.md` 격리 예시의 `daemon.mcp.injectIntoAgents: false`로 시작하면 계획자에게 team_roster·team_propose가 없어 제안이 저장되지 않았다. `docs/qa/team-role-structure/02-experiments.md:35,129`대로 임시 홈에서만 true로 바꾸고 같은 데몬·계획자를 재시도하자 정상 진행됐다. PR 본문의 팀 시험 절차에 이 설정값을 직접 적으면 첫 실패를 줄일 수 있다. 코드 판정에는 영향이 없다.

### 2fec029 재실험의 독립 대조 — 확인함

`evidence-reexp/`의 planner·리드 원본, 최종 에이전트 목록, 접힘·펼침 snapshot과 PNG를 대조했다. 본 실행은 리드 1명과 같은 부모의 pool 3명 전원 idle, 리드 생성부터 마지막 갱신까지 72.492초, 수신 보고 4건·672자였다. UUID 전송 saved와 같은 세션의 후속 회신이 있고, 별도 single 시험의 refused sessionId는 첫 요청 ID `check-readme`와 일치했다. 접힘·펼침 PNG는 별도 화면용 팀에서 찍어 측정 팀과 요청 ID가 다르다는 문서 설명과 맞는다. 2fec029 자료는 당시 동작의 근거이며 b78f493 실패 복구 판정은 위의 새 실행에 근거한다.

**정리 — 확인함.** 시험 팀 closed, 리드 및 팀원 4명 archived. 전용 workspace 보관 응답은 removedDirectory=true였다. 임시 Chrome 프로필을 삭제하고 격리 데몬과 정적 서버를 중지했다. 6791·6792에 남은 리스너가 없었다. 유지한 서비스는 없다.
