/**
 * EdgeOne Makers Function — 平台试用摘要代理
 *
 * POST /api/trial-summary
 *
 * 服务端 Secret: QWEN_TRIAL_API_KEY
 */

const QWEN_API_URL = 'https://dashscope.aliyuncs.com/compatible-mode/v1/chat/completions';
// qwen-plus 在完整摘要场景下常超过 EdgeOne 上游请求时限；turbo 能在同样提示词下
// 稳定于数秒内返回，更适合边缘函数代理的免费试用。
const QWEN_MODEL = 'qwen-turbo';
const MAX_BODY_BYTES = 64 * 1024;
const MAX_MESSAGES = 8;
const MAX_MESSAGE_CHARS = 24_000;

export async function onRequestPost({ request, env }) {
  const contentLength = Number(request.headers.get('content-length') || 0);
  if (contentLength > MAX_BODY_BYTES) {
    return json({ error: '请求内容过长，请减少记录后重试' }, 413);
  }

  const apiKey = env?.QWEN_TRIAL_API_KEY;
  if (!apiKey) {
    return json({ error: '平台试用服务尚未配置，请稍后重试' }, 503);
  }

  let body;
  try {
    body = await request.json();
  } catch {
    return json({ error: '请求格式无效' }, 400);
  }

  const messages = sanitizeMessages(body?.messages);
  if (!messages) {
    return json({ error: '摘要请求内容无效' }, 400);
  }

  const temperature = clampNumber(body?.temperature, 0, 1, 0.3);
  const maxTokens = Math.round(clampNumber(body?.maxTokens, 128, 1_200, 1_000));

  let upstream;
  try {
    upstream = await fetch(QWEN_API_URL, {
      method: 'POST',
      headers: {
        'content-type': 'application/json',
        authorization: `Bearer ${apiKey}`,
      },
      body: JSON.stringify({
        model: QWEN_MODEL,
        messages,
        temperature,
        max_tokens: maxTokens,
        ...(body?.responseJson ? { response_format: { type: 'json_object' } } : {}),
      }),
    });
  } catch (error) {
    console.error('Qwen trial network error', error);
    return json({ error: 'AI 服务连接失败，请稍后重试' }, 502);
  }

  if (!upstream.ok) {
    const upstreamText = await upstream.text().catch(() => '');
    console.error('Qwen trial upstream error', upstream.status, upstreamText.slice(0, 300));
    if (upstream.status === 401 || upstream.status === 403) {
      return json({ error: '平台试用凭证无效，请联系管理员' }, 502);
    }
    if (upstream.status === 429) {
      return json({ error: '免费试用服务繁忙，请稍后再试' }, 429);
    }
    return json({ error: 'AI 服务暂不可用，请稍后重试' }, 502);
  }

  let data;
  try {
    data = await upstream.json();
  } catch {
    return json({ error: 'AI 服务响应格式异常' }, 502);
  }

  const content = data?.choices?.[0]?.message?.content;
  if (typeof content !== 'string' || !content.trim()) {
    return json({ error: 'AI 服务未返回摘要内容' }, 502);
  }

  return json({ content });
}

export async function onRequestOptions() {
  return new Response(null, {
    status: 204,
    headers: corsHeaders(),
  });
}

function sanitizeMessages(value) {
  if (!Array.isArray(value) || value.length === 0 || value.length > MAX_MESSAGES) return null;
  const messages = [];
  for (const item of value) {
    if (!item || typeof item !== 'object') return null;
    if (!['system', 'user', 'assistant'].includes(item.role)) return null;
    if (typeof item.content !== 'string' || !item.content.trim()) return null;
    if (item.content.length > MAX_MESSAGE_CHARS) return null;
    messages.push({ role: item.role, content: item.content });
  }
  return messages;
}

function clampNumber(value, min, max, fallback) {
  return typeof value === 'number' && Number.isFinite(value)
    ? Math.min(max, Math.max(min, value))
    : fallback;
}

function corsHeaders() {
  return {
    'access-control-allow-origin': '*',
    'access-control-allow-methods': 'POST, OPTIONS',
    'access-control-allow-headers': 'Content-Type',
    'access-control-max-age': '86400',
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
