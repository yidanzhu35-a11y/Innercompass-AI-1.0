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

| 变量 | 位置 | 说明 |
| --- | --- | --- |
| `TOKENDANCE_API_KEY` | 仅服务端 / 部署 Secret | 词元跳动 API Key，**不要**加 `VITE_` 前缀 |
| `TOKENDANCE_MODEL` | 仅服务端 | 模型 ID，默认 `deepseek-flash-latest`，需支持 `openai:chat-completions` |
| `TOKENDANCE_APP_URL` | 仅服务端，可选 | 应用归因，作为 `X-App-URL` 请求头发送 |
| `VITE_USE_MOCK` | 前端，可选 | `true` 时使用模拟数据 |

实时模型目录：`curl https://tokendance.space/gateway/v1/models`（无需鉴权），
请以 `supported_protocols` 为准选择模型。

## 架构

```
浏览器 (services/geminiService.ts, services/tokenPayService.ts, components/TopUpModal.tsx)
   │  /api/ai-proxy        /api/tokenpay
   ▼  Vercel Edge Functions（密钥只在服务端）
api/ai-proxy.js ── OpenAI SDK ──► https://tokendance.space/gateway/v1/chat/completions
api/tokenpay.js ── fetch ───────► https://tokendance.space/portal/api/v1/payment/sessions
                              └─► /portal/api/v1/user/balance
```

- 保留项目原有的 OpenAI SDK，仅替换 base URL、API Key 和模型 ID。
- 模型由服务端决定，前端无法指定模型，避免被调用方抬高费用。
- `TokenDance-Recovery-Action` 响应头按文档处理：`top_up_balance` → 充值；
  `reauthorize_api_key` → 提示重新授权；`api_key_quota` → 提示等待额度重置。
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

## 部署（Vercel）

在项目 Environment Variables 中配置 `TOKENDANCE_API_KEY`（必填）、`TOKENDANCE_MODEL`、
`TOKENDANCE_APP_URL`（可选），然后正常部署即可；`api/` 下两个文件会自动作为 Edge Functions。

> 不要把 API Key 写进源码、前端代码、日志或 URL；不要提交 `.env.local`。
> 建议为不同环境创建不同的 Key，并设置额度上限和过期时间。

## 参考文档

- 快速开始：https://tokendance.space/docs/quickstart.md
- 用 AI 接入：https://tokendance.space/docs/ai-integration.md
- 多协议支持：https://tokendance.space/docs/multi-protocol.md
- OpenAI Chat Completions：https://tokendance.space/docs/protocol-openai-chat-completions.md
- API 密钥 / OAuth 授权：https://tokendance.space/docs/api-keys.md 、 https://tokendance.space/docs/api-key-oauth.md
- Agent 支付：https://tokendance.space/docs/agent-payment.md
- 应用归因：https://tokendance.space/docs/app-attribution.md
