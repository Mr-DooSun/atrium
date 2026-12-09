# Team SDK 실현성 확인 (정적 검증)

기준: Atrium의 @getpaseo/plugin 0.16.1 및 원본 체크아웃의 설치된 @getpaseo/client 선언. 실제 데몬 설정과 계정은 조회하거나 변경하지 않았다. 라이브 실행 시험은 아직 하지 않았다.

| 요구 | 확인 결과 | 근거 (node_modules/@getpaseo/ 기준) |
|---|---|---|
| 에이전트 생성 | 공개 API 있음 | client/dist/index.d.ts:192-220,394-408 |
| 부모·라벨·메타데이터 | 생성 시 parent, labels, metadata, 이후 setMetadata 지원 | client/dist/index.d.ts:198,216-218,374-375 |
| 메시지 및 보관 | send, run, archive 지원 | client/dist/index.d.ts:366-392 |
| 상태 구독 | 목록/개별 구독 및 클라이언트 스냅샷 | client/dist/index.d.ts:392-408; plugin/dist/client/client-state.d.ts:43-60; plugin/dist/contracts.d.ts:77-82 |
| AI/모델/추론 설정 | provider/model, thinkingOptionId, provider options, 모델·모드 목록 | client/dist/index.d.ts:176-190,447-472 |
| 프로필·사용량 | config.get은 provider profiles를 포함하는 원시 설정 API이며 listUsage 있음. per-session profile 전환 및 갱신 후 자동 재개는 확인되지 않음 | client/dist/index.d.ts:471-485 |
| 팀 패널 | addAgentPanel, addWorkspacePanel | plugin/dist/client/contracts.d.ts:194-196 |
| Worktree | workspace create와 agent create worktree 옵션 있음. 안전한 정리 및 동시 사용 검증 별도 필요 | client/dist/index.d.ts:165,206-207 |
| 실행 중단 | 고수준 agent handle에 cancel 없음. 저수준 DaemonClient.cancelAgent와 공식 CLI stop 존재 | client/dist/index.d.ts:357-392; client/dist/daemon-client.d.ts:1082 |
| 팀원 도구 및 제한 | agent.open.before에서 도구 추가 가능. agent.create.before 요청은 부모/호출 주체를 직접 제공하지 않음. 외부 CLI/일반 에이전트 생성까지 한도 강제할 근거 없음 | plugin/dist/server/lifecycle.d.ts:74-89,144-154; plugin/dist/server/agent-tools.d.ts:21 |

## 불일치와 승인 필요 사항

- 5a 참고 문서는 workspace당 팀 하나로 추정했으나 기준 문서는 N개를 허용한다. 명시적 team ID가 필요하다.
- shared/tree.ts는 실제 부모를 우선하며 같은 프로젝트의 cross-worktree 자식을 지원한다. 표시용 팀 관계는 실제 보관/삭제 대상과 분리해야 한다.
- 팀 실행 한도는 Atrium이 관리하는 팀원 생성 경로에서 강제할 수 있다. 일반 CLI, provider 내부 하위 에이전트 등 모든 외부 실행을 플러그인만으로 금지하는 보안 경계를 제공한다고 주장할 수 없다.
- 프로필 선택은 Paseo가 공개하는 provider/profile 표현을 확인한 뒤 구현한다. 계정 전환 및 소진 이후 재개는 현재 계약만으로 보장할 수 없다. 사용자 설정을 바꾸거나 인증정보를 취급하는 우회는 하지 않는다.

추천: Atrium 팀 생성 경로의 한도로 범위를 명확히 하고, 계정 선택은 확인된 Paseo 프로필 기능까지만 지원한다. 자동 전환·자동 재개는 제공자 및 SDK가 지원하는 경우에만 포함하고, 미지원 시 작업을 보존한 상태로 사용자 재개 선택지를 제공한다. 승인 전 구현하지 않는다.

## 범위 조정

사용량 소진 감지, 계정 자동 전환 및 자동 재개는 후속 개발에서 추가 검증한다. 초기 Provider 및 프로필 선택은 1판에서 유지한다.

## 초기 프로필 선택 근거

Paseo 공식 `public-docs/custom-providers.md:11-21`은 계정별 프로필을 같은 기반 provider의 서로 다른 provider ID로 등록하는 방식을 설명한다. 따라서 등록되어 사용 가능한 provider ID를 `providers.listAvailable` / `snapshot`에서 선택하고 해당 ID로 모델을 조회·생성하는 방식을 1판 기준으로 삼는다. 원시 config.get은 인증정보를 포함할 수 있으므로 사용하지 않고, 프로필 추가나 수정은 Paseo에 맡긴다. 설치된 버전의 격리 검증에서 프로필 ID가 실제 세션 생성에 전달되는지 확인한다. 공개 문서: https://github.com/getpaseo/paseo/blob/main/public-docs/custom-providers.md
