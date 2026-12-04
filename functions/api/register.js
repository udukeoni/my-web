// functions/api/register.js
// 기존 이메일 인증 기반 회원가입은 Google OAuth(/api/auth/google) 간편 가입으로 통합됨

export async function onRequestPost() {
    return new Response(JSON.stringify({
        success: false,
        deprecated: true,
        error: '회원가입은 Google 계정 간편 가입으로 통합되었습니다. [Google 계정으로 시작하기] 버튼을 이용해 주세요.'
    }), {
        status: 410,
        headers: { 'Content-Type': 'application/json; charset=UTF-8' }
    });
}
