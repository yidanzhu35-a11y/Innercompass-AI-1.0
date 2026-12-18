// TokenDance / TokenPay 接入自检（不产生模型调用费用，除非显式加 --call）
// 用法：node scripts/verify-tokenpay.mjs [--call]
//   --call  额外发起一次最小模型调用，会产生极小额费用，仅在显式指定时执行。
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const envPath = path.join(root, '.env.local');
const LOCAL_BASE = process.env.VERIFY_BASE_URL || 'http://127.0.0.1:3000';
const PORTAL = 'https://tokendance.space/portal/api/v1';
const GATEWAY = 'https://tokendance.space/gateway/v1';

let failures = 0;
const ok = (msg) => console.log(`  ✅ ${msg}`);
const bad = (msg) => { failures++; console.log(`  ❌ ${msg}`); };

function readEnv() {
  if (!fs.existsSync(envPath)) return null;
  const result = {};
  for (const line of fs.readFileSync(envPath, 'utf8').split(/\r?\n/)) {
    const m = line.match(/^([A-Z_][A-Z0-9_]*)=(.*)$/);
    if (m) result[m[1]] = m[2].trim();
  }
  return result;
}

async function main() {
  console.log('\nTokenDance / TokenPay 接入自检\n');

  console.log('1) 本地配置');
  const env = readEnv();
  if (!env) { bad('缺少 .env.local，请先复制 .env.example'); }
  const key = env?.TOKENDANCE_API_KEY;
  const model = env?.TOKENDANCE_MODEL || 'deepseek-flash-latest';
  if (key) ok(`TOKENDANCE_API_KEY 已配置（长度 ${key.length}，值不显示）`);
  else if (env) bad('TOKENDANCE_API_KEY 为空，请填入 https://tokendance.space/keys 创建的密钥');
  ok(`模型：${model}`);
  if (env?.VITE_USE_MOCK === 'true') bad('VITE_USE_MOCK=true 时前端走模拟数据，不会调用真实网关');

  if (!key) {
    console.log(`\n密钥未配置，后续在线检查跳过。共 ${failures} 项失败。\n`);
    process.exit(1);
  }

  const auth = { Authorization: `Bearer ${key}` };

  console.log('2) 密钥与余额（开放平台 API）');
  const keyRes = await fetch(`${PORTAL}/key`, { headers: auth });
  if (keyRes.ok) {
    const info = await keyRes.json();
    ok(`密钥有效：名称 ${info.name ?? '-'}，RPM ${info.effective_rpm ?? '-'}，额度上限 ${info.quota_limit ?? '未设置'}`);
  } else {
    bad(`密钥无效（HTTP ${keyRes.status}），请检查或重新授权`);
  }
  const balanceRes = await fetch(`${PORTAL}/user/balance`, { headers: auth });
  if (balanceRes.ok) {
    const b = (await balanceRes.json()).balance ?? {};
    ok(`余额 ¥${(b.balance ?? 0) / 1_000_000}，累计消耗 ¥${(b.credits_used ?? 0) / 1_000_000}`);
  } else {
    bad(`余额查询失败（HTTP ${balanceRes.status}）`);
  }

  console.log('3) 模型与协议（实时目录）');
  const modelsRes = await fetch(`${GATEWAY}/models`);
  if (modelsRes.ok) {
    const catalog = await modelsRes.json();
    const target = (catalog.data ?? []).find((m) => m.id === model);
    if (target && (target.supported_protocols ?? []).includes('openai:chat-completions')) {
      ok(`${model} 支持 openai:chat-completions`);
    } else {
      bad(`${model} 不在实时目录或不支持 openai:chat-completions，请更换 TOKENDANCE_MODEL`);
    }
  } else {
    bad(`模型目录获取失败（HTTP ${modelsRes.status}）`);
  }

  console.log('4) 本地服务端点（需先 npm run dev）');
  try {
    const local = await fetch(`${LOCAL_BASE}/api/tokenpay?action=balance`);
    if (local.ok) ok('/api/tokenpay 余额代理正常');
    else bad(`/api/tokenpay 返回 HTTP ${local.status}：${(await local.text()).slice(0, 160)}`);
  } catch {
    console.log('  ⚠️  本地 dev server 未启动，跳过端点检查（npm run dev 后再运行本脚本）');
  }

  if (process.argv.includes('--call')) {
    console.log('5) 最小模型调用（会产生极小额费用）');
    const res = await fetch(`${LOCAL_BASE}/api/ai-proxy`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ prompt: '只回复两个字：收到' }),
    });
    const data = await res.json().catch(() => ({}));
    if (res.ok && data.content) ok(`模型返回：${data.content.slice(0, 40)}`);
    else bad(`模型调用失败（HTTP ${res.status}）：${JSON.stringify(data)}`);
  }

  console.log(`\n结果：${failures === 0 ? '全部通过 ✅' : `${failures} 项失败 ❌`}\n`);
  process.exit(failures === 0 ? 0 : 1);
}

main().catch((error) => {
  console.error('自检脚本异常:', error.message);
  process.exit(1);
});
