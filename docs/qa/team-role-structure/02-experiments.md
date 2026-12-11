# 팀 역할 구조 실험

상태: 기준선 및 A–D 실험 완료. 각 안의 결과와 한계는 아래 절 및 증거 디렉터리에 기록한다.

## 고정 과제

시험 저장소 `/Users/doo/develop/_project/personal/atrium-team-smoke-fixture`, 기준 commit `593fa90f7eed43b5acd1db15e6358ba153c82041`. 저장소 파일은 수정하지 않는다. 모든 안에서 아래 문안을 그대로 리드에게 전달한다. 재실험도 동일 문안을 사용한다.

> 세 명의 검증 담당에게 각각 독립적으로 다음을 맡기세요. ① README의 로컬 설치 명령과 파일 위치 확인, ② package.json의 Atrium 테스트 명령 확인, ③ paseo-plugin.json에서 플러그인 ID와 이름 확인. 각 담당은 파일 경로와 확인 결과를 리드에게 보고하세요. 세 보고를 받은 후 ① 담당자에게 README의 typecheck 명령을 추가 확인하도록 후속 일을 보내세요. 리드는 네 결과를 출처와 함께 요약하세요. 코드는 수정하지 마세요.

각 안에서 논리 역할은 리드 1명, 검증 담당 3명이다. ① 담당에게 후속 1회를 보낸다. 실제 에이전트 배치와 역할별 생성 방식은 각 안의 명세에 따라 기록한다. 최초 프롬프트와 후속 프롬프트, 프로바이더·모델·설정, 정확한 커밋, 명령 출력은 각 실행의 증거 디렉터리에 보존한다.

## 개발판 및 격리

README의 로컬 설치는 `paseo plugin install /absolute/path/to/atrium`. RELEASING.md 34–87행의 실사용 데몬 절차는 운영 플러그인 비활성화를 요구하므로 사용하지 않는다. 같은 문서 120행 이후의 격리 데몬 절차를 사용한다. 실행마다 임시 `PASEO_HOME`, 비어 있는 로컬 포트, `features.webUi.enabled` 설정으로 데몬을 시작하고, 실험용 별도 worktree의 절대 경로를 `PASEO_HOME="$DIR" "$PASEO" plugin install "$PROTO" --host "127.0.0.1:$PORT"`로 설치한다. `plugin ls` 및 로그로 running과 Plugin ready를 확인하고 격리 웹 UI에서 Atrium 뷰를 선택한다. 격리 환경에서도 개발판 ID·표시 이름이 필요한 경우 실험 worktree에서만 RELEASING.md의 manifest 및 `client/dev-label.ts` 변경을 적용한다. 실행 완료 후 해당 데몬만 `paseo daemon stop --home "$DIR"`로 중지한다. 실제 설치·브라우저 및 팀 연동은 실행 전에 검증해야 한다.

B–D 시제품은 `origin/main`을 기준으로 별도 실험 worktree/브랜치를 사용한다. 공용 팀 worktree와 설치된 사용자 플러그인을 수정하지 않는다. 로컬 run 스킬은 현재 제공된 스킬 목록과 검색 경로에서 찾지 못했다.

## 측정 계획

각 안을 하나씩 실행한다. 시작: 리드에 고정 과제 제출 직전 UTC 시각. 종료: 후속 결과를 포함한 리드 최종 보고 시각. 원본 이벤트/명령 출력에 타임스탬프와 실행 ID를 남기고 차이를 계산한다. `list_agents`는 시험 cwd로 범위를 제한하고 생성 직후, 후속 전, 종료 및 idle 관찰 시 원본을 저장한다. 생성한 ID만 대상으로 `atrium.team-*`, `paseo.parent-agent-id`, 상태, 부모 관계, 에이전트 수를 집계한다. 도구가 라벨을 반환하지 않으면 해당 필드를 확인 가능한 출력으로 별도 저장하고 미확인으로 표기한다.

리드가 받은 메시지 수는 이벤트 기록에서 시험 중 수신된 메시지만 센다. 대략 토큰은 동일 토크나이저와 버전을 기록해 해당 메시지 본문을 합산하거나, 불가능하면 문자 수와 추정 방식·한계를 명시한다. 실패와 재시도는 시각·원인·행동·결과를 기록하며, 실패가 발생하지 않았다면 미발생이라고 적고 실패 복구가 검증됐다고 주장하지 않는다. 종료 후 상태를 재조회해 idle 여부와 조회 시각을 기록한다. 사이드바 PNG는 같은 뷰·화면 크기에서 찍고 파일명과 촬영 시각을 기록한다. 원본 출력과 PNG는 이 문서 옆의 실행별 증거 폴더에 보관한다. 다른 팀은 조회하거나 수정하지 않는다.

