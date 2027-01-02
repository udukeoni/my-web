# my-web (sleepingant) 프로젝트 규칙

## 필수 확인
- 구조·API가 헷갈릴 때만 `D:\my-web\docs\knowledge\architecture.md`를 읽는다.
- DB/쿼리 수정 전에는 `D:\my-web\docs\knowledge\db-schema.md`를 확인한다.
- 최근 변경 이력은 `D:\my-web\docs\knowledge\changelog-recent.md`, 요약 허브는 `D:\my-web\docs\knowledge\sleepingant-gem-knowledge.md`를 참고한다.
- Gemini의 코드 분석·개선 계획서 등 작업 계획 문서는 `D:\my-web\docs\Gemini-Docs\plans\`에 저장한다.
- `docs\past_knowledge\`는 과거 백업·스냅샷 보관 전용이므로 **일반 개발·구현·디버깅 시 절대 참조하지 않는다.** 문서 갱신·복구 요청 시에만 명시적으로 읽는다.

## 수정·배포 규칙
- 요청한 파일·기능만 수정하고, 관련 없는 코드/레이아웃은 건드리지 않는다.
- 정적 JS 수정 후에는 `port/portfolio.html` 등 `<script src="...?v=...">` 버전을 올린다.
- JS 수정 후에는 `node --check <수정한파일>`로 문법을 검증한다.
- `.dev.vars`, `backups/`, `.wrangler/`, API 키/시크릿은 절대 커밋하지 않는다.
- DB 마이그레이션 적용, 운영 배포, 계정/권한 변경 전에는 반드시 사용자 확인을 받는다.

## 커밋 메시지 규격 (필수)
- 모든 커밋은 **제목 1줄 + 빈 줄 + 상세 본문(불릿 3~5개)**으로 작성한다.
- 형식:
  YYYY-MM-DD-NNN [TAG] 작업 요약

  - [TAG] 구체적 수정 내용 1
  - [TAG] 구체적 수정 내용 2
  - [TAG] 구체적 수정 내용 3
- 한 줄짜리 `git commit -m "..."` 커밋은 금지한다.

## 문서 갱신 프로토콜 (2트랙 + 자동 커밋·동기화)
- 트리거 매칭: 완전 일치 우선, 어미 '최신화'/'갱신' 동의어 인식, 트랙 B 우선.
- 트랙 A (증분): "지식 최신화", "문서 최신화", "변경이력 최신화" (및 '갱신' 치환형). 최근 변경/커밋 기준으로 `docs/knowledge/` 4종(`sleepingant-gem-knowledge.md`, `architecture.md`, `db-schema.md`, `changelog-recent.md`) 중 영향받는 문서만 갱신 후 `docs/past_knowledge/sleepingant 프로젝트 통합 지식 문서 (YYYY-MM-DD).md`(중복 시 `_2`, `_3`) 백업 스냅샷으로 병합 저장한다.
- 트랙 B (전체): "프로젝트 문서 통합 최신화", "통합 문서 최신화", "통합 지식 최신화", "전체 문서 최신화", "전체 지식 최신화" (및 '갱신' 치환형). 전체 재검증 후 `docs/knowledge/` 4종 갱신 및 동일 백업 스냅샷 병합 저장.
- 자동 커밋·동기화: `docs/` 및 `RULES.md`만 스테이징(`git add docs/ RULES.md`). 소스 코드 미커밋 변경이 섞여 있으면 중단. 직전 커밋 번호(`YYYY-MM-DD-NNN`)를 이어받아 위 멀티라인 규격의 커밋 메시지(`-F` 임시파일 또는 다중 `-m`)로 커밋 후 `git push` 실행.
