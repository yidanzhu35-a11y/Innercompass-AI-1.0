import { Message, Topic } from "../types";
import { mockGenerateCoachResponse, mockGenerateTopicSummary } from "./mockService";
import { waitForTopUp } from "./tokenPayService";
import { auth } from "../firebase/config";

// 服务端代理：/api/ai-proxy → TokenDance；/api/tokenpay → 充值会话与状态查询
const API_PROXY_URL = '/api/ai-proxy';

// 本地无密钥时可用 VITE_USE_MOCK=true 走模拟数据；默认走真实网关
const USE_MOCK = process.env.VITE_USE_MOCK === 'true';

const FALLBACK_COACH = "AI 教练正在思考中，请稍后... 如果长时间无响应，请检查网络连接。";
const FALLBACK_SUMMARY = "生成总结失败。";
const FALLBACK_REPORT = "无法生成整体报告。";

// 用户能自己处理的错误直接展示服务端提示，不要吞成「网络问题」。
const ACTIONABLE_CODES = new Set([
  'missing_api_key',
  'key_invalid',
  'key_quota',
  'rate_limited',
  'invalid_request',
  'method_not_allowed',
  'not_authorized',
  'unauthorized',
]);

class ProxyError extends Error {
  constructor(message: string, readonly code?: string, readonly needsReauth?: boolean) {
    super(message);
    this.name = 'ProxyError';
  }
}

const actionableMessage = (error: unknown): string | null => {
  if (error instanceof ProxyError && error.code && ACTIONABLE_CODES.has(error.code)) {
    return error.message;
  }
  return null;
};

/** 读取当前登录用户的 Firebase ID Token，随请求发给服务端识别身份。 */
async function getIdToken(): Promise<string> {
  const current = auth.currentUser;
  if (!current) throw new ProxyError('尚未登录，请先登录。', 'unauthorized');
  return current.getIdToken();
}

/**
 * 调用服务端 AI 代理。
 * 遇到 TokenDance-Recovery-Action: top_up_balance 时打开 TokenPay 充值弹窗，
 * 支付到账（status=paid）后自动重试原请求一次。
 */
const callProxy = async (prompt: string, canRetry = true): Promise<string> => {
  const idToken = await getIdToken();
  const response = await fetch(API_PROXY_URL, {
    method: 'POST',
    headers: {
      'Content-Type': 'application/json',
      Authorization: `Bearer ${idToken}`,
    },
    body: JSON.stringify({ prompt, idToken }),
  });

  const data = await response.json().catch(() => ({}));

  if (data.needsTopUp || data.recoveryAction === 'top_up_balance') {
    if (!canRetry) throw new ProxyError(data.error || '账户额度不足。', 'insufficient_balance');
    const paid = await waitForTopUp();
    if (!paid) throw new ProxyError('已取消充值，账户额度不足，请充值后再试。', 'insufficient_balance');
    return callProxy(prompt, false);
  }

  if (data.needsReauth || data.code === 'not_authorized' || data.code === 'key_invalid') {
    throw new ProxyError(data.error || '需要重新连接 TokenDance 账号。', data.code, true);
  }

  if (!response.ok || data.error) {
    throw new ProxyError(
      data.error || `API request failed with status ${response.status}`,
      data.code
    );
  }
  return data.content || '';
};