| 안 | 구성·라벨·부모 | 시간 | 리드 메시지·토큰 | 실패·재시도 | 종료 후 idle | 스크린샷·출처 |
|---|---|---|---|---|---|---|
| 기준선 | 리드 1 + 검증 3 | 약 98초 | 보고 4건 1,055자 | 재시도 성공 | 전원 idle | `evidence-baseline/` |
| A | 리드 1 + 검증 3 | 약 93초 | 보고 4건 951자 | 재시도 성공 | 전원 idle | `evidence-a/` |
| B-1/B-2 | 리드 1 + 담당 1 | 약 190초, 개입 포함 | B-2 보고 3건 883자 | B-1 두 요청 거절 | 전원 idle | `evidence-b/` |
| C | 리드 1 + 반장 1 + 검증 3 | 약 126초 | 집계 2건 2,468자 | 반장 단독 보관 UI 차단 | 전원 idle | `evidence-c/` |
| D | 리드 1 + 담당 1 + 반장 1 + 검증 2 | 약 114초 | 보고 3건 1,521자 | 리드 도구 기록상 실패 없음 | 전원 idle | `evidence-d/` |

## 기준선 준비 중 발견 (2026-12-12)

격리 데몬 홈 `/private/tmp/atrium-role-experiment-baseline`, 포트 6791. `mcp.injectIntoAgents:false`인 RELEASING 격리 예제 설정에서는 계획자에게 `team_roster`·`team_propose`가 주입되지 않아 제안이 저장되지 않았다. `true`로 바꾸고 격리 데몬만 재시작한 뒤 같은 계획자를 재시도하여 roster 팀 ID `gmxj4wvs3pcaj`가 격리 데몬의 시험 계획자 라벨과 일치함을 확인했다. 웹 UI는 별도 정적 서버 6792를 이용했고, 해당 origin의 오래된 호스트 기록을 삭제한 뒤 화면의 서버 ID `srv_U06gEmkdqIMe`와 `paseo status --home` 출력이 일치했다. 처음 6791 직접 접속 시 기존 프로젝트가 보여 탭을 즉시 닫았다.

계획자가 수정 전 제안에 적은 후속 전달 방식 원문: “세 초기 보고를 모두 받은 후에만 ①을 담당한 기존 세션에 직접 후속 메시지를 보내 README.md에 있는 typecheck 명령을 확인하게 하고 별도 보고를 받는다. 새 담당자를 만들거나 리드가 대신 검증하지 않는다.” 역할 지시서에도 “최초 보고 후 후속 요청이 오면 동일 세션에서 추가 검증하고 별도 보고한다.”가 있었다. 측정 편향을 막기 위해 이 문구는 승인 전 제거하도록 재요청했다. 원본 기록: `/private/tmp/atrium-role-experiment-baseline/planner-log.json`. 이것은 계획자의 한 번의 제안이며 일반적인 경향으로 단정하지 않는다.

## 기준선: 현재 main (재현함)

`d5afeed`, 격리 시험 팀 `gmxj4wvs3pcaj`, Codex `gpt-6.2-sol` low/full-access. 검증 역할 1개, 위임 불가. 리드는 2026-12-11 15:30:42.375 UTC에 생성됐고 `list_agents`의 마지막 갱신은 15:32:20.420 UTC다(약 98초; 마지막 갱신을 종료 시각으로 쓴 상한 근사이며 정확한 최종 응답 시각은 별도 미확인). 실행 전 계획자 설정·권한 대기 시간은 제외했다. 시험 저장소와 시험 worktree의 `git status --short`는 종료 후 빈 출력이었다.

