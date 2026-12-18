// Vercel 函数：TokenPay 充值会话与余额查询（各用户使用本人授权的 TokenDance Key）。
// 校验 Firebase 登录态后，按 uid 取其本人 Key 调开放平台，不再使用全局主 Key。
// Docs: https://tokendance.space/docs/agent-payment.md
import { verifyIdToken } from './_lib/auth.js';
import { loadUserTokenDanceKey } from './tokendance-key.js';

export const config = {
  runtime: 'nodejs',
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

function fail(status, code, error) {
  return json({ code, error }, status);
}

// 开放平台接口失败时也可能带有 TokenDance-Recovery-Action，
// 按 https://tokendance.space/docs/api-key-oauth.md#recover-key 映射为可操作的错误。
const RECOVERY_ERRORS = {
  reauthorize_api_key: [401, 'key_invalid', '授权已失效，请重新连接 TokenDance 账号。'],
  top_up_balance: [402, 'insufficient_balance', '账户额度不足，请先充值。'],
  api_key_quota: [429, 'key_quota', '本周期额度已用完，请等待额度重置或重新授权。'],
};

function upstreamFailure(upstream, code, message) {
  const action = upstream.headers?.get?.('TokenDance-Recovery-Action');
  const mapped = RECOVERY_ERRORS[action];
  if (mapped) return json({ code: mapped[1], error: mapped[2], recoveryAction: action }, mapped[0]);
  if (upstream.status === 401) return fail(401, 'key_invalid', '授权已失效，请重新连接 TokenDance 账号。');
  if (upstream.status === 429) return fail(429, 'rate_limited', '请求过于频繁，请稍后重试。');
  return fail(502, code, message);
}

/** 校验登录态并取出当前用户本人的 TokenDance Key。 */
async function authenticate(request, payload) {
  const uid = await verifyIdToken(request, payload);
  const apiKey = await loadUserTokenDanceKey(uid);
  if (!apiKey) {
    const err = new Error('尚未连接 TokenDance 账号，请先完成授权。');
    err.httpStatus = 401;
    err.code = 'not_authorized';
    throw err;
  }
  return { uid, apiKey };
}

async function createSession(request, payload) {
  const amount = payload?.amount;
  if (!Number.isInteger(amount) || amount < MIN_AMOUNT || amount > MAX_AMOUNT) {
    return fail(400, 'invalid_amount', `充值金额须为 ${MIN_AMOUNT} ~ ${MAX_AMOUNT} 元的整数。`);
  }

  try {
    const { apiKey } = await authenticate(request, payload);
    const upstream = await fetch(CREATE_SESSION_URL, {
      method: 'POST',
      headers: { Authorization: `Bearer ${apiKey}`, 'Content-Type': 'application/json' },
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
    if (error?.httpStatus) return json({ code: error.code, error: error.message }, error.httpStatus);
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
    const { apiKey } = await authenticate(request, {});
    const upstream = await fetch(target.toString(), {
      headers: { Authorization: `Bearer ${apiKey}` },
    });
    const data = await upstream.json().catch(() => ({}));
    if (!upstream.ok) return upstreamFailure(upstream, 'status_failed', '查询支付状态失败，请稍后重试。');
    return json(data.session ?? data);
  } catch (error) {
    if (error?.httpStatus) return json({ code: error.code, error: error.message }, error.httpStatus);
    console.error('Query payment session error:', error?.message ?? '');
    return fail(502, 'status_failed', '查询支付状态失败，请稍后重试。');
  }
}

async function queryBalance(request) {
  try {
    const { apiKey } = await authenticate(request, {});
    const upstream = await fetch(`${PORTAL_BASE}/user/balance`, {
      headers: { Authorization: `Bearer ${apiKey}` },
    });
    const data = await upstream.json().catch(() => ({}));
    if (!upstream.ok) return upstreamFailure(upstream, 'balance_failed', '查询余额失败。');
    return json(data.balance ?? data);
  } catch (error) {
    if (error?.httpStatus) return json({ code: error.code, error: error.message }, error.httpStatus);
    console.error('Query balance error:', error?.message ?? '');
    return fail(502, 'balance_failed', '查询余额失败，请稍后重试。');
  }
}

export default async function handler(request) {
  if (request.method === 'POST') {
    let payload = {};
    try {
      payload = await request.json();
    } catch {
      return fail(400, 'invalid_request', '请求体不是合法的 JSON。');
    }
    return createSession(request, payload);
  }

  if (request.method === 'GET') {
    const params = new URL(request.url).searchParams;
    if (params.get('action') === 'balance') return queryBalance(request);
    return queryStatus(request);
  }

  return fail(405, 'method_not_allowed', 'Method not allowed');
}
