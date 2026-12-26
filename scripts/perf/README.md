# 성능·메모리 측정

제품 코드를 고치지 않고 같은 조건으로 전후를 잰다. 매번 `/private/tmp` 아래 새 홈과 따로 띄운 격리 데몬을 쓰고 끝나면 지운다. 실사용 데몬(`~/.paseo`, 6767)과 실제 AI 계정은 쓰지 않는다. Paseo 앱과 `node_modules`가 필요하다.

```bash
# 서버: 한 커밋의 수치
node scripts/perf/server.mjs --target 22ce38f --scale few
# 전후 비교: --target을 두 번이나 세 번(모두 첫 번째와 비교) (커밋, 브랜치, 또는 커밋하지 않은 변경이 있는 워크트리 폴더)
node scripts/perf/server.mjs --target 22ce38f --target ../내-워크트리 --scale many
# 클라이언트: Paseo 웹 화면을 실제로 띄워 렌더 횟수, 커밋, 스크립트 시간, heap을 잰다
node scripts/perf/client.mjs --target 22ce38f --target ../내-워크트리 --scale few --scenario running,sidebar
# 가려진 화면이 쌓이는지: 화면마다 15번, 50번 오간 뒤 살아 있는 화면, DOM, 리스너, heap, 이벤트당 렌더
node scripts/perf/client.mjs --target 22ce38f --target ../내-워크트리 --scenario hidden --trips 15,50 [--toolbox]
# Toolbox Codex 카탈로그 캐시의 heap과 CLI 실행 횟수
node scripts/perf/toolbox-catalog.mjs --target 22ce38f --target ../내-워크트리
# 시간 비교: 두 버전을 함께 띄워 이벤트마다 번갈아 잰다. 흔들림보다 작은 차이를 가릴 때
node scripts/perf/alternate.mjs --target 22ce38f --target ../내-워크트리 --scale mid --rounds 30
# 모두 한 번에: 차례로 재고 보고서 하나로 모은다
node scripts/perf/all.mjs --before 22ce38f --after ../내-워크트리   # --quick: 가장 작은 규모로 끝까지 도는지만 본다
# Atrium이 없는 다른 호스트의 팀: 격리 데몬 두 대
node scripts/perf/remote-watch.mjs --target 22ce38f --target ../내-워크트리
# 오래 켜 둔 창: 1분마다 GC 뒤 heap. 큰 팀 기록(76개)을 1분에 20번 바꾸고, 15분에 데몬을 다시 시작한다
node scripts/perf/soak.mjs --workers 0 --target 22ce38f --archived 20 --minutes 30 --restart-at 15 --teams-mb 6.2 --team-changes 20 --windows on-idle,on-directory,on-teampanel,off-idle --heap-snapshot
# 그 스냅샷에서: 이전 렌더를 이어서 붙잡는 함수 / "teams"를 가진 객체를 붙잡는 경로
node --max-old-space-size=8000 scripts/perf/lib/heap-holders.mjs <파일.heapsnapshot> [teams]
# 화면을 직접 볼 때: 데이터가 든 격리 데몬을 20분 띄운다
node scripts/perf/hold.mjs --target . --scale few --port 6829
```

| 옵션 | 뜻 |
|---|---|
| `--scale few,many` | few: 프로젝트 2, 세션 10, 팀 1, 서브에이전트 5. mid: 5, 50, 5, 20. many: 20, 200, 20, 100 (`lib/seed.mjs`) |
| `--scenario a,b` | 일부만 돌린다 |
| `--rounds n` | 반복 라운드 수 |
| `--trips 15,50` | `hidden`에서 잴 왕복 횟수 |
| `--exchanges 500` | `stream`, `divider`에서 대화에 넣을 답변 수. 답변 하나가 네 줄이다. 기본 20 |
| `--toolbox` | 대상의 Toolbox도 설치해 `hidden`에 넣는다. PATH를 시스템 폴더로 줄여 실제 AI CLI를 부르지 않는다 |
| `--port n` | 첫 포트. 작업마다 하나씩 더 쓴다(최대 4개) |
| `--heap-snapshot` | 끝에 heap snapshot을 결과 폴더에 남긴다 |
| `--out 폴더` | 결과 JSON. 기본 `/private/tmp/atrium-perf-results` |