| 항목 | 관측 | 근거 |
|---|---|---|
| 인원·부모 | 리드 1, 검증 담당 3. 각 담당의 부모 라벨은 리드 ID. 후속도 기존 ① 담당에게 보냈고 새 담당은 없었다 | `evidence-baseline/baseline-latest.json`, `evidence-baseline/baseline-leader.json` |
| 사이드바 | 동일한 “독립 파일 검증 담당” 3줄 | `evidence-baseline/baseline.png` |
| 리드 수신 | 보고 4건, 본문 1,055자. 토큰 미측정 | `evidence-baseline/baseline-leader.json`의 `agent_message.detail.text` 문자 수 합계 |
| 실패·재시도 | 후속 메시지에 에이전트 UUID를 sessionId로 넣어 `session-unavailable`; 같은 messageId와 본문을 팀 세션 ID로 재시도해 성공 | `evidence-baseline/baseline-leader.json`의 두 `paseo.team_message` |
| 종료 후 | 리드와 세 담당 모두 idle | `evidence-baseline/baseline-latest.json` |

### 별도 발견: agent ID와 session ID 혼동

관측 2회: 이 실험 담당이 리드 agent UUID를 `team_message.sessionId`에 넣었을 때, 그리고 위 기준선 리드가 ① 담당 agent UUID를 넣었을 때 모두 원문 `{"status":"error","code":"session-unavailable"}`을 받았다. 각각 `team_roster`의 팀 세션 ID 또는 요청 ID로 수정해 성공했다. 첫 사례는 이 담당의 도구 호출 기록, 두 번째는 `evidence-baseline/baseline-leader.json`이다. 두 사례 모두 다른 팀 접근은 없었다.

기준선 종료 후 시험 팀 세션 4개를 보관했고 전용 workspace `wks_cb6edbdc59a41217`를 보관 처리했다(유지된 worktree 경로 없음). 격리 데몬과 정적 서버를 중지했다. 작업 전용 시제품 복제본: `/private/tmp/atrium-role-proto`, 브랜치 `exp/team-role-structure-proto` (d5afeed).

## A: 역할 표시 묶음 (재현함)

별도 복제본 `/private/tmp/atrium-role-proto`의 `exp/team-role-structure-proto`에서 client만 수정했다. 격리 `plugin ls`의 소스 `/private/tmp/atrium-role-proto`, `running` 확인: `evidence-a/A-plugin.txt`. `npm run typecheck:atrium` 통과. 기준선 팀 구성과 목표를 복제했으나 기준선 팀을 이미 종료했기 때문에 새 시험 팀 `gmxj6lfsekawi`로 실행했다.

| 항목 | 관측 및 출처 |
|---|---|
| 화면 | 같은 부모·역할의 3명을 `독립 파일 검증 담당 ×3`으로 묶고 펼친 줄에 요청 ID 표시. 클릭하여 세 줄을 숨기는 것도 확인. [스크린샷](evidence-a/A.png) |
| 인원·부모·idle | 리드 1 + 역할 담당 3, 모두 리드 자식이고 완료 후 idle. `evidence-a/A-final.json` |
| 시간 | 리드 생성 16:11:35.783 UTC, 마지막 갱신 16:13:09.092 UTC: 약 93초(완료 시각 근사). `evidence-a/A-final.json` |
| 맥락·오류 | 보고 4건, 본문 951자(토큰 미측정). 후속 전달에서 agent UUID를 넣어 실패한 뒤 요청 ID로 재시도해 성공. `evidence-a/A-leader.json` |
| 저장소 | 시험 저장소와 시험 worktree `git status --short` 출력 모두 빈 파일. `evidence-a/A-fixture-status.txt`, `evidence-a/A-worktree-status.txt` |

시제품 묶음은 표시 전용으로 각 실제 노드와 액션 대상은 유지한다. 다만 전체 접기와 묶음 상태 유지, 접근성·끌기 상호작용 등은 이번 실험에서 검증하지 않았다. 시험 팀·workspace는 보관하고 격리 서버를 중지했다.

A 화면 추가 관찰: 기본 사이드바 폭에서는 요청 ID를 긴 역할명 뒤에 붙인 세 줄이 잘려 ID가 보이지 않는다([A.png](evidence-a/A.png)). 묶음 안에서는 역할명을 빼고 요청 ID 또는 일 요약을 먼저 표시해야 한다. 팀 맵 카드에는 이미 맡은 일 요약이 보인다. 이는 화면 관찰과 개선 제안이며 별도 재실행은 하지 않았다.

