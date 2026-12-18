import path from 'path';
import { defineConfig, loadEnv, type Plugin } from 'vite';
import react from '@vitejs/plugin-react';
import aiProxy from './api/ai-proxy';
import tokenpay from './api/tokenpay';
import tokendanceKey from './api/tokendance-key';

// 让 `npm run dev` 直接复用 /api 下的 Vercel Edge 函数，
// 无需安装 vercel CLI 即可在本地联调 TokenDance 与 TokenPay。
function localApiPlugin(): Plugin {
  const handlers: Record<string, (request: Request) => Promise<Response>> = {
    '/api/ai-proxy': aiProxy,
    '/api/tokenpay': tokenpay,
    '/api/tokendance-key': tokendanceKey,
  };

  return {
    name: 'local-api-functions',
    configureServer(server) {
      server.middlewares.use(async (req, res, next) => {
        const url = req.url || '';
        const handler = handlers[url.split('?')[0]];
        if (!handler) return next();

        try {
          const chunks: Buffer[] = [];
          for await (const chunk of req) chunks.push(Buffer.from(chunk));
          const method = req.method || 'GET';
          const origin = `http://${req.headers.host || '127.0.0.1:3000'}`;
          const request = new Request(new URL(url, origin), {
            method,
            headers: req.headers as HeadersInit,
            body: method === 'GET' || method === 'HEAD' ? undefined : Buffer.concat(chunks),
          });

          const response = await handler(request);
          res.statusCode = response.status;
          response.headers.forEach((value, key) => res.setHeader(key, value));
          res.end(Buffer.from(await response.arrayBuffer()));
        } catch (error) {
          console.error('Local API error:', error);
          res.statusCode = 500;
          res.setHeader('Content-Type', 'application/json; charset=utf-8');
          res.end(JSON.stringify({ code: 'local_api_error', error: '本地 API 处理失败' }));
        }
      });
    },
  };
}

const CLIENT_ENV_KEYS = [
  'VITE_USE_MOCK',
  'VITE_FIREBASE_API_KEY',
  'VITE_FIREBASE_AUTH_DOMAIN',
  'VITE_FIREBASE_PROJECT_ID',
  'VITE_FIREBASE_STORAGE_BUCKET',
  'VITE_FIREBASE_MESSAGING_SENDER_ID',
  'VITE_FIREBASE_APP_ID',
];

export default defineConfig(({ mode }) => {
    const env = loadEnv(mode, '.', '');

    // 服务端专用：只在本地 dev 中间件 / Node 进程内可用，绝不会注入前端代码。
    for (const key of ['TOKENDANCE_API_KEY', 'TOKENDANCE_MODEL', 'TOKENDANCE_APP_URL']) {
      if (env[key]) process.env[key] = env[key];
    }

    return {
      server: {
        port: 3000,
        host: '0.0.0.0',
      },
      plugins: [react(), localApiPlugin()],
      // 只暴露非敏感的前端开关；API Key 不参与 define。
      define: Object.fromEntries(
        CLIENT_ENV_KEYS.map((key) => [`process.env.${key}`, JSON.stringify(env[key] ?? null)])
      ),
      resolve: {
        alias: {
          '@': path.resolve(__dirname, '.'),
        }
      }
    };
});
