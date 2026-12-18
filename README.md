<div align="center">
<img width="1200" height="475" alt="GHBanner" src="https://github.com/user-attachments/assets/0aa67016-6eaf-458a-adb2-6e31a0763ed6" />
</div>

# InnerCompass AI · 接入词元跳动（TokenDance / TokenPay）

一个自我探索教练应用，AI 能力通过 **词元跳动** 网关调用，并内置 **TokenPay** 充值流程：
额度不足时提示用户充值，到账后自动重试原请求。

在线应用（AI Studio）：https://ai.studio/apps/drive/1BMvi7sBJ-eQ0PNX3jo6ZZmQDCPpljblS

## 本地运行

**前置条件：** Node.js

```bash
npm install
cp .env.example .env.local   # 填入 TOKENDANCE_API_KEY
npm run dev                  # http://localhost:3000
```

API Key 在 https://tokendance.space/keys 创建（只显示一次，请保存好）。
`npm run dev` 会由 Vite 中间件直接复用 `api/` 下的 Edge 函数，不需要额外启动 `vercel dev`。
没有密钥时可设置 `VITE_USE_MOCK=true` 使用模拟数据。

配置后用自检脚本确认接入状态（**默认不发起模型调用，不产生费用**）：

```bash
npm run verify:tokenpay          # 检查密钥、余额、模型协议、本地端点
node scripts/verify-tokenpay.mjs --call   # 额外做一次最小模型调用，会产生极小额费用
```

## 环境变量

### 服务端（不加 `VITE_` 前缀，不进入前端包）

| 变量 | 说明 |
| --- | --- |
| `FIREBASE_SERVICE_ACCOUNT_JSON` | Firebase 服务账号整段 JSON，用于服务端校验用户 ID Token、读写 Firestore。控制台 → 项目设置 → 服务账号 → 生成新密钥 |
| `KEY_ENCRYPTION_SECRET` | 加密保存用户 TokenDance Key 的对称密钥，一串足够长的随机字符串；遗失会导致已存密钥无法解密 |
| `TOKENDANCE_MODEL` | 模型 ID，默认 `deepseek-flash-latest`，需支持 `openai:chat-completions` |
| `TOKENDANCE_APP_URL` | 可选，应用归因，作为 `X-App-URL` 请求头发送 |
| `TOKENDANCE_API_KEY` | 仅「主账户代付兜底」时才需要；OAuth 各付各模式下可不填 |

### 前端（加 `VITE_` 前缀，构建时注入）

| 变量 | 说明 |
| --- | --- |
| `VITE_USE_MOCK` | 可选，`true` 时使用模拟数据 |
| `VITE_TOKENDANCE_CALLBACK_URL` | 可选，OAuth 回调地址，默认 `<站点域名>/tokendance/callback` |
| `VITE_TOKENDANCE_APP_URL` | 可选，授权携带的应用归因地址 |

实时模型目录：`curl https://tokendance.space/gateway/v1/models`（无需鉴权），
请以 `supported_protocols` 为准选择模型。

## 计费模式：OAuth 各付各

每个终端用户登录自己的 TokenDance 账号并授权后，服务端按其 Firebase `uid`
**加密保存该用户本人的 TokenDance Key**；后续 AI 调用、余额查询、充值都用这把 Key，
**扣用户自己账户的余额**，不共用开发者主账户。

流程：
1. 用户在仪表盘点「连接 TokenDance 账号」→ 跳转 TokenDance PKCE 授权页；
2. 回调页 `/tokendance/callback` 用授权码换取用户 Key，提交 `/api/tokendance-key` 加密保存；
3. `/api/ai-proxy`、`/api/tokenpay` 校验 Firebase ID Token，按 `uid` 取本人 Key 调网关；
4. Key 失效（`reauthorize_api_key`）或未授权（`not_authorized`）时，前端引导重新连接。

> 安全约束：用户 Key 只存服务端（Firestore `tokendance_keys` 集合，加密密文），
> 不写入 localStorage / sessionStorage / Cookie / URL / 日志；该集合前端禁止直连，
> 规则见 `firestore.rules`。

## 架构

```
浏览器 (services/geminiService.ts, tokenPayService.ts, tokenDanceAuth.ts)
   │  附带 Firebase ID Token：/api/ai-proxy  /api/tokenpay  /api/tokendance-key
   ▼  Vercel Functions（密钥只在服务端）
api/ai-proxy.js ── 按 uid 取本人 Key ──► https://tokendance.space/gateway/v1/chat/completions
api/tokenpay.js ── 按 uid 取本人 Key ──► /portal/api/v1/payment/sessions · /user/balance
api/tokendance-key.js ── Admin SDK ──► Firestore: tokendance_keys/{uid}（加密密文）
```

- 模型由服务端做白名单校验，前端无法越权指定未知高价模型。
- `TokenDance-Recovery-Action` 响应头按文档处理：`top_up_balance` → 充值；
  `reauthorize_api_key` → 重新授权；`api_key_quota` → 等待额度重置或重新授权。
- 429 按[限流文档](https://tokendance.space/docs/rate-limits.md)做指数退避重试（最多 3 次，
  尊重 `Retry-After`）；余额/密钥类错误不重试，避免重复计费。

## TokenPay 充值流程

1. AI 调用返回额度不足（402 / `needsTopUp`）→ 弹出充值窗口，显示当前余额；
   也可在仪表盘点「额度充值」主动查看余额并充值；
2. 用户**确认金额**（1 ~ 100000 元的整数）后，才创建充值会话；
3. PC 端把 `payment_url` 渲染成二维码供微信/支付宝扫码；移动端只显示「支付宝支付」按钮，
   点击后打开 `alipay_url`（不展示 `payment_url`，不自动跳转）；
4. 每 3 秒用创建响应中的完整 `status_url` 查询，直到 `paid` 或会话过期；
   唤起支付宝、用户返回页面都**不代表支付成功**；
5. `paid` 后自动重试原 AI 请求。`failed` / `closed` / `refunded` 会提示并可重新创建会话。
   充值进入的是该用户自己的 TokenDance 账户。

## 部署（Vercel）

1. 在 Environment Variables 配置 `FIREBASE_SERVICE_ACCOUNT_JSON`、`KEY_ENCRYPTION_SECRET`（必填），
   以及 `TOKENDANCE_MODEL`、`TOKENDANCE_APP_URL`（可选）；
2. 把 `firestore.rules` 部署到 Firebase 控制台（或 `firebase deploy --only firestore:rules`）；
3. 确认 OAuth 回调地址与线上域名一致（默认 `/tokendance/callback`）；
4. 正常部署，`api/` 下文件自动作为服务端函数。

> 不要把任何 API Key 写进源码、前端代码、日志或 URL；不要提交 `.env.local`。
> `KEY_ENCRYPTION_SECRET` 更换后，旧密文将无法解密，需用户重新授权。

## 参考文档

- 快速开始：https://tokendance.space/docs/quickstart.md
- 用 AI 接入：https://tokendance.space/docs/ai-integration.md
- 多协议支持：https://tokendance.space/docs/multi-protocol.md
- OpenAI Chat Completions：https://tokendance.space/docs/protocol-openai-chat-completions.md
- API 密钥 / OAuth 授权：https://tokendance.space/docs/api-keys.md 、 https://tokendance.space/docs/api-key-oauth.md
- Agent 支付：https://tokendance.space/docs/agent-payment.md
- 应用归因：https://tokendance.space/docs/app-attribution.md