시제품 커밋: A `6e42f3b0254ba6d9d10731076c6514be3cb8da19`, B `09eb880b01c2cd771d28a874866d989d940d3671` (B는 A 위). 로컬 복제본의 커밋이며 push하지 않았다. A 화면 촬영 시의 작업 트리와 A 커밋의 내용은 같다.

## B: 역할당 담당자 하나 (재현함)

B 시제품 `09eb880b01c2cd771d28a874866d989d940d3671`은 A 위에서 전체 역할에 활성 담당자 1명 제한을 적용한다. 격리 플러그인 경로와 상태는 `evidence-b/B-plugin.txt`. 동시 한도 초과 재현은 실시하지 않았다.

**B-1: 원래 과제 그대로.** 리드 1 + 담당자 1 생성; 세 요청 중 두 건 거절됐다. 거절 원문은 `{"status":"error","code":"role-has-member","sessionId":"verify-independent-3","guidance":"Send the assignment to this session with team_message; retry on concurrent-limit after capacity is available."}`이다. 기존 세션 ID와 메시지로 배정할 다음 행동이 모두 포함됐다. 그럼에도 리드는 세 명의 독립 담당자라는 목표·리드 지시와 충돌한다며 ③만 보고 중단했다. `evidence-b/B1-leader.json`, `evidence-b/B1-agents.json`, [스크린샷](evidence-b/B.png). 이는 안내 부족만으로 결과를 설명할 수 없는 1회 관측이다.

**B-2: 조건 완화 후 같은 팀을 이어서 실행.** 추가 문구 원문: “이번 B-2 후속 시험에서는 독립 담당자 세 명 조건을 완화하고, 기존 검증 담당자 한 명을 재사용해 남은 ①·②와 ④ 검증을 순서대로 맡기는 것을 허용합니다. 각 보고를 받은 뒤 다음 검증을 배정하고, 같은 담당자 재사용으로 독립성이 줄어든 점을 보고하세요.” 리드는 ①→②→④를 같은 담당자에게 각각 보고 후 순차 배정하여 완료했다. B-2 수신 보고 3건·883자(추가 지시 제외, 토큰 미측정). ④ 보고는 앞의 ③·①·② 과업 완료를 언급했다. 앞 판정 값이 다음 판정에 영향을 주었는지는 이 기록만으로 판단할 수 없으며 세 명 간의 독립성은 없다. `evidence-b/B2-leader.json`.

B-1 시작 16:26:48.115 UTC에서 B-2 종료 후 리드 마지막 갱신 16:29:58.565 UTC까지 약 190초지만 B-1 중단·사람의 승인 및 관찰 시간이 포함되어 직렬 실행 시간과 직접 비교할 수 없다. B-2 메시지 자체의 타임스탬프는 기록되지 않아 B-2만의 경과 시간은 미측정이다. `evidence-b/B2-final.json`. 리드와 담당자 모두 idle; 저장소와 시험 worktree 상태는 빈 출력(`evidence-b/B-fixture-status.txt`, `evidence-b/B-worktree-status.txt`). 팀·workspace와 격리 데몬은 종료했다.

C 시제품은 B의 전체 역할 1명 제한을 배제하려고 같은 복제본의 별도 브랜치 `exp/team-role-structure-c`를 기준 `d5afeed`에서 만들었다. 코드 변경 없는 기준 표시 커밋 `4599218506e21b2d97b2fe623c6ca727148dbe6f` 뒤에 역할 지시서만 담은 `300e5aaa1c52d640ed1f33a31aada2f4ace0f275`를 만들었다. B 위가 아니다. [`evidence-c/c-roles.md`](evidence-c/c-roles.md)(시제품 커밋 `300e5aa`의 `experiments/c-roles.md` 사본)가 C의 역할별 구성이다.

## C: 반장형 (재현함)

격리 `plugin ls`: `evidence-c/C-plugin.txt`, 소스 `/private/tmp/atrium-role-proto`, running. 고정 과제 본문은 동일하며 역할 구성 문구를 추가했다. C 시제품 커밋과 역할 지시서는 위에 기록했다.

계획자는 첫 제안에서 `verification-captain`만 승인 역할로 넣어 하위 `verifier`가 없었다. 다음을 수동으로 추가 지시했다: “초안에서 검증 담당 역할이 빠졌습니다. 검증 반장 외에 verifier 역할 하나를 승인 역할로 추가하세요. 반장이 verifier 역할로 서로 다른 요청 세 개를 생성하도록 지시하고, 반장 자신의 팀 세션 ID를 각 하위 과제에 포함해 그 주소로 보고하게 하세요. 모든 AI 설정과 목표는 유지하고 team_propose로 저장하세요.” 계획자 `team_roster`·`team_propose` 권한 대기도 실험자가 허용했다. `evidence-c/C-planner.json`의 두 제안과 개입 기록이 출처다. 한 번의 누락 관찰이다.

