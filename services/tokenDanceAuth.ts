// TokenDance OAuth 授权流程（PKCE）：用户登录自己的 TokenDance 账号后换取本人 Key，
// 提交到服务端加密保存，后续 AI 调用扣该用户自己的余额。
// Docs: https://tokendance.space/docs/api-key-oauth
import { auth } from '../firebase/config';

const PORTAL_BASE = 'https://tokendance.space/portal/api/v1';
const AUTH_BASE = 'https://tokendance.space/auth';
const KEY_STORE_URL = '/api/tokendance-key';

// PKCE verifier / challenge 只存在当前会话，不写入持久存储。
const VERIFIER_KEY = 'td_oauth_verifier';
const STATE_KEY = 'td_oauth_state';

function base64url(buffer: ArrayBuffer | Uint8Array): string {
  return btoa(String.fromCharCode(...new Uint8Array(buffer)))
    .replace(/\+/g, '-')
    .replace(/\//g, '_')
    .replace(/=+$/, '');
}

function randomVerifier(): string {
  const bytes = new Uint8Array(32);
  crypto.getRandomValues(bytes);
  return base64url(bytes);
}

async function challengeOf(verifier: string): Promise<string> {
  const digest = await crypto.subtle.digest('SHA-256', new TextEncoder().encode(verifier));
  return base64url(digest);
}

/** 取当前 Firebase 用户的 ID Token（附带在服务端请求里识别身份）。 */
async function getIdToken(): Promise<string> {
  const current = auth.currentUser;
  if (!current) throw new Error('尚未登录，请先登录 InnerCompass 账号。');
  return current.getIdToken();
}

export interface AuthStatus {
  authorized: boolean;
  keyName?: string | null;
  createdAt?: string | null;
}

/** 查询当前用户是否已完成 TokenDance 授权（不返回明文 Key）。 */
export async function fetchAuthStatus(): Promise<AuthStatus> {
  const idToken = await getIdToken();
  const res = await fetch(KEY_STORE_URL, {
    headers: { Authorization: `Bearer ${idToken}` },
  });
  const data = await res.json().catch(() => ({}));
  if (!res.ok) throw new Error(data.error || '查询授权状态失败。');
  return data as AuthStatus;
}

/**
 * 生成授权链接并跳转到 TokenDance 登录授权页。
 * 回调地址默认指向当前站点；可在环境变量配置 VITE_TOKENDANCE_CALLBACK_URL。
 */
export async function startTokenDanceAuth(options?: {
  keyName?: string;
  limit?: number;
  quotaPeriod?: 'total' | 'day' | 'week' | 'month';
  appUrl?: string;
}): Promise<void> {
  const verifier = randomVerifier();
  const challenge = await challengeOf(verifier);
  const state = base64url(crypto.getRandomValues(new Uint8Array(16)));

  sessionStorage.setItem(VERIFIER_KEY, verifier);
  sessionStorage.setItem(STATE_KEY, state);

  const callbackUrl =
    import.meta.env.VITE_TOKENDANCE_CALLBACK_URL ||
    `${window.location.origin}/tokendance/callback`;

  const params = new URLSearchParams({
    callback_url: callbackUrl,
    code_challenge: challenge,
    code_challenge_method: 'S256',
    state,
  });
  if (options?.keyName) params.set('key_name', options.keyName);
  if (options?.limit) params.set('limit', String(options.limit));
  if (options?.quotaPeriod) params.set('quota_period', options.quotaPeriod);
  if (options?.appUrl) params.set('app_url', options.appUrl);

  window.location.href = `${AUTH_BASE}?${params.toString()}`;
}

/**
 * 回调页调用：从 URL 读取 code，换取用户 Key 并提交服务端加密保存。
 * 成功后返回授权状态；用户拒绝或缺失参数时抛出错误。
 */
export async function completeTokenDanceAuth(): Promise<AuthStatus> {
  const params = new URLSearchParams(window.location.search);
  const error = params.get('error');
  if (error === 'access_denied') {
    sessionStorage.removeItem(VERIFIER_KEY);
    sessionStorage.removeItem(STATE_KEY);
    throw new Error('你已拒绝授权。');
  }
  const code = params.get('code');
  const verifier = sessionStorage.getItem(VERIFIER_KEY);
  if (!code || !verifier) throw new Error('授权回调缺少必要参数，请重新发起授权。');

  const exchange = await fetch(`${PORTAL_BASE}/auth/keys`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ code, code_verifier: verifier, code_challenge_method: 'S256' }),
  });
  const exchanged = await exchange.json().catch(() => ({}));
  if (!exchange.ok) {
    throw new Error(exchanged.error?.message || exchanged.error || '换取 TokenDance 密钥失败。');
  }

  const tokenDanceKey = exchanged.key;
  if (!tokenDanceKey) throw new Error('授权返回中未包含密钥。');

  // 提交服务端加密保存；不在浏览器持久化该 Key。
  const idToken = await getIdToken();
  const save = await fetch(KEY_STORE_URL, {
    method: 'PUT',
    headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${idToken}` },
    body: JSON.stringify({
      idToken,
      tokenDanceKey,
      keyName: exchanged.name || params.get('key_name') || 'InnerCompass 授权',
      appUrl: import.meta.env.VITE_TOKENDANCE_APP_URL || null,
    }),
  });
  const saved = await save.json().catch(() => ({}));
  if (!save.ok) throw new Error(saved.error || '授权保存失败，请重试。');

  sessionStorage.removeItem(VERIFIER_KEY);
  sessionStorage.removeItem(STATE_KEY);
  return { authorized: true };
}

/** 清除本地保存的授权（退出登录 / 重新授权前调用）。 */
export async function revokeTokenDanceAuth(): Promise<void> {
  try {
    const idToken = await getIdToken();
    await fetch(KEY_STORE_URL, {
      method: 'DELETE',
      headers: { Authorization: `Bearer ${idToken}` },
    });
  } catch {
    // 未登录时忽略。
  }
}
