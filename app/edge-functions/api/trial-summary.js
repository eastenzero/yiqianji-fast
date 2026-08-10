/**
 * EdgeOne Makers Function — 平台试用摘要代理
 *
 * POST /api/trial-summary
 *
 * 服务端 Secret: QWEN_TRIAL_API_KEY
 *
 * body.deviceHash 为必填：与 OCR 试用共用 Blob store trial-quota（上限 5）。
 * 仅在拿到可解析、引用 ID 合法的结构化摘要后才消费额度。
 */

import { checkAndConsumeQuota, isValidDeviceHash } from './_quota.js';

const QWEN_API_URL = 'https://dashscope.aliyuncs.com/compatible-mode/v1/chat/completions';
// qwen-plus 在完整摘要场景下常超过 EdgeOne 上游请求时限；turbo 能在同样提示词下
// 稳定于数秒内返回，更适合边缘函数代理的免费试用。
const QWEN_MODEL = 'qwen-turbo';
const MAX_BODY_BYTES = 64 * 1024;
const MAX_MESSAGES = 8;
// qwen-turbo 官方最大输入 98,304 token。字符数不能精确等同 token，
// 因此代理保守允许全部消息合计 80,000 字符，同时仍远低于 Edge Function 1 MB 请求体限制。
const MAX_MESSAGE_CHARS = 80_000;
const MAX_TOTAL_MESSAGE_CHARS = 80_000;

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

  const deviceHash = body?.deviceHash;
  if (!isValidDeviceHash(deviceHash)) {
    return json({ error: '设备标识无效' }, 400);
  }
  let quota;
  try {
    quota = await checkAndConsumeQuota(deviceHash, { consume: false });
  } catch (error) {
    console.error('trial-summary quota store unavailable', error);
    return json({ error: '试用额度服务暂不可用，请稍后重试' }, 503);
  }
  if (!quota.allowed) {
    return json({ error: '免费试用次数已用完', remaining: 0 }, 429);
  }

  const temperature = clampNumber(body?.temperature, 0, 1, 0.3);
  let upstream;
  try {
    upstream = await fetch(QWEN_API_URL, {
      method: 'POST',
      headers: {
        'content-type': 'application/json',
        authorization: `Bearer ${apiKey}`,
      },
      body: JSON.stringify(buildQwenRequestPayload({
        messages,
        temperature,
        responseJson: body?.responseJson,
      })),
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

  const choice = data?.choices?.[0];
  const content = choice?.message?.content;
  const finishReason = choice?.finish_reason;
  if (typeof content !== 'string' || !content.trim()) {
    return json({ error: 'AI 服务未返回摘要内容' }, 502);
  }

  // 截断结果通常不是合法 JSON。明确告知客户端扩大预算重试，且本次不扣额度。
  if (finishReason === 'length') {
    return json({ content, finishReason, remaining: quota.remaining });
  }

  // JSON 模式下，格式或引用 ID 不合法时把原内容交给客户端重试，但不扣额度。
  if (body?.responseJson && !isValidStructuredSummary(content, messages)) {
    return json({ content, finishReason, remaining: quota.remaining });
  }

  let consumed;
  try {
    consumed = await checkAndConsumeQuota(deviceHash, { consume: true });
  } catch (error) {
    console.error('trial-summary quota consume failed', error);
    return json({ error: '试用额度服务暂不可用，请稍后重试' }, 503);
  }
  return json({ content, finishReason, remaining: consumed.remaining });
}

export async function onRequestOptions() {
  return new Response(null, {
    status: 204,
    headers: corsHeaders(),
  });
}

export function buildQwenRequestPayload({ messages, temperature, responseJson }) {
  return {
    model: QWEN_MODEL,
    messages,
    temperature,
    // 百炼结构化输出官方建议不要设置 max_tokens；默认即模型最大输出长度。
    ...(responseJson
      ? {
          response_format: { type: 'json_object' },
          enable_thinking: false,
        }
      : {}),
  };
}

export function sanitizeMessages(value) {
  if (!Array.isArray(value) || value.length === 0 || value.length > MAX_MESSAGES) return null;
  const messages = [];
  let totalChars = 0;
  for (const item of value) {
    if (!item || typeof item !== 'object') return null;
    if (!['system', 'user', 'assistant'].includes(item.role)) return null;
    if (typeof item.content !== 'string' || !item.content.trim()) return null;
    if (item.content.length > MAX_MESSAGE_CHARS) return null;
    totalChars += item.content.length;
    if (totalChars > MAX_TOTAL_MESSAGE_CHARS) return null;
    messages.push({ role: item.role, content: item.content });
  }
  return messages;
}

const CLAIM_SECTIONS = new Set([
  'chiefComplaint',
  'symptoms',
  'vitalsTrend',
  'medications',
  'lifestyle',
  'reportHighlights',
  'focusPoints',
]);

/**
 * 服务端的最小结构校验：避免 JSON/ID 格式失败先扣额度，再由客户端拒绝。
 * 医学语义仍由客户端的可信摘要校验层执行；这里同步结构、ID、条数与长度边界。
 */
export function isValidStructuredSummary(content, messages) {
  let parsed;
  try {
    let text = content.trim();
    const fence = text.match(/```(?:json)?\s*([\s\S]*?)\s*```/i);
    if (fence) text = fence[1].trim();
    const start = text.indexOf('{');
    const end = text.lastIndexOf('}');
    if (start < 0 || end < start) return false;
    parsed = JSON.parse(text.slice(start, end + 1));
  } catch {
    return false;
  }
  if (
    !parsed ||
    !Array.isArray(parsed.claims) ||
    parsed.claims.length === 0 ||
    parsed.claims.length > 18
  ) {
    return false;
  }

  const userText = messages
    .filter((message) => message.role === 'user')
    .map((message) => message.content)
    .join('\n');
  const allowedFacts = new Set(userText.match(/\bfact:[A-Za-z0-9_:-]+\b/g) || []);
  const allowedSources = new Set(userText.match(/\bsrc-[A-Za-z0-9_-]+\b/g) || []);

  return parsed.claims.every((claim) => {
    if (!claim || typeof claim !== 'object') return false;
    if (!CLAIM_SECTIONS.has(claim.section)) return false;
    if (
      typeof claim.text !== 'string' ||
      !claim.text.trim() ||
      claim.text.trim().length > 120 ||
      /待核对|待确认|未确认/.test(claim.text)
    ) {
      return false;
    }
    const factIds = Array.isArray(claim.factIds) ? claim.factIds : [];
    const sourceIds = Array.isArray(claim.sourceIds) ? claim.sourceIds : [];
    if (factIds.length + sourceIds.length === 0) return false;
    if (factIds.some((id) => typeof id !== 'string' || !allowedFacts.has(id))) return false;
    if (sourceIds.some((id) => typeof id !== 'string' || !allowedSources.has(id))) return false;
    return true;
  });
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
