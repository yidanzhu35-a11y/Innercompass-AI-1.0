// Vercel 函数：代理 AI 请求 → TokenDance 网关（各用户使用本人授权的 Key）。
// 不再读取全局主 Key；请求需携带 Firebase ID Token，按 uid 取该用户自己的 Key 调网关。
// Docs: https://tokendance.space/docs/protocol-openai-chat-completions.md
import OpenAI from 'openai';
import { verifyIdToken } from './_lib/auth.js';
import { loadUserTokenDanceKey, touchUserKey } from './tokendance-key.js';

export const config = {
  runtime: 'nodejs',
};

const GATEWAY_BASE_URL = 'https://tokendance.space/gateway/v1';
const DEFAULT_MODEL = 'deepseek-flash-latest'; // openai:chat-completions, see /gateway/v1/models

const json = (body, status = 200) =>
  new Response(JSON.stringify(body), {
    status,
    headers: { 'Content-Type': 'application/json; charset=utf-8' },
  });

// The recovery header tells the client how to recover from a failed model call.
// https://tokendance.space/docs/api-key-oauth.md#recover-key
function readRecoveryAction(error) {
  const headers = error?.headers || error?.response?.headers;
  if (!headers) return null;
  if (typeof headers.get === 'function') return headers.get('TokenDance-Recovery-Action');
  for (const key of Object.keys(headers)) {
    if (key.toLowerCase() === 'tokendance-recovery-action') return headers[key];
  }
  return null;
}

const RECOVERY_MESSAGES = {
  top_up_balance: {
    status: 402,
    body: {
      code: 'insufficient_balance',
      error: '你的账户额度不足，请完成充值后重试。',
      needsTopUp: true,
    },
  },
  reauthorize_api_key: {
    status: 401,
    body: { code: 'key_invalid', error: '授权已失效，请重新连接 TokenDance 账号。', needsReauth: true },
  },
  api_key_quota: {
    status: 429,
    body: { code: 'key_quota', error: '本周期额度已用完，请等待额度重置或重新授权。', needsReauth: true },
  },
};

export default async function handler(request) {
  if (request.method !== 'POST') {
    return json({ code: 'method_not_allowed', error: 'Method not allowed' }, 405);
  }

  let body;
  try {
    body = await request.json();
  } catch {
    return json({ code: 'invalid_request', error: '请求体不是合法的 JSON。' }, 400);
  }

  // 1. 校验登录态，拿到当前用户 uid。
  let uid;
  try {
    uid = await verifyIdToken(request, body);
  } catch (error) {
    return json({ code: error.code || 'unauthorized', error: error.message }, error.httpStatus || 401);
  }

  const prompt = body?.prompt;
  if (typeof prompt !== 'string' || !prompt.trim() || prompt.length > 32000) {
    return json({ code: 'invalid_request', error: 'prompt 不能为空且不得超过 32000 字符。' }, 400);
  }

  // 2. 取该用户本人的 TokenDance Key（加密存储 → 解密）。
  let apiKey;
  try {
    apiKey = await loadUserTokenDanceKey(uid);
  } catch (error) {
    console.error('读取用户密钥失败:', error?.message ?? error);
    return json({ code: 'key_store_error', error: '读取授权信息失败，请稍后重试。' }, 500);
  }

  if (!apiKey) {
    return json(
      {
        code: 'not_authorized',
        error: '尚未连接 TokenDance 账号，请先完成授权后再使用 AI 功能。',
        needsReauth: true,
      },
      401
    );
  }

  // 模型仍由服务端决定：白名单校验，前端可传候选模型但不允许越权指定未知模型。
  const ALLOWED_MODELS = new Set([
    'deepseek-flash-latest',
    'deepseek-v4.1-flash',
    'hunyuan-4',
    'hunyuan-4-flash',
    'gpt-6.2-sol',
    'gpt-6.1-sol',
    'gpt-6.2-astra',
    'gpt-6.3-astra',
    'gpt-6-astra',
  ]);
  const requestedModel = typeof body?.modelId === 'string' ? body.modelId : '';
  const model = ALLOWED_MODELS.has(requestedModel)
    ? requestedModel
    : process.env.TOKENDANCE_MODEL || DEFAULT_MODEL;

  const defaultHeaders = process.env.TOKENDANCE_APP_URL
    ? { 'X-App-URL': process.env.TOKENDANCE_APP_URL }
    : undefined;

  const client = new OpenAI({ apiKey, baseURL: GATEWAY_BASE_URL, defaultHeaders });

  // 429 采用指数退避重试（https://tokendance.space/docs/rate-limits.md）。
  // 余额 / 密钥类错误不重试，避免重复计费与放大故障。
  const MAX_ATTEMPTS = 3;
  for (let attempt = 1; attempt <= MAX_ATTEMPTS; attempt++) {
    try {
      const response = await client.chat.completions.create({
        model,
        messages: [{ role: 'user', content: prompt }],
        temperature: 0.7,
      });

      await touchUserKey(uid);
      return json({ content: response.choices[0]?.message?.content ?? '' });
    } catch (error) {
      const action = readRecoveryAction(error);
      const mapped = RECOVERY_MESSAGES[action];
      if (mapped) {
        console.error('TokenDance recovery action:', action);
        return json({ ...mapped.body, recoveryAction: action }, mapped.status);
      }

      if (error?.status === 429 && attempt < MAX_ATTEMPTS) {
        const retryAfter = Number(error.headers?.get?.('retry-after'));
        const waitMs = Number.isFinite(retryAfter) && retryAfter > 0
          ? Math.min(retryAfter * 1000, 4000)
          : 400 * 2 ** (attempt - 1) + Math.floor(Math.random() * 150);
        await new Promise((resolve) => setTimeout(resolve, waitMs));
        continue;
      }

      console.error('TokenDance API error:', error?.status ?? '', error?.message ?? '');
      const status = error?.status === 429 ? 429 : 502;
      return json(
        {
          code: status === 429 ? 'rate_limited' : 'upstream_error',
          error:
            status === 429
              ? '请求过于频繁，请稍后重试。'
              : 'AI 服务暂时不可用，请稍后重试。',
        },
        status
      );
    }
  }
}
