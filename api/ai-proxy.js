// Vercel Edge function: proxy AI requests through TokenDance (词元跳动).
// Docs: https://tokendance.space/docs/protocol-openai-chat-completions.md
import OpenAI from 'openai';

export const config = {
  runtime: 'edge',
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
      error: '账户额度不足，请完成充值后重试。',
      needsTopUp: true,
    },
  },
  reauthorize_api_key: {
    status: 401,
    body: { code: 'key_invalid', error: 'API Key 无效、已禁用或已过期，请重新授权。' },
  },
  api_key_quota: {
    status: 429,
    body: { code: 'key_quota', error: '本周期的 API Key 额度已用完，请等待额度重置或重新授权。' },
  },
};

export default async function handler(request) {
  if (request.method !== 'POST') {
    return json({ code: 'method_not_allowed', error: 'Method not allowed' }, 405);
  }

  const apiKey = process.env.TOKENDANCE_API_KEY;
  if (!apiKey) {
    return json(
      {
        code: 'missing_api_key',
        error: '服务端未配置 TOKENDANCE_API_KEY，请在 .env.local 或部署平台的 Secret 中配置。',
      },
      500
    );
  }

  let payload;
  try {
    payload = await request.json();
  } catch {
    return json({ code: 'invalid_request', error: '请求体不是合法的 JSON。' }, 400);
  }

  const prompt = payload?.prompt;
  if (typeof prompt !== 'string' || !prompt.trim() || prompt.length > 32000) {
    return json({ code: 'invalid_request', error: 'prompt 不能为空且不得超过 32000 字符。' }, 400);
  }

  // Model is a server-side decision only: never let the browser choose (billing safety).
  const model = process.env.TOKENDANCE_MODEL || DEFAULT_MODEL;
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
          : 400 * 2 ** (attempt - 1);
        await new Promise((resolve) => setTimeout(resolve, waitMs + Math.floor(Math.random() * 150)));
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
