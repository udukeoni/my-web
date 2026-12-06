// functions/_utils/board-filter.js
// 건의 게시판 순수 텍스트 검증, XSS/위험 스킴·강제실행 링크 차단 및 광고/성인/욕설 필터링

const DANGEROUS_SCHEME_PATTERNS = [
    /javascript\s*:/i,
    /vbscript\s*:/i,
    /data\s*:/i,
    /file\s*:/i,
    /blob\s*:/i,
    /about\s*:/i,
    /intent\s*:/i,
    /market\s*:/i,
    /ms-[a-z0-9-]+\s*:/i,
    /cmd\s*:/i,
    /powershell\s*:/i,
    /shell\s*:/i,
    /smb\s*:/i,
    /ftp\s*:/i
];

const FORCED_EXEC_OR_DOWNLOAD_PATTERNS = [
    /https?:\/\/[^\s"'<>]+\.(?:exe|bat|cmd|msi|ps1|vbs|vbe|js|jse|wsf|wsh|scr|pif|com|apk|dmg|pkg|deb|rpm|sh|hta|lnk|reg)(?:[?#][^\s"'<>]*)?/i,
    /[?&](?:download|attachment|force_download|response-content-disposition)=/i,
    /\\\\[a-z0-9_.-]+\\/i
];

const SPAM_AD_KEYWORDS = [
    '카지노', '바카라', '토토', '사설토토', '먹튀', '보증업체', '꽁머니', '배팅', '슬롯머신',
    '작업대출', '일수대출', '무직자대출', '급전대출', '소액결제현금화', '대포통장', '대포폰',
    '리딩방', '주식리딩', '코인리딩', '선물리딩', '원금보장', '수익보장',
    '텔레그램문의', '카톡문의', '오픈채팅문의', '고수익알바', '재택알바',
    '비아그라', '시알리스', '최음제', '흥분제', '흥신소', '불법광고'
];

const SPAM_URL_PATTERNS = [
    /(?:t\.me|bit\.ly|tinyurl\.com|han\.gl|me2\.do)\//i
];

const ADULT_KEYWORDS = [
    '야동', '포르노', '음란물', '출장안마', '조건만남', '성매매', '폰섹',
    '화상채팅', '키스방', '룸싸롱', '야짤', '19금', '성인사이트', '성인방송',
    '섹스', '자위', '오피걸', '변녀'
];

const PROFANITY_KEYWORDS = [
    '시발', '씨발', 'ㅅㅂ', 'ㅆㅂ', '병신', 'ㅂㅅ', '지랄', 'ㅈㄹ',
    '개새끼', '미친놈', '미친년', '느금마', '창녀', '창년', '호로새끼',
    '존나', 'ㅈㄴ', '좆같', '씹새', '썅년', '썅놈', '꺼져라', '닥쳐라',
    'fuck', 'shit', 'bitch', 'asshole', 'bastard', 'motherfucker'
];

function stripControlAndZeroWidth(str) {
    return String(str ?? '')
        .replace(/[\u0000-\u0008\u000B\u000C\u000E-\u001F\u007F\u200B-\u200D\uFEFF]/g, '');
}

function normalizeForScan(str) {
    return stripControlAndZeroWidth(str)
        .toLowerCase()
        .replace(/[\s._\-*~`'"|\\/,]+/g, '');
}

export function validateBoardText(rawText, options = {}) {
    const {
        fieldLabel = '내용',
        minLength = 1,
        maxLength = 2000
    } = options;

    if (typeof rawText !== 'string') {
        return { ok: false, error: `${fieldLabel}은(는) 순수 텍스트만 입력할 수 있습니다.` };
    }

    const cleaned = stripControlAndZeroWidth(rawText).trim();
    if (cleaned.length < minLength) {
        return { ok: false, error: `${fieldLabel}을(를) ${minLength}자 이상 입력해 주세요.` };
    }
    if (cleaned.length > maxLength) {
        return { ok: false, error: `${fieldLabel}은(는) 최대 ${maxLength}자까지 입력할 수 있습니다.` };
    }

    // 1. HTML 태그 및 꺾쇠(<, >) 원천 차단
    if (/[<>]/.test(cleaned) || /<\s*\/?\s*[a-z!/?]/i.test(cleaned)) {
        return { ok: false, error: `${fieldLabel}에 HTML 태그(<, >)나 스크립트 마크업은 입력할 수 없습니다.` };
    }

    // 2. 인라인 이벤트 핸들러 및 위험 URI 스킴 차단 (공백/제어문자 우회 포함)
    const compactRaw = stripControlAndZeroWidth(cleaned).replace(/\s+/g, '');
    for (const pattern of DANGEROUS_SCHEME_PATTERNS) {
        if (pattern.test(cleaned) || pattern.test(compactRaw)) {
            return { ok: false, error: `${fieldLabel}에 허용되지 않는 위험 링크(외부 실행·스크립트 스킴)가 포함되어 있습니다.` };
        }
    }

    // 3. 강제 실행·다운로드 유도 링크 차단
    for (const pattern of FORCED_EXEC_OR_DOWNLOAD_PATTERNS) {
        if (pattern.test(cleaned)) {
            return { ok: false, error: `${fieldLabel}에 실행 파일 또는 강제 다운로드 유도 링크는 등록할 수 없습니다.` };
        }
    }

    // 4. 기본 필터링 (광고/스팸, 성인, 욕설)
    const lowerRaw = cleaned.toLowerCase();
    const compactNorm = normalizeForScan(cleaned);

    for (const pattern of SPAM_URL_PATTERNS) {
        if (pattern.test(cleaned)) {
            return { ok: false, error: `${fieldLabel}에 단축 URL/외부 메신저 홍보 링크가 포함되어 등록할 수 없습니다.` };
        }
    }

    for (const kw of SPAM_AD_KEYWORDS) {
        if (lowerRaw.includes(kw) || compactNorm.includes(kw)) {
            return { ok: false, error: `${fieldLabel}에 광고·스팸성 문구가 포함되어 등록할 수 없습니다.` };
        }
    }

    for (const kw of ADULT_KEYWORDS) {
        if (lowerRaw.includes(kw) || compactNorm.includes(kw)) {
            return { ok: false, error: `${fieldLabel}에 성인·유해 키워드가 포함되어 등록할 수 없습니다.` };
        }
    }

    for (const kw of PROFANITY_KEYWORDS) {
        if (lowerRaw.includes(kw) || compactNorm.includes(kw)) {
            return { ok: false, error: `${fieldLabel}에 욕설 또는 비속어가 포함되어 등록할 수 없습니다.` };
        }
    }

    return { ok: true, value: cleaned };
}
