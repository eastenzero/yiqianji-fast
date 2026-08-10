import { randomBytes } from 'node:crypto';
import { getShareStore } from './share-store.mjs';
import { TOKEN_PATTERN, sanitizePayload } from '../../edge-functions/api/_share-payload.js';

// 本地开发镜像：与 edge-functions/api/share-summary.js 保持同一套净化/有效期规则
const MAX_BODY_BYTES = 48 * 1024;
const EXPIRES_IN_MS = 24 * 60 * 60 * 1000; // 24 小时

export async function handler(event) {
  if (event.httpMethod === 'DELETE') {
    return handleRevoke(event);
  }
  if (event.httpMethod !== 'POST') {
    return json({ error: 'Method not allowed' }, 405);
  }

  const contentLength = Number(getHeader(event.headers, 'content-length') || 0);
  if (contentLength > MAX_BODY_BYTES) {
    return json({ error: 'Payload too large' }, 413);
  }

  let body;
  try {
    body = JSON.parse(event.body || '');
  } catch {
    return json({ error: 'Invalid JSON' }, 400);
  }

  const payload = sanitizePayload(body);
  if (!payload) {
    return json({ error: 'Invalid share payload' }, 400);
  }

  const token = createToken();
  const now = Date.now();
  const record = {
    ...payload,
    createdAt: now,
    expiresAt: now + EXPIRES_IN_MS,
  };

  const store = getShareStore();
  await store.setJSON(token, record, {
    metadata: {
      expiresAt: String(record.expiresAt),
    },
  });

  return json({ token, expiresAt: record.expiresAt });
}

async function handleRevoke(event) {
  let token = event.queryStringParameters?.token || '';
  if (!token) {
    try {
      const body = JSON.parse(event.body || '{}');
      token = typeof body?.token === 'string' ? body.token : '';
    } catch {
      token = '';
    }
  }
  if (!TOKEN_PATTERN.test(token)) {
    return json({ error: 'Invalid token' }, 400);
  }

  const store = getShareStore();
  const record = await store.get(token, { type: 'json' });
  if (!record) {
    return json({ error: '分享不存在或已被删除' }, 404);
  }
  await store.delete(token);
  return json({ revoked: true });
}

function getHeader(headers, key) {
  if (!headers) return '';
  return headers[key] || headers[key.toLowerCase()] || headers[key.toUpperCase()] || '';
}

function createToken() {
  return Array.from(randomBytes(9), (byte) => byte.toString(36).padStart(2, '0')).join('').slice(0, 12);
}

function json(body, status = 200) {
  return {
    statusCode: status,
    headers: {
      'content-type': 'application/json; charset=utf-8',
      'cache-control': 'no-store',
    },
    body: JSON.stringify(body),
  };
}
