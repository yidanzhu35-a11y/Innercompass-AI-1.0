// 前端 TokenPay 客户端：充值会话、支付状态、余额，以及「余额不足 → 充值 → 重试原请求」的协调。
// 所有 TokenDance 请求都由 /api/tokenpay 在服务端发出，密钥不进入浏览器。
// Docs: https://tokendance.space/docs/agent-payment.md
import { getIdToken } from '../firebase/config';

const TOKENPAY_URL = '/api/tokenpay';
export const TOPUP_REQUIRED_EVENT = 'tokenpay:topup-required';

export interface PaymentSession {
  id: string;
  amount: number;
  status: string;
  payment_url: string; // 聚合码内容，PC 端渲染成二维码
  alipay_url?: string; // 移动端支付宝深链
  status_url: string; // 查询支付结果的完整 URL
  expired_at: number;
  created_at: number;
}

export interface PaymentStatus {
  status: 'pending' | 'paid' | 'failed' | 'closed' | 'refunded' | string;
  paid_at?: number;
  amount?: number;
}

export interface BalanceInfo {
  credits: number;
  credits_used: number;
  balance: number; // 单位：微元，1 元 = 1,000,000 微元
}

async function parseResponse<T>(response: Response): Promise<T> {
  const data = await response.json().catch(() => ({}));
  if (!response.ok || data.error) {
    throw new Error(data.error || `请求失败（HTTP ${response.status}）`);
  }
  return data as T;
}

/** 创建充值会话。调用方必须先让用户确认金额。 */
export async function createTopUpSession(amount: number): Promise<PaymentSession> {
  const idToken = await getIdToken();
  const response = await fetch(TOKENPAY_URL, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${idToken}` },
    body: JSON.stringify({ amount, idToken }),
  });
  const data = await parseResponse<{ session: PaymentSession }>(response);
  if (!data.session?.status_url) throw new Error('充值会话缺少 status_url');
  return data.session;
}

/** 按创建响应返回的完整 status_url 查询支付结果。 */
export async function getTopUpStatus(statusUrl: string): Promise<PaymentStatus> {
  const idToken = await getIdToken();
  const url = `${TOKENPAY_URL}?status_url=${encodeURIComponent(statusUrl)}`;
  return parseResponse<PaymentStatus>(await fetch(url, { headers: { Authorization: `Bearer ${idToken}` } }));
}

export async function getBalance(): Promise<BalanceInfo> {
  const idToken = await getIdToken();
  return parseResponse<BalanceInfo>(await fetch(`${TOKENPAY_URL}?action=balance`, {
    headers: { Authorization: `Bearer ${idToken}` },
  }));
}

// --- 充值协调：多个 AI 请求同时遇到余额不足时只弹出一次充值窗口 ---
let pending: Promise<boolean> | null = null;
let finish: ((paid: boolean) => void) | null = null;

/** 打开充值窗口并等待结果；已支付 resolve(true)，取消/失败 resolve(false)。 */
export function waitForTopUp(): Promise<boolean> {
  if (pending) return pending;
  pending = new Promise<boolean>((resolve) => {
    finish = (paid: boolean) => {
      finish = null;
      pending = null;
      resolve(paid);
    };
    window.dispatchEvent(new CustomEvent(TOPUP_REQUIRED_EVENT));
  });
  return pending;
}

/** 由充值弹窗在支付成功或关闭时调用。 */
export function settleTopUp(paid: boolean): void {
  finish?.(paid);
}

/** 主动打开充值窗口（例如仪表盘的「额度充值」按钮），不产生等待中的请求。 */
export function openTopUp(): void {
  window.dispatchEvent(new CustomEvent(TOPUP_REQUIRED_EVENT));
}
