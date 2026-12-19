# my-web (sleepingant) 프로젝트 규칙

## 필수 확인
- 구조·API가 헷갈릴 때만 `D:\my-web\docs\architecture.md`를 읽는다.
- DB/쿼리 수정 전에는 `D:\my-web\docs\db-schema.md`를 확인한다.
- 요약 허브(`sleepingant-gem-knowledge.md`)와 `past_knowledge/`는 문서 갱신·요청 시에만 읽는다.

## 수정·배포 규칙
- 요청한 파일·기능만 수정하고, 관련 없는 코드/레이아웃은 건드리지 않는다.
- 정적 JS 수정 후에는 `port/portfolio.html` 등 `<script src="...?v=...">` 버전을 올린다.
- JS 수정 후에는 `node --check <수정한파일>`로 문법을 검증한다.
- `.dev.vars`, `backups/`, `.wrangler/`, API 키/시크릿은 절대 커밋하지 않는다.
- DB 마이그레이션 적용, 운영 배포, 계정/권한 변경 전에는 반드시 사용자 확인을 받는다.

## 문서 갱신 프로토콜 (2트랙 + 자동 커밋·동기화)
- 트리거 매칭: 완전 일치 우선, 어미 '최신화'/'갱신' 동의어 인식, 트랙 B 우선.
- 트랙 A (증분): "지식 최신화", "문서 최신화", "변경이력 최신화" (및 '갱신' 치환형). 최근 변경/커밋 기준으로 docs/ 4종(sleepingant-gem-knowledge.md, architecture.md, db-schema.md, changelog-recent.md; remote-test.md 제외) 중 영향받는 문서만 갱신 후 past_knowledge/sleepingant 프로젝트 통합 지식 문서 (YYYY-MM-DD).md(중복 시 _2, _3) 병합 저장.
- 트랙 B (전체): "프로젝트 문서 통합 최신화", "통합 문서 최신화", "통합 지식 최신화", "전체 문서 최신화", "전체 지식 최신화" (및 '갱신' 치환형). 전체 재검증 후 4종 갱신 및 동일 병합 저장.
- 자동 커밋·동기화: docs/ 및 RULES.md만 스테이징(git add docs/ RULES.md). 소스 코드 미커밋 변경이 섞여 있으면 중단. 직전 커밋 번호(YYYY-MM-DD-NNN)를 이어받아 [DOCS] 커밋 메시지 작성·커밋 후 git push 실행.