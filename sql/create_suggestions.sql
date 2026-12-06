-- sql/create_suggestions.sql
-- 건의 게시판 게시글 및 댓글 테이블 (닉네임만 노출, 사용자 ID 비공개)

CREATE TABLE IF NOT EXISTS suggestion_posts (
    post_id INTEGER PRIMARY KEY AUTOINCREMENT,
    author_user_id TEXT NOT NULL,
    author_nickname TEXT NOT NULL,
    author_role TEXT NOT NULL DEFAULT 'USER',
    category TEXT NOT NULL DEFAULT '건의',
    title TEXT NOT NULL,
    content TEXT NOT NULL,
    status TEXT NOT NULL DEFAULT 'OPEN', -- 'OPEN' | 'IN_PROGRESS' | 'ANSWERED' | 'CLOSED'
    created_at TEXT NOT NULL,
    updated_at TEXT NOT NULL
);

CREATE INDEX IF NOT EXISTS idx_suggestion_posts_created_at
    ON suggestion_posts (post_id DESC);

CREATE TABLE IF NOT EXISTS suggestion_comments (
    comment_id INTEGER PRIMARY KEY AUTOINCREMENT,
    post_id INTEGER NOT NULL,
    author_user_id TEXT NOT NULL,
    author_nickname TEXT NOT NULL,
    author_role TEXT NOT NULL DEFAULT 'USER',
    content TEXT NOT NULL,
    created_at TEXT NOT NULL,
    FOREIGN KEY (post_id) REFERENCES suggestion_posts(post_id) ON DELETE CASCADE
);

CREATE INDEX IF NOT EXISTS idx_suggestion_comments_post_id
    ON suggestion_comments (post_id, comment_id ASC);
