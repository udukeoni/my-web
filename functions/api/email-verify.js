// functions/api/email-verify.js
// 기존 5자리 이메일 인증 메일 발송 플로우는 Google OAuth 간편 가입으로 통합되어 비활성화됨

export async function onRequestPost() {
    return new Response(JSON.stringify({
        success: false,
        deprecated: true,
        error: '이메일 5자리 인증 메일 발송은 종료되었습니다. Google 계정으로 간편 가입·로그인해 주세요.'
    }), {
        status: 410,
        headers: { 'Content-Type': 'application/json; charset=UTF-8' }
    });
}
