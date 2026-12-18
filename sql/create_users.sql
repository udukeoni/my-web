-- sql/create_users.sql
-- 1. 회원 마스터 테이블 (users)
CREATE TABLE IF NOT EXISTS users (
    user_no INTEGER PRIMARY KEY AUTOINCREMENT,
    user_id TEXT UNIQUE NOT NULL,             -- 영문/숫자 아이디 (특수문자 원천 차단)
    password_hash TEXT NOT NULL,              -- SHA-256 단방향 암호화 해시
    nickname TEXT NOT NULL,                   -- 닉네임 (기본: 일개미, 개미_001 등)
    email TEXT,                               -- 회원 이메일
    email_verified INTEGER DEFAULT 1,         -- 이메일 인증 완료 여부 (0: 미인증, 1: 인증완료)
    google_id TEXT UNIQUE,                    -- Google OAuth 고유 식별자 (sub)
    auth_provider TEXT DEFAULT 'local',       -- 인증 방식: 'local' | 'google'
    role TEXT DEFAULT 'USER',                 -- 권한: 'ADMIN' | 'USER' | 'MNG' | 'NPC'
    status TEXT DEFAULT 'ACTIVE',             -- 상태: 'ACTIVE' | 'PENDING' | 'BLOCKED' | 'LOCKED'
    failed_attempts INTEGER DEFAULT 0,        -- 로그인 연속 실패 횟수 (3회 실패 후 4회차 잠금)
    is_locked INTEGER DEFAULT 0,              -- 계정 잠금 여부 (0: 정상, 1: 잠금)
    locked_at TEXT,                           -- 계정 잠금 시각 (KST: YYYY-MM-DD HH:mm:ss)
    must_change_password INTEGER DEFAULT 0,   -- 임시 비밀번호 변경 필요 여부 (0: 불필요, 1: 변경필요)
    terms_agreed INTEGER DEFAULT 0,           -- 이용약관·개인정보 처리방침 동의 여부 (0: 미기록/미동의, 1: 동의)
    terms_agreed_at TEXT,                     -- 약관 동의 시각 (KST: YYYY-MM-DD HH:mm:ss)
    terms_version TEXT,                       -- 동의한 정책 버전 (예: '2026-12-05')
    created_at TEXT DEFAULT (datetime('now', 'localtime'))
);

-- 2. 로그인 감사 로그 테이블 (해킹 추적 및 접속 IP 기록용)
CREATE TABLE IF NOT EXISTS login_logs (
    log_id INTEGER PRIMARY KEY AUTOINCREMENT,
    user_id TEXT NOT NULL,
    ip_address TEXT NOT NULL,
    user_agent TEXT,
    login_status TEXT NOT NULL,               -- 'SUCCESS' | 'FAIL'
    attempt_time TEXT DEFAULT (datetime('now', 'localtime'))
);

-- 3. 관리자 쪽지함 테이블 (잠금 해제 신청 등)
CREATE TABLE IF NOT EXISTS admin_messages (
    msg_id INTEGER PRIMARY KEY AUTOINCREMENT,
    user_id TEXT NOT NULL,
    msg_type TEXT DEFAULT 'UNLOCK_REQUEST',   -- 'UNLOCK_REQUEST' | 'GENERAL'
    title TEXT NOT NULL,
    content TEXT NOT NULL,
    is_read INTEGER DEFAULT 0,                -- 0: 미확인(노란색), 1: 읽음(흰색)
    is_resolved INTEGER DEFAULT 0,            -- 0: 미처리, 1: 처리완료
    created_at TEXT NOT NULL                  -- KST (YYYY-MM-DD HH:mm:ss)
);

-- 4. 회원가입 이메일 5자리 인증 테이블
CREATE TABLE IF NOT EXISTS email_verifications (
    verify_id INTEGER PRIMARY KEY AUTOINCREMENT,
    email TEXT NOT NULL,
    code TEXT NOT NULL,                       -- 5자리 숫자 인증코드
    verified INTEGER DEFAULT 0,               -- 0: 미인증, 1: 인증완료
    expires_at TEXT NOT NULL,                 -- KST 만료시각 (발급 후 10분)
    created_at TEXT NOT NULL                  -- KST (YYYY-MM-DD HH:mm:ss)
);

-- 3. 특수문자 없는 순수 영문+숫자 보안 관리자 계정 등록
-- ID: antmaster84 / PW: sleepingdky98&( / 닉네임: 일개미
INSERT INTO users (user_no, user_id, password_hash, nickname, role, status)
VALUES (
    1,
    'antmaster84',
    'd60ae396e95267a0e36ce5662b1b369527ec5ec598f6e7fe9cbf67a7d57fa4c3',
    '일개미',
    'ADMIN',
    'ACTIVE'
)
ON CONFLICT(user_no) DO UPDATE SET
    user_id = excluded.user_id,
    password_hash = excluded.password_hash,
    nickname = excluded.nickname,
    role = excluded.role;