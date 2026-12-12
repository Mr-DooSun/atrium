# 팀 역할 운영 구조 개선 — 최종 보고 (2026-12-11 ~ 12)

팀: `gmxj45tw85ked`(리드 + analyst · experimenter · implementer · verifier). PR: [#105](https://github.com/Mr-DooSun/atrium/pull/105).
표시: **확인함** = 코드·출력·스크린샷을 직접 읽음. **재현함** = 실제로 돌려 봄. **추정** = 근거에서 추론, 돌려 보지 않음.

## 1. 한 줄 결론

**사이드바에서 같은 역할을 `역할명 ×N` 한 줄로 묶고(A 고친 판), 역할마다 인원 칸 `staffing`(`pool` 기본 / `single`)을 둔다. 후속 일은 `team_message`로 보내도록 도구 설명·프롬프트·메시지 ID 처리를 고쳤다.**
이유는 세 가지다. 묶기만으로는 후속 일이 새 에이전트가 되는 원인이 남는다. 모든 역할을 1명으로 묶으면(B) 독립 검증이 막힌다(재현함, B-1에서 리드가 멈춤). 반장형(C)은 이미 `canDelegate`로 되고, 기본으로 강제하면 에이전트·시간·리드 맥락이 모두 늘었다(재현함). 자세한 비교와 버린 안은 `docs/agent-team-plan.md` 9.2~9.4에 있다.

## 2. 선택지 비교와 전후 사이드바

과제는 모든 안에서 같았다: "독립 검증 3건(①②③) + ① 담당에게 후속 일 1건(④)". 격리 데몬, 시험 저장소 `atrium-team-smoke-fixture`(`593fa90`), 안마다 1회 실행, 근사값이다(`docs/qa/team-role-structure/02-experiments.md`).

| 항목 | 기준선(main) | A 묶기 | B 역할당 1명 | C 반장형 | D 형태 칸 시제품 | **PR #105 재실험** |
|---|---|---|---|---|---|---|
| 에이전트 수(리드 포함) | 4 | 4 | B-1 2(나머지 거절), B-2 2 | 5 | 5 | **4** — 재현함 `evidence-reexp/pool-final.json` |
| 사이드바 | 리드 밑 같은 제목 3줄 | `×3` 묶음, 펼친 줄에 요청 ID 잘림 | 1줄 | 반장 밑 같은 제목 3줄 | `×2` 묶음, 잘림 | **`저장소 출처 검증 ×3 · 끝남 3` 한 줄, 펼친 줄 제목 = 요청 ID, 메타 = 일 첫 줄** — 재현함 `collapsed.png`, `expanded.png` |
| 리드가 받은 양 | 4건 1,055자 | 4건 951자 | 3건 883자 | 2건 2,468자 | 3건 1,521자 | **4건 672자** — 재현함 `pool-leader.json` |
| 걸린 시간(근사) | 약 98초 | 약 93초 | 비교 불가 | 약 126초 | 약 114초 | **약 72초** — 확인함 `pool-final.json` |
| ④ 후속 일 | UUID로 보냈다가 `session-unavailable` → 세션 ID로 재시도 | 같은 실패 | 거절 뒤 리드 멈춤(B-1) | 반장 경유 | owner에게 메시지 | **① 에이전트 UUID로 첫 시도 `saved`, 새 팀원 없음** — 재현함 |
| `single` 재요청 | — | — | 거절(모든 역할) | — | owner만 거절 | **`role-has-member` + `sessionId` + 안내** — 재현함(별도 소검사, `single-leader.json`) |
| 끝난 뒤 | 전원 idle | 같음 | 같음 | 같음 | 같음 | 전원 idle(자동 보관 안 함, 설계대로). 실행 중이 없으면 묶음이 접힌 채 보임 |

재실험 시간·글자 수가 줄어든 것은 1회 실행이라 구조의 효과로 단정할 수 없다(추정). 확실한 차이는 두 가지다. 후속 일 전송이 첫 시도에 성공했고, 사이드바 모양이 바뀌었다.

| 기준선(main) | PR #105 펼침 | PR #105 접힘 |
|---|---|---|
| ![기준선](team-role-structure/evidence-baseline/baseline.png) | ![펼침](team-role-structure/evidence-reexp/expanded.png) | ![접힘](team-role-structure/evidence-reexp/collapsed.png) |

PNG의 출처는 본 측정 팀이 아니다. 본 측정 팀에서는 Paseo `browser_screenshot`이 `screenshot_no_frame`으로 실패해 UI 스냅샷(`collapsed.txt`, `expanded.txt`)만 남겼다. PNG는 같은 구성으로 다시 띄운 화면 전용 시험 팀을 임시 Chrome 프로필로 찍은 것이다(`screenshot-team.json`). 그래서 PNG에 보이는 요청 ID는 측정 팀과 다르다. 재실험 플러그인은 `2fec029`였다. 그 뒤 커밋(`0e02f32`, `b78f493`)은 서버의 `single` 점유 규칙과 안내만 바꿨고 화면 코드는 바꾸지 않았다(확인함 `git diff 2fec029..b78f493 --stat`). 최종 커밋 `b78f493`의 사이드바는 검증관이 격리 데몬에서 따로 찍었다(4절).

## 3. 바뀐 동작 (`b78f493` 기준)

**스키마·저장**
- `shared/team/model.ts:29,40` `staffing: "pool" | "single"`(optional). `:44` `roleStaffing()` — 칸이 없으면 `pool`. `:49` `withoutDefaultStaffing()` — `pool`은 파일에 쓰지 않아 옛 판도 기존 팀 파일을 읽는다.
- `shared/team/model.ts:446` `reservationParentReplaced`, `:455` `orphanedReservation`, `:460` `roleHolders`, `:466` `liveSingleRoleMember` — 역할을 잡은 팀원 판정. 점유자는 가장 최근 팀원이다. 부모가 바뀐 queued 예약은 점유와 누적 한도에서 빠진다.

**도구·서버**
- `server/team/operations.ts:605` 새 요청이 살아 있는 `single` 역할이면 `role-has-member`. 같은 요청 ID 재시도는 그대로 둔다.
- `server/team/operations.ts:656` 점유자가 아닌 `single` 팀원(failed로 교체된 팀원 등)에게 보내는 메시지는 거절한다. 되살아나 2명이 되는 일을 막는다.
- `server/team/operations.ts:382` 살아 있는 팀원이 2명 이상인 역할은 `single`로 바꿀 수 없다.
- `server/team/tools.ts:51` `memberGuidance` — 점유자 상태별 안내: `sessionId`, 또는 `pendingRequestId`와 대기·재시도·"사용자에게 보관 요청 후 새 ID" 중 하나.
- `server/team/tools.ts:133` `team_request_member` 설명에서 "맡기는 일마다 새 요청 ID"를 빼고 후속 일은 `team_message`로 안내. `:152` `team_message`는 같은 팀 에이전트 UUID도 받는다. `:72` roster에 `staffing`. `shared/team/operations-rpc.ts:17` 오류 코드 `role-has-member`.

**프롬프트**
- `server/team/operations.ts:135` 계획 에이전트: 역할마다 `staffing` 고르는 기준, `canDelegate`를 주면 하위 역할도 함께 넣기.
- `server/team/operations.ts:145` 리드: 후속 일은 같은 팀원에게 `team_message`, 새 팀원은 독립 판정·병렬일 때만.
- `server/team/operations.ts:151-154` 팀원: `Report to:` 줄(리드면 "현재 리드", 하위면 부모 세션과 역할명).

**화면**
- `client/team/sidebar-logic.ts:117` `groupTeamRoleRows` — 같은 부모 밑 같은 역할을 표시 전용 묶음으로 만든다(트리는 그대로). `client/team/sidebar.tsx:162` 머리 `역할명 ×N`. `client/nested-sidebar.tsx:1853,1876` 묶음 렌더링.
- `client/team/proposal-overview.tsx` 승인 카드에 "한 명만 (후속 일은 메시지로)" 스위치, `client/team/management-panel.tsx` 인원 표시, `client/team/strings.ts` 9개 언어.

테스트: `tests/team-role-structure.test.ts`(새), `tests/client-team-role-group.test.ts`(새), `tests/team-management-ui.test.ts`. 실패하는 테스트를 먼저 썼다. `b78f493`에서 `npm test` atrium 1086/1086, toolbox 307/307, 타입 검사 2종 exit 0이다(구현 담당 보고, 검증관이 직접 다시 실행 — 4절).

## 4. 검증 결과

- PR: https://github.com/Mr-DooSun/atrium/pull/105 (커밋 `2fec029` → `0e02f32` → `b78f493`, 머지 안 함)
- 독립 검증관은 Codex `gpt-6.2-astra`로, 구현자(Claude)와 다른 모델 계열이다. diff, 설계 9절, 재현 절차만 받았다. GitHub 네트워크가 막혀 있어 댓글 본문을 파일로 쓰고 리드가 게시했다.

| 차수 | 커밋 | 판정 | 내용 | 댓글 |
|---|---|---|---|---|
| 1차 | `2fec029` | **불통과** | 높음 2: failed `single` 재가동으로 2명 실행, 리드 교체 뒤 queued `single` 막다른 길. 중간 2: pool→single 전환 시 여러 명 유지, 세션 없는 점유자에게 메시지 안내. `/tmp` 독립 테스트 10건으로 재현함 | [#issuecomment-7629081350](https://github.com/Mr-DooSun/atrium/pull/105#issuecomment-7629081350) |
| 2차 | `0e02f32` | **조건부** | 1차 4건 해소 확인. 옛 요청 ID `request-conflict` 유지 정책은 타당. 남은 중간 2: 고아 queued가 누적 한도를 차지함, 고아 creation-failed에 실행 불가능한 재시도 안내 | [#issuecomment-7629264501](https://github.com/Mr-DooSun/atrium/pull/105#issuecomment-7629264501) |
| 3차 | `b78f493` | **통과** | 2차 조건 2건 충족. `npm test` 1,086+307, 타입 검사 2종 exit 0, 독립 회귀·경계 검사 17/17. 고아 queued는 누적 슬롯을 놓고, 리드를 두 번 교체하고 자동·수동 retry를 해도 SDK 생성 0건. 잠시 missing인 부모의 예약은 유지되고 복귀하면 실행됨. **같은 커밋을 격리 데몬에 올려 실제로 확인함**: `독립검증 ×3` 자동 접힘·펼침·재접기, `r3-owner-dup` → `role-has-member`(`sessionId: r3-owner`), 에이전트 UUID로 보낸 `team_message` saved와 같은 UUID의 회신. 낮음 1건: 재현 절차에 `injectIntoAgents: true`를 적을 것(PR 본문에 반영함) | [#issuecomment-7629651269](https://github.com/Mr-DooSun/atrium/pull/105#issuecomment-7629651269) |

검증관 댓글 원문과 3차 실제 실행 증거는 `docs/qa/team-role-structure/evidence-verify-r3/`에 있다(`verify-r1~r3-*.md`, `live-leader.json`, PNG).

| 3차 실제 데몬(`b78f493`) 접힘 | 펼침 |
|---|---|
| ![r3 접힘](team-role-structure/evidence-verify-r3/r3-collapsed.png) | ![r3 펼침](team-role-structure/evidence-verify-r3/r3-expanded.png) |

## 5. 남은 위험과 다음에 할 일

- **`single`을 쓴 팀 파일은 옛 판 플러그인이 읽지 못한다.** strict 스키마라서 그 팀만이 아니라 같은 호스트의 팀 파일 전체가 `storage-corrupt`가 된다(재현함, 검증관 1차). 릴리스 노트에 꼭 적어야 한다. `pool`만 쓰면 영향이 없다.
- **고아 creation-failed 예약은 사용자 보관이 필요하다.** 중복 생성 위험 때문에 일부러 자동으로 풀지 않았다. 리드는 안내를 받지만 직접 풀 수 없다.
- **계획 에이전트의 `staffing` 선택은 검증하지 못했다.** 재실험에서는 목표에 `pool`을 명시했으므로 자발적 선택의 증거가 아니다. 독립 검증 역할을 `single`로 고르면 B-1처럼 리드가 멈출 수 있다.
- **끝난 팀원은 여전히 idle로 남는다.** 묶음이 접혀 보일 뿐이다. 자동 보관은 안전 규칙상 범위 밖이다(설계 9.4).
- **누적 한도 도달 알림**(`agent-team-requirements.md:41`)은 아직 구현되지 않았다.
- **계정(provider) 전환이 팀 도구를 막는다(이번 작업 중 실제로 겪음).** 리드 세션이 claude-pb11에서 claude-pb10으로 옮겨지자 팀 도구가 모두 `ownership-mismatch`로 거절했다. `server/team/sessions.ts:252`가 세션의 provider를 처음 기록과 비교하기 때문이다. 리드를 다시 pb11로 돌려 풀었다. 한도 때문에 계정을 바꾸는 것은 흔한 일이다. **후속 수정:** 브랜치 `fix/team-provider-switch-ownership`에서 소유 확인을 세션 ID, 팀 메타데이터, 실제 부모 기준으로 바꿨다. 지금 돌고 있는 provider와 model은 더 이상 비교하지 않는다.
- **표본:** 안마다 1회, 작은 과제다. 수치는 방향만 보여 준다.

### 이 팀 자체를 새 규칙의 사례로 운영한 기록

- 역할마다 에이전트를 1명만 띄웠다(analyst 1, experimenter 1, implementer 1, verifier 1). 새로 띄우는 대신 `team_message`로 보낸 후속 일은 다음과 같다.
  - experimenter: 재실험, 구성 정정, 스크린샷 우회
  - implementer: 1차·2차 수정
  - verifier: 2차·3차 재검증과 실제 데몬 검증
  - analyst: 설계 절 작성
- **새로 띄워야만 했던 경우는 없었다.** implementer 요청은 계정 전환으로 한 번 거절됐다(`ownership-mismatch`). 같은 요청 ID로 다시 시도했고, 중복은 생기지 않았다.
- **PR 이전 판에서 UUID 문제를 그대로 겪었다.** 이 팀은 PR 이전 판 Atrium으로 돌았다. 리드가 팀원에게 에이전트 UUID로 `team_message`를 보냈다가 `session-unavailable`로 두 번 실패했고, 팀원 ID로 바꿔 보냈다. 9.1에서 3회 재현한 문제와 같고, PR #105가 고친다.
