# my-web (sleepingant) 프로젝트 규칙

## 필수 확인
- 구조·API가 헷갈릴 때만 `D:\my-web\docs\architecture.md`를 읽는다.
- DB/쿼리 수정 전에는 `D:\my-web\docs\db-schema.md`를 확인한다.
- 과거 기록 전체(`sleepingant-gem-knowledge.md`)는 요청이 없으면 읽지 않는다.

## 수정·배포 규칙
- 요청한 파일·기능만 수정하고, 관련 없는 코드/레이아웃은 건드리지 않는다.
- 정적 JS 수정 후에는 `port/portfolio.html` 등 `<script src="...?v=...">` 버전을 올린다.
- JS 수정 후에는 `node --check <수정한파일>`로 문법을 검증한다.
- `.dev.vars`, `backups/`, `.wrangler/`, API 키/시크릿은 절대 커밋하지 않는다.
- DB 마이그레이션 적용, 운영 배포, 계정/권한 변경 전에는 반드시 사용자 확인을 받는다.

## 문서 갱신
- `D:\my-web\docs\` 아래 문서는 기능별로 분리 유지한다(`sleepingant-gem-knowledge.md`, `architecture.md`, `db-schema.md`, `changelog-recent.md`; `remote-test.md`는 제외).
- 매 턴·소소한 수정마다 문서를 자동 갱신하지 않고, 사용자가 명시적으로 요청할 때만 갱신한다.
- 문서 갱신 시에는 갱신된 `docs\` 문서들(위 4개)을 순서대로 합쳐서 `D:\my-web\docs\past_knowledge\sleepingant 프로젝트 통합 지식 문서 (YYYY-MM-DD).md`로 저장한다(같은 날짜 파일이 이미 있으면 `_2`, `_3` 부여).