export const generateCoachResponse = async (
  topic: Topic,
  history: Message[],
  userContext: string
): Promise<string> => {
  if (USE_MOCK) {
    try {
      return await mockGenerateCoachResponse();
    } catch (error) {
      console.error("Mock service error:", error);
      return FALLBACK_COACH;
    }
  }

  try {
    const conversationStr = history.map(m => `${m.role.toUpperCase()}: ${m.content}`).join('\n');

    const prompt = `
    You are an empathetic, insightful, and professional Life Coach. 
    The user is currently working on a self-discovery module.
    
    Current Topic: "${topic.title}"
    Main Question: "${topic.mainPrompt}"
    
    The user has been provided with a list of reflecting questions to guide their thinking.
    
    User Context/Background: ${userContext}
    
    Recent Conversation History:
    ${conversationStr}
    
    YOUR GOAL:
    1. Acknowledge the user's latest input with empathy.
    2. Identify key patterns, emotions, or strengths in what they said.
    3. Ask ONE or TWO powerful, probing follow-up questions to help them dig deeper into the current topic. 
    4. Do NOT simply repeat their answer. Synthesize it.
    5. Keep the tone warm, encouraging, but professional.

    FORMATTING REQUIREMENTS:
    - **Structure is key.** Use clear paragraphs.
    - **Use Number Emojis (1️⃣, 2️⃣, 3️⃣)** when listing distinct points or insights.
    - **Use Bullet Points (•)** for sub-details to make it easy to scan.
    - **Use Bold Text** to highlight key keywords or emotional shifts.
    - Avoid long walls of text.
    
    Reply in Chinese (Simplified).
    `;

    const content = await callProxy(prompt);
    return content || "抱歉，我暂时无法连接到思维网络，请稍后再试。";
  } catch (error: any) {
    console.error("Error generating coach response:", error);
    const actionable = actionableMessage(error);
    if (actionable) return actionable;
    if (error?.message?.includes('取消充值')) return error.message;
    if (error?.message?.includes('网络')) return error.message;
    return FALLBACK_COACH;
  }
};

export const generateTopicSummary = async (
  topic: Topic,
  messages: Message[],
  userSummary: string
): Promise<string> => {
  if (USE_MOCK) {
    try {
      return await mockGenerateTopicSummary();
    } catch (error) {
      console.error("Mock service error:", error);
      return FALLBACK_SUMMARY;
    }
  }

  try {
    const conversationStr = messages.map(m => `${m.role.toUpperCase()}: ${m.content}`).join('\n');

    const prompt = `
    You are an expert Life Coach. The user has completed a reflection session on the topic: "${topic.title}".
    
    Session Transcript:
    ${conversationStr}
    
    User's Own Summary:
    "${userSummary}"
    
    TASK:
    Write a concise but profound summary (in Chinese) of the user's insights for this topic.
    1. Highlight the core discovery they made.
    2. Point out a "blind spot" or a "hidden potential" they might have missed based on their answers.
    3. Connect this insight to their broader self-discovery journey (Values/Talents/Passions).
    
    FORMATTING REQUIREMENTS:
    - Use **Number Emojis (1️⃣, 2️⃣, 3️⃣)** to clearly separate the main insight points.
    - Use **Bullet Points** for details.
    - Use **Bold** for emphasis.
    - Make it look like a professional, structured insight report.
    `;

    const content = await callProxy(prompt);
    return content || "无法生成总结。";
  } catch (error) {
    console.error("Error generating summary:", error);
    return actionableMessage(error) ?? FALLBACK_SUMMARY;
  }
};

export const generateHolisticReport = async (
  allData: Record<string, { userSummary: string, aiSummary: string, topicTitle: string, moduleTitle: string }>
): Promise<string> => {
  try {
    const dataStr = JSON.stringify(allData, null, 2);

    const prompt = `
    You are a master architect of human potential. The user has completed several self-discovery modules.
    
    Here is the data from their completed sessions (Values, Talents, Passions):
    ${dataStr}
    
    TASK:
    Generate a comprehensive "Self-Discovery Report" in Chinese.
    
    Structure:
    1. **核心价值观 (Core Values)**: Synthesize their value drivers.
    2. **天赋原力 (Native Superpowers)**: Identify their natural talents and flow states.
    3. **热情罗盘 (Passion Compass)**: Summarize what gives them energy.
    4. **整合建议 (Integration)**: How can they combine their Values, Talents, and Passions to live a more fulfilling life? Provide actionable advice.
    
    FORMATTING REQUIREMENTS:
    - Use **Number Emojis (1️⃣, 2️⃣, 3️⃣)** for main sections or list items.
    - Use **Bullet Points** for lists.
    - Use **Bold** for emphasis.
    - Ensure high readability with clear spacing.
    `;

    const content = await callProxy(prompt);
    return content || "报告生成中...";
  } catch (error) {
    console.error(error);
    return actionableMessage(error) ?? FALLBACK_REPORT;
  }
};
