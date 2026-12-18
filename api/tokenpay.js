// Vercel Edge function: TokenPay / Agent 支付 —— 词元跳动充值会话与余额查询。
// Docs: https://tokendance.space/docs/agent-payment.md
//       https://tokendance.space/docs/open-api.md
//
// 重要：创建充值会话属于「花用户的钱」的前置动作，只允许由前端用户在充值弹窗中
// 明确确认金额后触发；本函数绝不自动发起充值、也不会自动完成付款。
export const config = {
  runtime: 'edge',
};

const PORTAL_BASE = 'https://tokendance.space/portal/api/v1';
const CREATE_SESSION_URL = `${PORTAL_BASE}/payment/sessions`;
const MIN_AMOUNT = 1;
const MAX_AMOUNT = 100000;

const json = (body, status = 200) =>
  new Response(JSON.stringify(body), {
    status,
    headers: { 'Content-Type': 'application/json; charset=utf-8' },
  });

function authHeaders() {
  return {
    Authorization: `Bearer ${process.env.TOKENDANCE_API_KEY}`,
    'Content-Type': 'application/json',
  };
}

function fail(status, code, error) {
  return json({ code, error }, status);
}

function assertConfigured() {
  if (!process.env.TOKENDANCE_API_KEY) {
    return fail(
      500,
      'missing_api_key',
      '服务端未配置 TOKENDANCE_API_KEY，请在 .env.local 或部署平台的 Secret 中配置。'
    );
  }
  return null;
}

// 开放平台接口失败时也可能带有 TokenDance-Recovery-Action，
// 按 https://tokendance.space/docs/api-key-oauth.md#recover-key 映射为可操作的错误。
const RECOVERY_ERRORS = {
  reauthorize_api_key: [401, 'key_invalid', 'API Key 无效、已禁用或已过期，请重新授权。'],
  top_up_balance: [402, 'insufficient_balance', '账户额度不足，请先充值。'],
  api_key_quota: [429, 'key_quota', '本周期的 API Key 额度已用完，请等待额度重置或重新授权。'],
};

function upstreamFailure(upstream, code, message) {
  const action = upstream.headers?.get?.('TokenDance-Recovery-Action');
  const mapped = RECOVERY_ERRORS[action];
  if (mapped) return json({ code: mapped[1], error: mapped[2], recoveryAction: action }, mapped[0]);
  if (upstream.status === 401) return fail(401, 'key_invalid', 'API Key 无效或已过期。');
  if (upstream.status === 429) return fail(429, 'rate_limited', '请求过于频繁，请稍后重试。');
  return fail(502, code, message);
}

async function createSession(request) {
  let payload;
  try {
    payload = await request.json();
  } catch {
    return fail(400, 'invalid_request', '请求体不是合法的 JSON。');
  }

  // amount 为「元」为单位的整数，1 ~ 100000，不支持小数。
  const amount = payload?.amount;
  if (!Number.isInteger(amount) || amount < MIN_AMOUNT || amount > MAX_AMOUNT) {
    return fail(400, 'invalid_amount', `充值金额须为 ${MIN_AMOUNT} ~ ${MAX_AMOUNT} 元的整数。`);
  }

  try {
    const upstream = await fetch(CREATE_SESSION_URL, {
      method: 'POST',
      headers: authHeaders(),
      body: JSON.stringify({ amount }),
    });
    const data = await upstream.json().catch(() => ({}));
    if (!upstream.ok) {
      console.error('Create payment session failed:', upstream.status);
      return upstreamFailure(upstream, 'create_failed', '创建充值会话失败，请稍后重试。');
    }
    // 保留 status_url：后续查询必须使用该完整 URL。
    return json({ session: data.session ?? data });
  } catch (error) {
    console.error('Create payment session error:', error?.message ?? '');
    return fail(502, 'create_failed', '创建充值会话失败，请稍后重试。');
  }
}

async function queryStatus(request) {
  const statusUrl = new URL(request.url).searchParams.get('status_url');
  let target;
  try {
    target = new URL(statusUrl);
  } catch {
    return fail(400, 'invalid_request', '缺少合法的 status_url。');
  }
  // 只允许查询词元跳动返回的支付状态地址，避免服务端被当作任意 URL 的代理。
  if (
    target.protocol !== 'https:' ||
    target.hostname !== 'tokendance.space' ||
    !target.pathname.startsWith('/portal/api/v1/payment/sessions/')
  ) {
    return fail(400, 'invalid_request', 'status_url 不是词元跳动的支付状态地址。');
  }

  try {
    const upstream = await fetch(target.toString(), {
      headers: { Authorization: `Bearer ${process.env.TOKENDANCE_API_KEY}` },
    });
    const data = await upstream.json().catch(() => ({}));
    if (!upstream.ok) return upstreamFailure(upstream, 'status_failed', '查询支付状态失败，请稍后重试。');
    return json(data.session ?? data);
  } catch (error) {
    console.error('Query payment session error:', error?.message ?? '');
    return fail(502, 'status_failed', '查询支付状态失败，请稍后重试。');
  }
}

async function queryBalance() {
  try {
    const upstream = await fetch(`${PORTAL_BASE}/user/balance`, {
      headers: { Authorization: `Bearer ${process.env.TOKENDANCE_API_KEY}` },
    });
    const data = await upstream.json().catch(() => ({}));
    if (!upstream.ok) return upstreamFailure(upstream, 'balance_failed', '查询余额失败。');
    return json(data.balance ?? data);
  } catch (error) {
    console.error('Query balance error:', error?.message ?? '');
    return fail(502, 'balance_failed', '查询余额失败。');
  }
}

export default async function handler(request) {
  const notConfigured = assertConfigured();
  if (notConfigured) return notConfigured;

  if (request.method === 'POST') return createSession(request);
  if (request.method === 'GET') {
    const params = new URL(request.url).searchParams;
    if (params.get('action') === 'balance') return queryBalance();
    return queryStatus(request);
  }
  return fail(405, 'method_not_allowed', 'Method not allowed');
}
