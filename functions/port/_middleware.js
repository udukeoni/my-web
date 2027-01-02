// functions/port/_middleware.js
// /port/* 경로(자산 대시보드, 상세장부 등) 비로그인 접근 원천 차단 게이트웨이
import { verifySession } from '../_utils/auth.js';

export async function onRequest(context) {
    const { request, env, next } = context;
    const url = new URL(request.url);
    const pathname = url.pathname.replace(/\/+$/, '');

    // 이용약관 · 개인정보 · 면책 페이지 및 익명개미 전용 로컬 포트폴리오(HTML 및 정적 CSS/JS)는 비로그인 사용자도 접근 가능하도록 공개 허용
    if (
        pathname === '/port/policy.html' ||
        pathname === '/port/policy' ||
        pathname === '/port/anon-portfolio.html' ||
        pathname === '/port/anon-portfolio' ||
        pathname === '/port/css/dashboard.css' ||
        pathname === '/port/js/anon-portfolio.js'
    ) {
        return await next();
    }

    // HMAC-SHA256 서명 및 만료시각 검증
    const auth = await verifySession(request, env);
    if (!auth.valid) {
        if (auth.status === 500) {
            return new Response(auth.error || '서버 인증 설정 오류', {
                status: 500,
                headers: { 'Content-Type': 'text/plain; charset=UTF-8', 'Cache-Control': 'no-store' }
            });
        }
        const loginUrl = new URL('/?login=1', request.url);
        const isStaticAsset = /\.(js|css|map|png|jpg|jpeg|gif|svg|webp|ico|woff2?|ttf|json)$/i.test(pathname);
        if (!isStaticAsset && pathname.startsWith('/port/')) {
            loginUrl.searchParams.set('next', `${url.pathname}${url.search}`);
        }
        return Response.redirect(loginUrl, 302);
    }

    // 정상 서명된 세션 -> 원래 보려던 포트폴리오 페이지 통과
    return await next();
}