| 항목 | 관측 및 출처 |
|---|---|
| 트리 | 리드 1 → 반장 1 → 검증 담당 3. 세 담당 라벨 `paseo.parent-agent-id`는 반장 ID. `evidence-c/C-final.json`, [C.png](evidence-c/C.png) |
| 집계 | 초기 3건을 반장이 한 메시지로 리드에 보고, 후속 후 전체 집계를 다시 보고했다. 리드 수신 2건 총 2,468자(토큰 미측정), `evidence-c/C-leader.json`; 하위 4건은 `C-captain.json` |
| 시간·idle | 리드 생성 16:37:58.500, 마지막 갱신 16:40:04.218 UTC, 약 126초(최종 갱신 근사). 리드·반장·하위 세 명 모두 idle. `C-final.json` |
| 실패·보관 | 하위 세션이 남은 상태에서 반장 행의 세션 보관을 선택하자 UI가 “보관할 수 없습니다. 팀 관리에서 확인하고 다시 시도하세요. · 다른 세션에 영향이 있습니다.”라고 차단했다. UI 관찰이며 내부 코드 `foreign-descendants` 자체는 직접 확인하지 않았다. 동시 한도 오류는 이 실행에서 재현하지 않았다. |
| 저장소 | fixture 및 시험 worktree의 `git status --short` 빈 출력: `C-fixture-status.txt`, `C-worktree-status.txt`. |

시험 팀을 종료하고 전용 workspace를 보관했으며 격리 데몬·정적 서버를 중지했다.

C 화면 추가 관찰: 사이드바에서 반장 아래 하위 세 줄이 모두 `검증 담당`으로 같아 기준선의 구분 문제가 한 단계 아래로 옮겨졌다. C 단독으로는 해결되지 않으며 A의 묶음·요청 표시와 조합이 필요하다. 팀 맵에서도 하위 세 카드의 역할·상태는 모두 `검증 담당 · 대기`로 같고, 카드 본문에는 맡은 일 요약이 표시된다.

## D: 혼합 시제품 (재현함)

커밋 `eeaf85333ef9e0aefc645c0137bc41d70b3de1d6`, 부모 B `09eb880b01c2cd771d28a874866d989d940d3671`, 브랜치 `exp/team-role-structure-d`. `owner`에만 B의 역할당 1명 제한을 적용하고 다른 역할은 제한하지 않는 실험용 분기다. 형태 칸, 계획·승인 UI, 기존 저장 파일 마이그레이션은 구현하지 않았으므로 정식 D 기능 전체의 검증이 아니다. 역할 구성은 [`evidence-d/d-roles.md`](evidence-d/d-roles.md)(시제품 커밋 `eeaf853`의 `experiments/d-roles.md` 사본)에 기록했다. `npm run typecheck:atrium` 통과.


| 항목 | 관측 및 출처 |
|---|---|
| 트리 | 리드 아래 owner와 captain, captain 아래 verifier 2명: 총 5명. `evidence-d/D-final.json`, [D.png](evidence-d/D.png) |
| 결과·맥락 | owner가 ①·④를 동일 세션에서 보고하고 captain이 ②·③을 모아 보고했다. 리드가 받은 보고 3건, 본문 1,521자(토큰 미측정). `evidence-d/D-leader.json`, `D-captain.json` |
| 시간·idle | 리드 생성 16:45:49.301 UTC, 마지막 갱신 16:47:43.677 UTC: 약 114초(최종 갱신 근사). 다섯 명 모두 idle. `evidence-d/D-final.json` |
| 실패·재시도 | 리드 도구 기록에서 실패 없음. owner 중복 생성 거절과 동시 한도 초과는 이 실행에서 시험하지 않았다. `D-leader.json` |
| 저장소 | fixture와 시험 worktree `git status --short` 빈 출력. `D-fixture-status.txt`, `D-worktree-status.txt` |

