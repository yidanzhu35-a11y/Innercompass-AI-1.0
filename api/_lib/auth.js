// 服务端公共工具：Firebase Admin 初始化、ID Token 校验、密钥加解密。
// 仅在 Vercel 函数 / 本地 Node 中间件内使用，绝不进入前端包。
import admin from 'firebase-admin';

// ---- Firebase Admin 初始化 ----
// 优先使用环境变量中的服务账号（Vercel Secret：FIREBASE_SERVICE_ACCOUNT_JSON）；
// 未配置时尝试 GOOGLE_APPLICATION_CREDENTIALS 指向的 JSON 文件（本地调试）。
let cachedApp = null;

function getApp() {
  if (cachedApp) return cachedApp;

  const raw = process.env.FIREBASE_SERVICE_ACCOUNT_JSON;
  if (raw) {
    let serviceAccount;
    try {
      serviceAccount = JSON.parse(raw);
    } catch {
      throw new Error('FIREBASE_SERVICE_ACCOUNT_JSON 不是合法的 JSON。');
    }
    cachedApp = admin.initializeApp({ credential: admin.credential.cert(serviceAccount) });
  } else {
    // 本地 / 已挂载默认凭据的环境，走 ADC。
    cachedApp = admin.initializeApp();
  }
  return cachedApp;
}

/**
 * 校验请求携带的 Firebase ID Token，返回解析出的 uid。
 * 从 Authorization: Bearer <idToken> 或 body.idToken 中读取。
 * 校验失败抛出带 httpStatus 的 Error。
 */
export async function verifyIdToken(request, body) {
  const authHeader = request.headers.get('authorization') || '';
  const bearer = authHeader.startsWith('Bearer ') ? authHeader.slice(7) : null;
  const idToken = bearer || body?.idToken;

  if (!idToken || typeof idToken !== 'string') {
    const err = new Error('未登录或缺少身份凭证（ID Token）。');
    err.httpStatus = 401;
    err.code = 'unauthorized';
    throw err;
  }

  try {
    const app = getApp();
    const decoded = await app.auth().verifyIdToken(idToken);
    if (!decoded.uid) {
      const err = new Error('身份凭证无效。');
      err.httpStatus = 401;
      err.code = 'unauthorized';
      throw err;
    }
    return decoded.uid;
  } catch (error) {
    if (error?.httpStatus) throw error;
    const err = new Error('身份凭证无效或已过期，请重新登录。');
    err.httpStatus = 401;
    err.code = 'unauthorized';
    throw err;
  }
}

/** 取 Firestore 实例（复用同一 Admin 应用）。 */
export function getDb() {
  return getApp().firestore();
}

// ---- 对称加解密（AES-256-GCM）----
// 密钥材料来自环境变量 KEY_ENCRYPTION_SECRET；用 SHA-256 派生出 32 字节密钥。
// 落库格式：v1:<ivHex>:<authTagHex>:<cipherHex>，密文不含明文。
const ALG = 'aes-256-gcm';

function getSecretKey() {
  const secret = process.env.KEY_ENCRYPTION_SECRET;
  if (!secret) {
    throw new Error('服务端未配置 KEY_ENCRYPTION_SECRET，无法加密保存用户密钥。');
  }
  // node:crypto 在 Edge / Node 运行时均可用；这里以 Node 加密为准（本地中间件与 Vercel 函数）。
  const { createHash, randomBytes } = require('node:crypto');
  return { key: createHash('sha256').update(secret).digest(), randomBytes };
}

export function encryptSecret(plaintext) {
  const { key, randomBytes } = getSecretKey();
  const iv = randomBytes(12);
  const { createCipheriv } = require('node:crypto');
  const cipher = createCipheriv(ALG, key, iv);
  const enc = Buffer.concat([cipher.update(plaintext, 'utf8'), cipher.final()]);
  const tag = cipher.getAuthTag();
  return `v1:${iv.toString('hex')}:${tag.toString('hex')}:${enc.toString('hex')}`;
}

export function decryptSecret(payload) {
  const { key } = getSecretKey();
  const { createDecipheriv } = require('node:crypto');
  const parts = String(payload || '').split(':');
  if (parts.length !== 4 || parts[0] !== 'v1') {
    throw new Error('密钥密文格式无效。');
  }
  const [, ivHex, tagHex, dataHex] = parts;
  const decipher = createDecipheriv(ALG, key, Buffer.from(ivHex, 'hex'));
  decipher.setAuthTag(Buffer.from(tagHex, 'hex'));
  const dec = Buffer.concat([decipher.update(Buffer.from(dataHex, 'hex')), decipher.final()]);
  return dec.toString('utf8');
}
