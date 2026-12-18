import React, { useCallback, useEffect, useRef, useState } from 'react';
import QRCode from 'qrcode';
import {
  createTopUpSession,
  getBalance,
  getTopUpStatus,
  PaymentSession,
  settleTopUp,
  TOPUP_REQUIRED_EVENT,
} from '../services/tokenPayService';

const QUICK_AMOUNTS = [10, 50, 100];
const POLL_INTERVAL_MS = 3000; // 文档建议每 3 秒查询一次

const isMobile = () =>
  typeof navigator !== 'undefined' && /Android|iPhone|iPad|iPod|Mobile/i.test(navigator.userAgent);

type Phase = 'input' | 'creating' | 'paying' | 'done';

/**
 * TokenPay 充值弹窗。
 * 由服务层在收到 TokenDance-Recovery-Action: top_up_balance 时通过事件唤起；
 * 支付成功后 settleTopUp(true)，原模型请求会自动重试。
 * https://tokendance.space/docs/agent-payment.md
 */
export const TopUpModal: React.FC = () => {
  const [open, setOpen] = useState(false);
  const [phase, setPhase] = useState<Phase>('input');
  const [amount, setAmount] = useState('10');
  const [session, setSession] = useState<PaymentSession | null>(null);
  const [qrDataUrl, setQrDataUrl] = useState('');
  const [balanceYuan, setBalanceYuan] = useState<string | null>(null);
  const [message, setMessage] = useState('');
  const [paid, setPaid] = useState(false);
  const settledRef = useRef(false);

  const reset = useCallback(() => {
    setOpen(false);
    setPhase('input');
    setSession(null);
    setQrDataUrl('');
    setMessage('');
    setPaid(false);
    setBalanceYuan(null);
  }, []);

  const close = useCallback(() => {
    if (!settledRef.current) settleTopUp(false);
    settledRef.current = true;
    reset();
  }, [reset]);

  useEffect(() => {
    const onRequired = () => {
      settledRef.current = false;
      setOpen(true);
      setPhase('input');
      setSession(null);
      setQrDataUrl('');
      setMessage('');
      setPaid(false);
      getBalance()
        .then((b) => setBalanceYuan((b.balance / 1_000_000).toFixed(2)))
        .catch(() => setBalanceYuan(null));
    };
    window.addEventListener(TOPUP_REQUIRED_EVENT, onRequired);
    return () => window.removeEventListener(TOPUP_REQUIRED_EVENT, onRequired);
  }, []);

  // PC 端把 payment_url 渲染成二维码；移动端不展示该内容。
  useEffect(() => {
    if (!session || isMobile()) return;
    let cancelled = false;
    QRCode.toDataURL(session.payment_url, { width: 220, margin: 1, errorCorrectionLevel: 'M' })
      .then((url) => { if (!cancelled) setQrDataUrl(url); })
      .catch(() => { if (!cancelled) setMessage('二维码生成失败，请刷新后重试。'); });
    return () => { cancelled = true; };
  }, [session]);

  // 只有 status_url 返回 paid 才算支付成功；唤起支付宝 / 用户返回页面都不算。
  useEffect(() => {
    if (phase !== 'paying' || !session || paid) return;
    let stopped = false;
    const poll = async () => {
      if (stopped) return;
      if (session.expired_at && Date.now() / 1000 >= session.expired_at) {
        setMessage('支付会话已过期，请重新创建充值会话。');
        return;
      }
      try {
        const result = await getTopUpStatus(session.status_url);
        if (stopped) return;
        if (result.status === 'paid') {
          setPaid(true);
          setPhase('done');
          settledRef.current = true;
          settleTopUp(true); // 触发原模型请求重试
        } else if (['failed', 'closed', 'refunded'].includes(result.status)) {
          // 终态：停止轮询，避免每 3 秒重复刷同一条提示。
          stopped = true;
          window.clearInterval(timer);
          setMessage('本次支付未完成，请重新创建充值会话。');
        }
      } catch {
        // 单次查询失败不终止轮询，等待下一次 3 秒后重试
      }
    };
    const timer = window.setInterval(poll, POLL_INTERVAL_MS);
    poll();
    return () => { stopped = true; window.clearInterval(timer); };
  }, [phase, session, paid]);

  const startTopUp = async () => {
    const value = Number(amount);
    if (!Number.isInteger(value) || value < 1 || value > 100000) {
      setMessage('请输入 1 ~ 100000 元之间的整数金额。');
      return;
    }
    setMessage('');
    setPhase('creating');
    try {
      const created = await createTopUpSession(value);
      setSession(created);
      setPhase('paying');
    } catch (error: any) {
      setMessage(error?.message || '创建充值会话失败，请稍后重试。');
      setPhase('input');
    }
  };

  if (!open) return null;

  return (
    <div className="fixed inset-0 z-50 flex items-center justify-center bg-slate-900/50 px-4">
      <div className="w-full max-w-md rounded-2xl bg-white p-6 shadow-2xl">
        <div className="flex items-start justify-between">
          <div>
            <h2 className="text-lg font-bold text-slate-900">TokenPay 充值</h2>
            <p className="mt-1 text-xs text-slate-500">
              AI 调用额度不足，充值到账后会自动重试刚才的请求。
            </p>
          </div>
          <button onClick={close} className="text-slate-400 hover:text-slate-700" aria-label="关闭">
            ✕
          </button>
        </div>

        {balanceYuan !== null && (
          <div className="mt-4 rounded-lg bg-slate-50 px-3 py-2 text-sm text-slate-600">
            当前账户剩余额度：<span className="font-semibold text-slate-900">¥{balanceYuan}</span>
          </div>
        )}

        {phase === 'done' ? (
          <div className="mt-6 text-center">
            <div className="text-3xl">✅</div>
            <p className="mt-2 font-semibold text-slate-900">充值已到账</p>
            <p className="mt-1 text-sm text-slate-500">正在自动重试刚才的 AI 请求…</p>
            <button
              onClick={close}
              className="mt-5 w-full rounded-lg bg-primary-600 py-2.5 text-sm font-medium text-white hover:bg-primary-700"
            >
              完成
            </button>
          </div>
        ) : phase === 'paying' && session ? (
          <div className="mt-5">
            <p className="text-center text-sm text-slate-600">
              本次充值金额 <span className="font-bold text-slate-900">¥{session.amount}</span>
            </p>

            {isMobile() ? (
              <div className="mt-4 text-center">
                {session.alipay_url ? (
                  <a
                    href={session.alipay_url}
                    className="inline-block w-full rounded-lg bg-[#1677ff] py-2.5 text-sm font-medium text-white"
                  >
                    支付宝支付
                  </a>
                ) : (
                  <p className="text-sm text-amber-600">
                    暂不支持移动端发起，请改用 PC 端扫码或稍后重试。
                  </p>
                )}
                <p className="mt-3 text-xs text-slate-500">
                  请在支付宝中完成付款；返回本页不代表支付成功，我们会继续查询到账结果。
                </p>
              </div>
            ) : (
              <div className="mt-4 flex flex-col items-center">
                {qrDataUrl ? (
                  <img src={qrDataUrl} alt="支付二维码" className="h-[220px] w-[220px] rounded-lg border border-slate-200" />
                ) : (
                  <div className="flex h-[220px] w-[220px] items-center justify-center rounded-lg bg-slate-50 text-sm text-slate-400">
                    二维码生成中…
                  </div>
                )}
                <p className="mt-3 text-xs text-slate-500">请使用微信或支付宝扫码支付</p>
              </div>
            )}

            <p className="mt-4 text-center text-xs text-slate-400">等待支付结果…（每 3 秒自动查询）</p>
            {message && <p className="mt-2 text-center text-sm text-amber-600">{message}</p>}
            <button
              onClick={() => { setSession(null); setQrDataUrl(''); setMessage(''); setPhase('input'); }}
              className="mt-4 w-full rounded-lg border border-slate-200 py-2 text-sm text-slate-600 hover:bg-slate-50"
            >
              重新创建充值会话
            </button>
          </div>
        ) : (
          <div className="mt-5">
            <label htmlFor="topup-amount" className="text-sm font-medium text-slate-700">
              充值金额（元，整数）
            </label>
            <input
              id="topup-amount"
              type="number"
              min={1}
              max={100000}
              step={1}
              value={amount}
              onChange={(e) => setAmount(e.target.value)}
              className="mt-2 w-full rounded-lg border border-slate-300 px-3 py-2 text-slate-900 outline-none focus:border-primary-500"
            />
            <div className="mt-3 flex gap-2">
              {QUICK_AMOUNTS.map((v) => (
                <button
                  key={v}
                  onClick={() => setAmount(String(v))}
                  className="flex-1 rounded-lg border border-slate-200 py-1.5 text-sm text-slate-600 hover:bg-slate-50"
                >
                  ¥{v}
                </button>
              ))}
            </div>
            {message && <p className="mt-3 text-sm text-red-600">{message}</p>}
            <button
              onClick={startTopUp}
              disabled={phase === 'creating'}
              className="mt-5 w-full rounded-lg bg-primary-600 py-2.5 text-sm font-medium text-white hover:bg-primary-700 disabled:opacity-60"
            >
              {phase === 'creating' ? '创建中…' : `确认充值 ¥${amount || 0}`}
            </button>
            <p className="mt-3 text-center text-xs text-slate-400">
              金额需经你确认后才会创建支付会话，付款由你在支付渠道完成。
            </p>
          </div>
        )}
      </div>
    </div>
  );
};
