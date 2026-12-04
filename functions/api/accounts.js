// functions/api/accounts.js
const ALLOWED_BROKERS = ['증권사', '은행', '저축은행'];

const ACCOUNT_TYPES_BY_BROKER = {
    '증권사': ['일반계좌', 'ISA', '연금저축', 'IRP', '해외주식', 'CMA'],
    '은행': ['일반예금', '정기예금', '정기적금'],
    '저축은행': ['일반예금', '정기예금', '정기적금']
};

const REBALANCE_ELIGIBLE_TYPES = ['일반계좌', 'ISA', '연금저축', 'IRP', '해외주식'];

function normalizeAccountType(accountType) {
    const raw = String(accountType || '').trim();
    if (raw === '일반위탁') return '일반계좌';
    if (raw === 'ISA(절세)') return 'ISA';
    if (raw === '해외주식계좌') return '해외주식';
    return raw;
}

export async function onRequestPost(context) {
    const { request, env } = context;

    // 1. 세션 쿠키에서 user_id 추출
    const cookieHeader = request.headers.get('Cookie') || '';
    const cookies = Object.fromEntries(
        cookieHeader.split(';').map(c => {
            const [k, ...v] = c.trim().split('=');
            return [k, v.join('=')];
        })
    );

    const token = cookies['auth_token'];
    if (!token) {
        return new Response(JSON.stringify({ success: false, error: '로그인이 필요합니다.' }), {
            status: 401,
            headers: { 'Content-Type': 'application/json; charset=UTF-8' }
        });
    }

    let currentUserId = '';
    try {
        const decoded = decodeURIComponent(escape(atob(token)));
        const session = JSON.parse(decoded);
        currentUserId = session.user_id;
    } catch (_) {
        return new Response(JSON.stringify({ success: false, error: '세션 정보가 올바르지 않습니다.' }), {
            status: 401,
            headers: { 'Content-Type': 'application/json; charset=UTF-8' }
        });
    }

    try {
        const db = env.DB;
        const body = await request.json();
        const { account_name, broker, account_type } = body;

        // 2. 계좌명 유효성 검사 (텍스트 직접 입력 필수)
        if (!account_name || !account_name.trim()) {
            return new Response(JSON.stringify({ success: false, error: '계좌명을 입력해 주세요.' }), {
                status: 400,
                headers: { 'Content-Type': 'application/json; charset=UTF-8' }
            });
        }

        const trimmedName = account_name.trim();
        const rawBroker = (broker && broker.trim()) ? broker.trim() : '증권사';
        const inputBroker = ALLOWED_BROKERS.includes(rawBroker) ? rawBroker : '증권사';

        const validTypes = ACCOUNT_TYPES_BY_BROKER[inputBroker] || ACCOUNT_TYPES_BY_BROKER['증권사'];
        const normalizedType = normalizeAccountType(account_type);
        const inputType = validTypes.includes(normalizedType) ? normalizedType : validTypes[0];

        // 3. 리밸런싱 자동 연동 대상 판별 (증권사의 일반계좌, ISA, 연금저축, IRP)
        const isRebalanceEligible = (inputBroker === '증권사') && REBALANCE_ELIGIBLE_TYPES.includes(inputType);
        const strategy = isRebalanceEligible
            ? '밴드 리밸런싱'
            : (inputType === 'CMA' ? 'CMA 현금 관리' : '예수금/예적금 관리');

        // 4. 고유한 account_id 생성 (사용자ID_고유시간값)
        const account_id = `${currentUserId.toUpperCase()}_ACC_${Date.now().toString(36).toUpperCase()}`;

        // 5. accounts 테이블에 신규 계좌 영구 등록 (+ 리밸런싱 대상은 기본 rebalance_settings 자동 생성)
        const statements = [
            db.prepare(`
                INSERT INTO accounts (account_id, account_name, broker, account_type, strategy, cash_balance, user_id)
                VALUES (?, ?, ?, ?, ?, 0, ?)
            `).bind(account_id, trimmedName, inputBroker, inputType, strategy, currentUserId)
        ];

        if (isRebalanceEligible) {
            statements.push(
                db.prepare(`
                    INSERT INTO rebalance_settings (account_id, ticker, target_weight, band_min, band_max)
                    VALUES (?, 'CASH', 10.0, 8.0, 12.0)
                    ON CONFLICT(account_id, ticker) DO NOTHING
                `).bind(account_id)
            );
        }

        await db.batch(statements);

        return new Response(JSON.stringify({
            success: true,
            message: `'${trimmedName}' 계좌가 성공적으로 개설되었습니다!`,
            account: {
                account_id,
                account_name: trimmedName,
                broker: inputBroker,
                account_type: inputType,
                currency: inputType === '해외주식' ? 'USD' : 'KRW',
                strategy,
                rebalance_enabled: isRebalanceEligible,
                cash_balance: 0
            }
        }), {
            headers: { 'Content-Type': 'application/json; charset=UTF-8' }
        });

    } catch (err) {
        return new Response(JSON.stringify({ success: false, error: '계좌 추가 오류: ' + err.message }), {
            status: 500,
            headers: { 'Content-Type': 'application/json; charset=UTF-8' }
        });
    }
}