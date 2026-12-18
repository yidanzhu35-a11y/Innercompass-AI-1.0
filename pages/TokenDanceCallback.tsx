import React, { useEffect, useState } from 'react';
import { completeTokenDanceAuth } from '../services/tokenDanceAuth';

interface CallbackProps {
  onDone: () => void;
}

/**
 * TokenDance OAuth 回调页：换取用户 Key 并提交服务端加密保存。
 * 路径由 App 路由识别（/tokendance/callback）。
 */
export const TokenDanceCallback: React.FC<CallbackProps> = ({ onDone }) => {
  const [status, setStatus] = useState<'processing' | 'error'>('processing');
  const [message, setMessage] = useState('正在完成授权…');

  useEffect(() => {
    let cancelled = false;
    (async () => {
      try {
        await completeTokenDanceAuth();
        if (!cancelled) onDone();
      } catch (error: any) {
        if (!cancelled) {
          setStatus('error');
          setMessage(error?.message || '授权失败，请重试。');
        }
      }
    })();
    return () => { cancelled = true; };
  }, [onDone]);

  return (
    <div className="min-h-screen flex items-center justify-center bg-slate-50 px-4">
      <div className="w-full max-w-md bg-white rounded-2xl shadow-lg p-8 text-center">
        {status === 'processing' ? (
          <>
            <div className="text-3xl mb-3">🔗</div>
            <h2 className="text-xl font-bold text-slate-800">正在连接 TokenDance…</h2>
            <p className="mt-2 text-sm text-slate-500">{message}</p>
          </>
        ) : (
          <>
            <div className="text-3xl mb-3">⚠️</div>
            <h2 className="text-xl font-bold text-slate-800">授权未完成</h2>
            <p className="mt-2 text-sm text-red-600">{message}</p>
            <button
              onClick={onDone}
              className="mt-6 w-full rounded-lg bg-primary-600 py-2.5 text-sm font-medium text-white hover:bg-primary-700"
            >
              返回
            </button>
          </>
        )}
      </div>
    </div>
  );
};