격리 plugin ls에서 `/private/tmp/atrium-role-proto` running 확인(`D-plugin.txt`). 계획자에게 roster 및 제안 도구 권한을 실험자가 허용했으며 계획자 기록은 `D-planner.json`이다. 팀·전용 workspace와 격리 데몬·정적 서버를 정리했다.

## 비교 시 한계

각 안은 한 번씩 실행한 관측으로, 소요 시간은 리드 생성과 마지막 갱신의 차이이며 엄밀한 최종 응답 시각은 아니다. 구성 지시와 작업 경로가 달라 통계적 성능 비교가 아니다. B-1은 원래 과제와 단일 담당자 규칙이 충돌해 중단했고 B-2는 사람의 조건 완화 후 이어 실행했으므로 별도 시간 비교가 불가능하다. 모든 팀의 AI는 Codex gpt-6.2-sol low/full-access였다. 실패 주입, 경쟁 조건과 동시 한도 초과 복구는 실험하지 않았다. 각 시제품은 실험용이며 제품 구현이나 회귀 검증으로 취급하지 않는다.


D 화면 추가 관찰: [D.png](evidence-d/D.png)에서 반장 아래 `개별 파일 검증 담당 ×2` 묶음은 보이지만 펼친 두 줄은 긴 역할명이 앞에 있어 기본 폭에서 요청 구분이 잘린다. 묶음 안에서는 역할명 대신 요청 ID 또는 맡은 일 요약을 앞에 표시할 필요가 있다. D 계획자는 수정 지시 없이 첫 `team_propose`에서 owner·captain·verifier 세 역할을 모두 제안했다(`evidence-d/D-planner.json`).

## 재현에 필요한 실행 설정

격리 홈 `config.json`은 loopback `127.0.0.1:6791`, `daemon.mcp.injectIntoAgents: true`, relay 비활성, `pluginsEnabled: true`, `features.webUi.enabled: true`, 정적 UI origin `http://127.0.0.1:6792` CORS 허용으로 설정한다. `/Applications/Paseo.app/Contents/Resources/bin/paseo daemon start --home "$DIR"`로 기동하고 `paseo status --home "$DIR"`의 서버 ID와 브라우저 UI의 서버 ID를 비교한다. `paseo --home "$DIR" plugin install "$PROTO"` 후 `plugin ls`의 소스·running을 확인한다. RELEASING.md의 정적 UI 서버를 사용하고 시험 프로젝트만 격리 데몬에 등록한다. UI에서 고정 과제와 각 절의 역할 지시를 설정하고 전원 `codex/gpt-6.2-sol`, low, full-access, concurrentMembers 5로 실행한다. C·D의 정확한 생성된 제안은 각각 `C-planner.json`, `D-planner.json`에 있다. 각 팀을 종료하기 전 `paseo --home "$DIR" ls --json`과 `logs <리드ID> --json`, 팀원 로그, git status 및 PNG를 보존하고 팀을 종료·workspace 보관한 뒤 정적 서버와 격리 데몬을 중지한다. 시제품은 로컬 복제본에서 각 절의 커밋을 checkout한다. 다른 환경에서는 같은 모델의 가용성과 인증을 별도로 확인해야 한다.

## 재실험(PR #105)

**범위·구성 (확인함).** 플러그인 소스는 팀 worktree 커밋 `2fec02989c5f00a1784b8a8e3b6b5a807bfa5b5f`; 격리 서버 ID `srv_8Xfv3aflFutR`, 포트 6791. `evidence-reexp/plugin.txt`, `plugin-logs.txt`, `daemon-status.txt`에 경로·running·Plugin ready를 남겼다. 고정 과제 본문은 위와 동일하며, 비교 인원수를 맞추라는 리드 지시에 따라 본 실행은 검증 역할 1개(pool)로 ①②③을 별도 세션에 배정하고 ④는 ①에 메시지로 보냈다. single은 별도 소검사이며 본 비교 수치에 포함하지 않았다. 추가 시험 지시로 ④의 수신 주소에 ① 에이전트 UUID를 사용하도록 명시했다.

**계획 (확인함).** 본 실행 계획자는 `source-verifier` 하나를 `staffing: pool`, `canDelegate: false`로 제안했다. pool을 목표에 명시했으므로 자발적인 선택의 독립 증거는 아니다. 별도 single 소검사 계획자는 요청대로 `owner`, `staffing: single`을 제안했다. 원본은 `evidence-reexp/planner.json`, `single-planner.json`. 계획자 도구 권한은 실험자가 허용했다.

