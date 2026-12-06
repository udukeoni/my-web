// functions/api/register.js
// ID/PW 회원가입 및 이메일 인증 검증 API
import { convertKorToEngKey, hashPassword } from '../_utils/password.js';
import { getKstDateTimeString, isValidEmail } from '../_utils/mail.js';

function jsonResponse(body, status = 200) {
    return new Response(JSON.stringify(body), {
        status,
        headers: {
            'Content-Type': 'application/json; charset=UTF-8',
            'Cache-Control': 'no-cache'
        }
    });
}

export async function onRequestPost(context) {
    const { request, env } = context;

    try {
        const db = env.DB;

        // -1. 사이트 권한 설정 확인 (회원가입 중지 상태일 때 차단)
        try {
            const signupSetting = await db.prepare(
                "SELECT setting_value FROM site_settings WHERE setting_key = 'signup_enabled'"
            ).first();
            if (signupSetting && String(signupSetting.setting_value).trim().toLowerCase() === 'false') {
                return jsonResponse({
                    success: false,
                    error: '현재 회원가입이 일시 중지되었습니다.'
                }, 403);
            }
        } catch (_) {
            // site_settings 테이블이 아직 생성되지 않은 초기 상태는 정상화(허용)로 간주
        }

        const body = await request.json().catch(() => ({}));
        const user_id = String(body.user_id || '').trim();
        const password = body.password;
        const nickname = body.nickname;
        const email = String(body.email || '').trim().toLowerCase();
        const termsAgreed = body.terms_agreed === true;
        const termsVersion = String(body.terms_version || '2026-12-05').trim().slice(0, 32) || '2026-12-05';

        // 0. 이용약관 및 개인정보 처리방침 동의 필수 검증
        if (!termsAgreed) {
            return jsonResponse({
                success: false,
                error: '이용약관 및 개인정보 처리방침에 동의해 주세요.'
            }, 400);
        }

        // 1. 유효성 검사 (아이디: 영문/숫자 4~16자리)
        const idRegex = /^[a-zA-Z0-9]{4,16}$/;
        if (!user_id || !idRegex.test(user_id)) {
            return jsonResponse({
                success: false,
                error: '아이디는 영문 및 숫자로만 4~16자리여야 합니다.'
            }, 400);
        }

        const normalizedPassword = convertKorToEngKey(password);
        if (!normalizedPassword || normalizedPassword.length < 4) {
            return jsonResponse({
                success: false,
                error: '비밀번호는 최소 4자리 이상 입력해 주세요.'
            }, 400);
        }

        if (!email || !isValidEmail(email)) {
            return jsonResponse({
                success: false,
                error: '올바른 이메일 주소를 입력해 주세요.'
            }, 400);
        }

        const userNickname = (nickname && String(nickname).trim())
            ? String(nickname).trim().slice(0, 20)
            : `개미_${user_id.slice(0, 4)}`;

        // 2. 중복 아이디 및 중복 이메일 검사
        const existing = await db.prepare("SELECT user_id FROM users WHERE user_id = ?").bind(user_id).first();
        if (existing) {
            return jsonResponse({
                success: false,
                error: '이미 사용 중인 아이디입니다. 다른 아이디를 입력해 주세요.'
            }, 409);
        }

        const existingEmail = await db.prepare("SELECT user_id FROM users WHERE LOWER(email) = ?").bind(email).first();
        if (existingEmail) {
            return jsonResponse({
                success: false,
                error: '이미 가입된 이메일 주소입니다.'
            }, 409);
        }

        // 3. 서버 측 이메일 5자리 인증 완료 여부 검증
        const latestVerify = await db.prepare(`
            SELECT verify_id, verified, expires_at
            FROM email_verifications
            WHERE LOWER(email) = ?
            ORDER BY verify_id DESC
            LIMIT 1
        `).bind(email).first();

        const nowKst = getKstDateTimeString(0);
        const isPreVerified = Boolean(
            latestVerify &&
            Number(latestVerify.verified) === 1 &&
            nowKst <= latestVerify.expires_at
        );

        // 기본 정책: 가입 전 이메일 5자리 인증 필수 (allow_unverified 명시 요청이 없는 한 차단)
        if (!isPreVerified && body.allow_unverified !== true) {
            const expired = Boolean(latestVerify && Number(latestVerify.verified) === 1 && nowKst > latestVerify.expires_at);
            return jsonResponse({
                success: false,
                error: expired
                    ? '이메일 인증 유효시간이 만료되었습니다. 다시 인증해 주세요.'
                    : '이메일 5자리 인증을 완료해 주세요.'
            }, 400);
        }

        // 4. 비밀번호 SHA-256 해싱 (한글 입력 시 표준 영문 키 변환 후 해싱)
        const hashedPassword = await hashPassword(normalizedPassword);

        // 5. D1 users 테이블에 신규 로컬 일반 회원(USER) 등록 (KST 타임스탬프 및 약관 동의 기록 준수)
        const accountStatus = isPreVerified ? 'ACTIVE' : 'PENDING';
        const emailVerifiedFlag = isPreVerified ? 1 : 0;

        try {
            await db.prepare(`
                INSERT INTO users (
                    user_id, password_hash, nickname, email, email_verified,
                    auth_provider, role, status, failed_attempts, is_locked,
                    locked_at, must_change_password, terms_agreed, terms_agreed_at,
                    terms_version, created_at
                )
                VALUES (?, ?, ?, ?, ?, 'local', 'USER', ?, 0, 0, NULL, 0, 1, ?, ?, ?)
            `).bind(
                user_id,
                hashedPassword,
                userNickname,
                email,
                emailVerifiedFlag,
                accountStatus,
                nowKst,
                termsVersion,
                nowKst
            ).run();
        } catch (insertErr) {
            // 마이그레이션(sql/migrate_terms_consent.sql) 적용 전 환경 호환 폴백
            if (!String(insertErr.message || '').toLowerCase().includes('no such column')) {
                throw insertErr;
            }
            await db.prepare(`
                INSERT INTO users (
                    user_id, password_hash, nickname, email, email_verified,
                    auth_provider, role, status, failed_attempts, is_locked,
                    locked_at, must_change_password, created_at
                )
                VALUES (?, ?, ?, ?, ?, 'local', 'USER', ?, 0, 0, NULL, 0, ?)
            `).bind(
                user_id,
                hashedPassword,
                userNickname,
                email,
                emailVerifiedFlag,
                accountStatus,
                nowKst
            ).run();
        }

        return jsonResponse({
            success: true,
            email_verified: isPreVerified,
            message: isPreVerified
                ? '회원가입이 완료되었습니다. 로그인해 주세요!'
                : '회원가입이 접수되었습니다. 이메일 인증을 완료한 후 로그인해 주세요.'
        }, 200);

    } catch (err) {
        return jsonResponse({
            success: false,
            error: '회원가입 처리 중 오류: ' + err.message
        }, 500);
    }
}
