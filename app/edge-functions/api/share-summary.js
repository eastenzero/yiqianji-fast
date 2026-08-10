import { getStore } from '@edgeone/pages-blob';
import { TOKEN_PATTERN, sanitizePayload } from './_share-payload.js';

/**
 * EdgeOne Makers Function — 医生分享短链 API
 *
 * POST   /api/share-summary  → 创建分享，存入 Blob，返回 { token, expiresAt }
 * GET    /api/share-summary?token=xxx → 读取分享数据
 * DELETE /api/share-summary?token=xxx（或 JSON body { token }）→ 撤销分享
 *
 * Blob 命名空间: doctor-shares（首次调用时由平台自动创建）
 */

const MAX_BODY_BYTES = 48 * 1024; // 摘要 v2 起携带 claims + factSnapshot，放宽上限
const EXPIRES_IN_MS = 24 * 60 * 60 * 1000; // 24 小时
const SHARE_STORE_NAME = 'doctor-shares';
const SHARE_KEY_PREFIX = 'shares/';

// ─── POST ───────────────────────────────────────────────
export async function onRequestPost({ request }) {
  const contentLength = Number(request.headers.get('content-length') || 0);
  if (contentLength > MAX_BODY_BYTES) {
    return json({ error: 'Payload too large' }, 413);
  }

  let body;
  try {
    body = await request.json();
  } catch {
    return json({ error: 'Invalid JSON' }, 400);
  }

  const payload = sanitizePayload(body);
  if (!payload) {
    return json({ error: 'Invalid share payload' }, 400);
  }

  const now = Date.now();
  const record = {
    ...payload,
    createdAt: now,
    expiresAt: now + EXPIRES_IN_MS,
  };

  const store = getShareStore();
  for (let attempt = 0; attempt < 3; attempt += 1) {
    const token = createToken();
    try {
      await store.setJSON(shareKey(token), record, {
        onlyIfNew: true,
        cacheControl: 'no-store',
      });
      return json({ token, expiresAt: record.expiresAt });
    } catch (error) {
      if (error?.code === 'PRECONDITION_FAILED') continue;
      console.error('Blob share write failed', error);
      return json({ error: '临时分享服务暂不可用，请使用离线二维码' }, 503);
    }
  }

  return json({ error: '短链生成冲突，请重试' }, 503);
}

// ─── GET ────────────────────────────────────────────────
export async function onRequestGet({ request }) {
  const url = new URL(request.url);
  const token = url.searchParams.get('token');
  if (!token) {
    return json({ error: 'Missing token parameter' }, 400);
  }
  if (!TOKEN_PATTERN.test(token)) {
    return json({ error: 'Invalid token parameter' }, 400);
  }

  const store = getShareStore();
  let record;
  try {
    record = await store.get(shareKey(token), {
      type: 'json',
      consistency: 'strong',
    });
  } catch (error) {
    console.error('Blob share read failed', error);
    return json({ error: '临时分享服务暂不可用，请稍后重试' }, 503);
  }
  if (!record || typeof record !== 'object') {
    return json({ error: '分享不存在或已被删除' }, 404);
  }

  // 检查过期
  if (record.expiresAt && record.expiresAt < Date.now()) {
    try {
      await store.delete(shareKey(token));
    } catch (error) {
      console.error('Expired Blob share cleanup failed', error);
    }
    return json({ error: '分享已过期，请让患者重新生成' }, 410);
  }

  return json(record);
}

// ─── DELETE（撤销分享） ─────────────────────────────────
export async function onRequestDelete({ request }) {
  const url = new URL(request.url);
  let token = url.searchParams.get('token');
  if (!token) {
    try {
      const body = await request.json();
      token = typeof body?.token === 'string' ? body.token : '';
    } catch {
      token = '';
    }
  }
  if (!token) {
    return json({ error: 'Missing token parameter' }, 400);
  }
  if (!TOKEN_PATTERN.test(token)) {
    return json({ error: 'Invalid token parameter' }, 400);
  }

  const store = getShareStore();
  let record;
  try {
    record = await store.get(shareKey(token), {
      type: 'json',
      consistency: 'strong',
    });
  } catch (error) {
    console.error('Blob share read failed', error);
    return json({ error: '临时分享服务暂不可用，请稍后重试' }, 503);
  }
  if (!record || typeof record !== 'object') {
    return json({ error: '分享不存在或已被删除' }, 404);
  }

  try {
    await store.delete(shareKey(token));
  } catch (error) {
    console.error('Blob share delete failed', error);
    return json({ error: '撤销失败，请稍后重试' }, 503);
  }
  return json({ revoked: true });
}

// ─── OPTIONS (CORS preflight) ───────────────────────────
export async function onRequestOptions() {
  return new Response(null, {
    status: 204,
    headers: corsHeaders(),
  });
}

// ─── Helpers ────────────────────────────────────────────

function createToken() {
  const chars = 'ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789-_';
  const bytes = new Uint8Array(9);
  crypto.getRandomValues(bytes);
  let token = '';
  for (let i = 0; i < bytes.length; i += 3) {
    const value = (bytes[i] << 16) | (bytes[i + 1] << 8) | bytes[i + 2];
    token += chars[(value >>> 18) & 63];
    token += chars[(value >>> 12) & 63];
    token += chars[(value >>> 6) & 63];
    token += chars[value & 63];
  }
  return token;
}

function getShareStore() {
  return getStore({
    name: SHARE_STORE_NAME,
    consistency: 'strong',
  });
}

function shareKey(token) {
  return `${SHARE_KEY_PREFIX}${token}.json`;
}

function corsHeaders() {
  return {
    'Access-Control-Allow-Origin': '*',
    'Access-Control-Allow-Methods': 'GET, POST, DELETE, OPTIONS',
    'Access-Control-Allow-Headers': 'Content-Type',
    'Access-Control-Max-Age': '86400',
  };
}

function json(body, status = 200) {
  return new Response(JSON.stringify(body), {
    status,
    headers: {
      'content-type': 'application/json; charset=utf-8',
      'cache-control': 'no-store',
      ...corsHeaders(),
    },
  });
}