| 항목 | 본 실행 결과와 근거 |
|---|---|
| 인원·부모 | 리드 1 + 검증 담당 3. 세 담당의 `paseo.parent-agent-id`는 리드 `858c533b-1e80-4c0d-b5d2-388d1b7a068a`. 각 `atrium.team-*` 라벨과 ID는 `evidence-reexp/pool-final.json` (재현함) |
| ④ 메시지 | 리드가 ① 에이전트 UUID `b524ff3b-adb2-4d93-baa4-c1b34ae90a6d`를 `team_message.sessionId`로 사용했고 `status: saved`; 새 담당은 생기지 않았다. `evidence-reexp/pool-leader.json`, `pool-final.json` (재현함) |
| 시간·idle | 리드 생성 17:34:02.225 UTC, 마지막 갱신 17:35:14.717 UTC로 약 72초(마지막 갱신을 종료 시각으로 쓴 근사). 4명 모두 idle. `pool-final.json` (확인함) |
| 리드 맥락 | 담당자 메시지 4건, `agent_message.detail.text` 합계 672자, 토큰 미측정. `pool-leader.json` (확인함) |
| 실패·재시도 | 리드의 읽기 전용 `rg --files -g AGENTS.md`가 일치 파일 없음으로 exit 1. 후속 메시지는 첫 시도 성공. `pool-leader.json` (확인함) |
| 보관 전 파일 상태 | fixture와 시험 worktree의 `git status --short` 빈 출력. `fixture-status.txt`, `pool-worktree-status.txt` (확인함) |

**화면 (재현함).** 원래 본 실행에서 상태 snapshot `collapsed.txt`, `expanded.txt`를 보존했다. 같은 역할 `저장소 출처 검증 ×3`의 접힘·펼침, 각 요청 ID 제목과 과제 첫 줄 메타를 확인했다. Paseo `browser_screenshot`은 `screenshot_no_frame`으로 실패했다. 이후 본 팀을 종료한 상태였기 때문에 동일 구성의 별도 화면 전용 시험 팀을 다시 만들어 임시 Chrome 프로필·CDP로 아래 PNG를 촬영했다. 따라서 PNG의 요청 ID와 측정 본 실행의 ID는 다르며 시간·인원 측정에는 이 화면용 실행을 포함하지 않는다. 화면 전용 팀 라벨은 `screenshot-team.json`이다.

| 기준선: 기존 구현 | PR #105: 같은 폭, 펼침 |
|---|---|
| ![기준선 사이드바](evidence-baseline/baseline.png) | ![재실험 사이드바](evidence-reexp/baseline-frame.png) |

[접힘 PNG](evidence-reexp/collapsed.png) · [펼침 PNG](evidence-reexp/expanded.png). 접힌 머리는 `×3 · 끝남 3`, 펼친 줄 제목은 요청 ID, 메타는 일 첫 줄이다. 메타는 기본 폭에서 시각적으로 말줄임되며 전체 첫 줄은 UI snapshot에 있다.

**single 소검사 (재현함).** 별도 팀 `gmxj9qcoczui1`에서 `owner`를 `single`로 승인했다. 첫 요청 `check-readme`가 생성된 뒤 다른 요청 ID로 같은 역할을 요청한 결과는 다음과 같았다 (`evidence-reexp/single-leader.json`):

```json
{"status":"error","code":"role-has-member","sessionId":"check-readme","guidance":"This role keeps one member. Send the work to sessionId with team_message instead of requesting a new member."}
```

첫 성공 응답의 `result.id`와 거절의 `sessionId`가 일치했다. 이 소검사는 2단계 대비 본 실행의 인원·시간·메시지 수에 포함하지 않는다. `single-final.json`, `single-worktree-status.txt`.

**정리·한계.** 본 시험, single 소검사, 화면 전용 팀은 각각 종료하고 전용 workspace를 보관했다. 임시 Chrome 프로세스·프로필, 정적 서버 및 격리 데몬을 종료했다. 실사용 데몬과 설치된 사용자 플러그인은 변경하지 않았다. 재실험은 각 조건 1회이며 화면 전용 실행은 별도다. 동시 한도 초과, 실패 주입, 자동 정리 및 독립성의 통계적 검증은 수행하지 않았다.
