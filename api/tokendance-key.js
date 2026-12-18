// Vercel 函数：按 Firebase 用户 uid 存取其本人的 TokenDance OAuth Key（加密落库）。
// 前端只携带自己的 Firebase ID Token，密钥不经浏览器存储、不直连该集合。
//
//   GET  /api/tokendance-key            → 读取当前用户是否已授权（不返回明文 Key）
//   PUT  /api/tokendance-key            → 保存 / 更新用户 Key（body: { idToken, tokenDanceKey, meta? }）
//   DELETE /api/tokendance-key          → 清除本地保存的授权（登出 / 重新授权前调用）
import { verifyIdToken, getDb, encryptSecret, decryptSecret } from './_lib/auth.js';

export const config = {
  runtime: 'nodejs',
};

const COLLECTION = 'tokendance_keys';

const json = (body, status = 200) =>
  new Response(JSON.stringify(body), {
    status,
    headers: { 'Content-Type': 'application/json; charset=utf-8' },
  });

async function readBody(request) {
  try {
    return await request.json();
  } catch {
    return {};
  }
}

export default async function handler(request) {
  let uid;
  let body = {};
  try {
    body = await readBody(request);
    uid = await verifyIdToken(request, body);
  } catch (error) {
    return json({ code: error.code || 'unauthorized', error: error.message }, error.httpStatus || 401);
  }

  const db = getDb();
  const ref = db.collection(COLLECTION).doc(uid);

  try {
    if (request.method === 'GET') {
      const snap = await ref.get();
      if (!snap.exists) return json({ authorized: false });
      const data = snap.data() || {};
      // 只回传授权状态与元信息，绝不回传解密后的明文 Key。
      return json({
        authorized: true,
        keyName: data.keyName || null,
        createdAt: data.createdAt || null,
        lastUsedAt: data.lastUsedAt || null,
      });
    }

    if (request.method === 'PUT') {
      const tokenDanceKey = typeof body.tokenDanceKey === 'string' ? body.tokenDanceKey.trim() : '';
      if (!tokenDanceKey) {
        return json({ code: 'invalid_request', error: '缺少 tokenDanceKey。' }, 400);
      }
      await ref.set(
        {
          encryptedKey: encryptSecret(tokenDanceKey),
          keyName: body.keyName || null,
          appUrl: body.appUrl || null,
          createdAt: adminTimestamp(),
          updatedAt: adminTimestamp(),
        },
        { merge: true }
      );
      return json({ authorized: true });
    }

    if (request.method === 'DELETE') {
      await ref.delete().catch(() => undefined);
      return json({ authorized: false });
    }

    return json({ code: 'method_not_allowed', error: 'Method not allowed' }, 405);
  } catch (error) {
    console.error('tokendance-key store error:', error?.message ?? error);
    return json({ code: 'store_error', error: '授权状态保存失败，请稍后重试。' }, 500);
  }
}

// 取服务端时间戳（避免直接依赖 firestore.FieldValue 以保持轻量）。
function adminTimestamp() {
  return new Date().toISOString();
}

/** 供 ai-proxy 复用：按 uid 取出并解密用户本人的 TokenDance Key。 */
export async function loadUserTokenDanceKey(uid) {
  const db = getDb();
  const snap = await db.collection(COLLECTION).doc(uid).get();
  if (!snap.exists) return null;
  const data = snap.data() || {};
  if (!data.encryptedKey) return null;
  return decryptSecret(data.encryptedKey);
}

/** 供 ai-proxy 复用：记录最近使用时间（失败不阻断主流程）。 */
export async function touchUserKey(uid) {
  try {
    await getDb().collection(COLLECTION).doc(uid).set(
      { lastUsedAt: adminTimestamp() },
      { merge: true }
    );
  } catch {
    // 忽略写入时间戳失败，不影响模型调用。
  }
}
