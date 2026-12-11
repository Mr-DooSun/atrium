# D 혼합 시험 설정
리드는 담당자형 owner 1명에게 README 설치 확인과 그 담당자의 후속 typecheck를 맡긴다. 검증 반장 captain은 package.json과 paseo-plugin.json 검증을 서로 다른 verifier 하위 담당자에게 위임하고 결과를 모아 리드에게 보고한다. owner만 역할당 한 명 제한을 적용한다. captain은 canDelegate=true, owner와 verifier는 false. 고정 과제 본문은 그대로 유지한다. 이 제한은 시제품의 roleId 조건이며 형태 칸의 저장·승인 화면은 구현하지 않는다.
