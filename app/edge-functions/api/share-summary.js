import { getStore } from '@edgeone/pages-blob';

/**
 * EdgeOne Makers Function — 医生分享短链 API
 *
 * POST /api/share-summary  → 创建分享，存入 Blob，返回 { token, expiresAt }
 * GET  /api/share-summary?token=xxx → 读取分享数据
 *
 * Blob 命名空间: doctor-shares（首次调用时由平台自动创建）
 */

const MAX_BODY_BYTES = 24 * 1024;
const EXPIRES_IN_MS = 7 * 24 * 60 * 60 * 1000; // 7 天
const SHARE_STORE_NAME = 'doctor-shares';
const SHARE_KEY_PREFIX = 'shares/';
const TOKEN_PATTERN = /^[A-Za-z0-9_-]{12}$/;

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

// ─── OPTIONS (CORS preflight) ───────────────────────────
export async function onRequestOptions() {
  return new Response(null, {
    status: 204,
    headers: corsHeaders(),
  });
}

// ─── Helpers ────────────────────────────────────────────

function sanitizePayload(value) {
  if (!value || typeof value !== 'object') return null;
  if (value.v !== 1) return null;
  const s = value.summary;
  if (!s || typeof s !== 'object') return null;

  const from = asNumber(s.from);
  const to = asNumber(s.to);
  if (!from || !to) return null;

  return {
    v: 1,
    patientName: trimString(value.patientName, 40),
    summary: {
      id: trimString(s.id, 64) || 'share',
      patientId: 'shared',
      from,
      to,
      chiefComplaint: trimString(s.chiefComplaint, 600),
      symptoms: trimString(s.symptoms, 1200),
      vitalsTrend: trimString(s.vitalsTrend, 1200),
      medications: trimString(s.medications, 1200),
      lifestyle: trimString(s.lifestyle, 1200),
      reportHighlights: trimString(s.reportHighlights, 1200),
      focusPoints: Array.isArray(s.focusPoints)
        ? s.focusPoints.map((item) => trimString(item, 200)).filter(Boolean).slice(0, 8)
        : [],
      markdown: '',
      createdAt: asNumber(s.createdAt) || Date.now(),
      updatedAt: asNumber(s.updatedAt) || Date.now(),
    },
  };
}

function trimString(value, max) {
  if (typeof value !== 'string') return '';
  return value.trim().slice(0, max);
}

function asNumber(value) {
  return typeof value === 'number' && Number.isFinite(value) ? value : 0;
}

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
    'Access-Control-Allow-Methods': 'GET, POST, OPTIONS',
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
