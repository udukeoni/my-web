// workers/village-ants-cron/src/index.js
// Cloudflare Workers Cron Trigger -> sleepingant.pages.dev/api/village-ants 정시 호출 중계 워커

const CRON_ACTION_BY_EXPRESSION = {
  '0 1 * * 1-5': 'batch_advice',
  '15 1 * * 1-5': 'batch_advice',
  '0 2 * * 1-5': 'auto_turn',
  '15 2 * * 1-5': 'auto_turn'
};

async function invokeVillageAntsAction(action, env) {
  const baseUrl = String(env.TARGET_BASE_URL || 'https://sleepingant.pages.dev').replace(/\/+$/, '');
  const endpoint = `${baseUrl}/api/village-ants?action=${encodeURIComponent(action)}`;

  const headers = {
    'Content-Type': 'application/json'
  };
  const cronSecret = String(env.CRON_SECRET || '').trim();
  if (cronSecret) {
    headers['x-cron-secret'] = cronSecret;
  }

  const res = await fetch(endpoint, {
    method: 'POST',
    headers,
    body: JSON.stringify({ action })
  });

  const text = await res.text();
  let data = null;
  try {
    data = text ? JSON.parse(text) : null;
  } catch (_) {
    data = null;
  }

  if (!res.ok) {
    throw new Error(`[village-ants-cron] ${action} HTTP ${res.status}: ${text.slice(0, 300)}`);
  }

  console.log(
    JSON.stringify({
      worker: 'village-ants-cron',
      action,
      status: res.status,
      skipped: Boolean(data?.skipped),
      reason: data?.reason || null,
      kst_now: data?.kst_now || null
    })
  );
}

export default {
  async scheduled(controller, env, ctx) {
    const action = CRON_ACTION_BY_EXPRESSION[controller.cron];
    if (!action) {
      console.warn(`[village-ants-cron] Unmapped cron expression: ${controller.cron}`);
      return;
    }

    ctx.waitUntil(invokeVillageAntsAction(action, env));
  },

  async fetch() {
    return new Response(
      JSON.stringify({ ok: true, service: 'village-ants-cron' }),
      {
        status: 200,
        headers: { 'Content-Type': 'application/json; charset=utf-8' }
      }
    );
  }
};