## 읽는 법

- 횟수(실행, 읽기, 요청, push, 렌더)가 1차 지표다. 같은 커밋을 두 번 재면 같다. 시간은 2차 지표로, 40% 안의 차이는 같은 것으로 본다.
- 시간은 `alternate.mjs`로 판정한다. 30쌍 가운데 4분의 3 넘게 한쪽이 빠를 때만 차이로 본다.
- `±`는 10~90 백분위 폭의 절반이다.
- heap 뒤의 `flat`, `filled, then flat`(캐시가 찬 것), `grows`(뒤쪽 라운드에서도 계속 늘어남)는 라운드별 값으로 정한다. 라운드별 값도 함께 나온다.

### soak.mjs

- 창 이름은 `on`(플러그인 허용)이나 `off`(허용 안 함) 뒤에 화면을 붙인다. `teampanel`은 팀 패널 탭을 채팅 뒤에 둔 창이다. 화면 종류는 파일 맨 위에 있다. 세션 `--workers`개(기본 8)가 계속 일한다.
- 화면이 든 팀 목록을 `team.list`와 비교한다. 다르면 변경을 멈춘 채 5초마다 다시 본다. 의존성으로만 남은 직전 목록은 세지 않는다.
- heap이 톱니처럼 오르내리면 최저점끼리 비교한다. Paseo는 구독마다 받은 이벤트를 128개까지 들고 있다.

## 재는 방법

- 서버: 실제 데몬이 띄운 플러그인 프로세스를 잰다. 임시 복사본에만 `inject/perf-probe.ts`를 넣어 플러그인 코드가 부른 것만 센다.
- 데이터: `fixture-plugin`의 가짜 provider가 모든 세션을 한 프로세스에서 흉내 낸다. 팀과 세션은 Atrium과 Paseo의 API로 만들어 기록 모양이 실제와 같다.
- 클라이언트: 첫 실행 때 `/private/tmp/atrium-perf-playwright`에 playwright-core를 받고 설치된 Chrome을 쓴다. `inject/page.js`가 React가 커밋할 때마다 실제로 그린 컴포넌트를 센다. "Atrium renders"는 대상 소스에 있는 컴포넌트만 더한 값이다.
- 컴퓨터가 바쁘면(코어 수의 1.5배가 넘는 부하) 대상을 하나씩 차례로 잰다.

클라이언트 시나리오: `quiet`(45초 그대로 두기), `terminal`(폴더의 첫 터미널 열고 닫기), `running`(일하는 세션 0·1·3·10·40개), `team-turn`(팀장 세션의 답변 한 번), `task-update`, `sidebar`, `updated`(활동 시각만 바뀜), `select`(보는 세션 바꾸기), `drag`(줄 끌기), `reorder`(순서를 바꾸고 새로고침 뒤에도 남는지), `stream`, `map`, `divider`, `restart`(데몬이 꺼졌다 켜지는 동안 처음 보는 줄이 나오는지), `hidden`(Atrium 화면과 함께 Paseo의 예약↔새 워크스페이스, 세션↔세션도 대조로 잰다), `reconnect`. 이름을 적을 때만 도는 것: `background`(백그라운드 셸이 도는 세션 20개, Paseo 내장 mock AI), `archived`(보관된 세션 0·1,000·5,000개에서 재연결, 보관, 이름 바꾸기), `open-directory`, `open-team`, `open-panes`, `close-directory`, `close-panes`.

## 재지 않는 것

실제 휴대폰과 데스크톱 앱, Safari와 Firefox, React 커밋 시간(앱이 production 빌드라 나오지 않는다. 대신 스크립트 시간을 잰다), 실제 AI가 갱신을 보내는 빈도.
