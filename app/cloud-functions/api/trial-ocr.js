/**
 * EdgeOne Makers Cloud Function（Node 20 运行时）— 平台试用 OCR 代理
 *
 * POST /api/trial-ocr
 *
 * 服务端 Secret: QWEN_TRIAL_API_KEY（context.env 或 process.env）
 *
 * 额度与 edge-functions/api/_quota.js 的实现保持同步（同一 Blob store
 * `trial-quota`、同一 key 规则 quota/<deviceHash>、同一上限 5）；
 * 因 cloud-functions 目录独立且运行时不同，这里复制一份等价实现，
 * 改动额度逻辑时两份需同时更新。
 *
 * Blob 是 Makers Functions 官方 Node.js SDK；使用强一致读取。存储异常时
 * fail-closed 返回 503，避免绕过五次额度并持续消耗平台 Key。
 *
 * 隐私：绝不记录 imageDataUrl 或 OCR 文本内容，日志只允许长度与状态码。
 */

const QWEN_API_URL = 'https://dashscope.aliyuncs.com/compatible-mode/v1/chat/completions';
const QWEN_MODEL = 'qwen3.7-flash-2026-07-15';

// 与前端 lib/config.ts 的 CLOUD_CONSENT_VERSION 保持一致
const CLOUD_CONSENT_VERSION = '2026-08-ocr-v1';

const MAX_BODY_BYTES = Math.floor(5.5 * 1024 * 1024);
const IMAGE_PREFIX = 'data:image/jpeg;base64,';
const UPSTREAM_TIMEOUT_MS = 50_000;

// ── 额度（与 edge-functions/api/_quota.js 保持同步）──────────────────
const TRIAL_QUOTA_LIMIT = 5;
const DEVICE_HASH_PATTERN = /^[a-f0-9]{64}$/;

function isValidDeviceHash(value) {
  return typeof value === 'string' && DEVICE_HASH_PATTERN.test(value);
}

function quotaKey(deviceHash) {
  return `quota/${deviceHash}`;
}

async function getQuotaStore() {
  const mod = await import('@edgeone/pages-blob');
  return mod.getStore({ name: 'trial-quota', consistency: 'strong' });
}

/**
 * 检查（可选消费）deviceHash 的试用额度；存储异常向上抛出。
 * @returns {{ allowed: boolean, used: number, remaining: number }}
 */
async function checkAndConsumeQuota(deviceHash, { consume = false } = {}) {
  const store = await getQuotaStore();
  const record = (await store.get(quotaKey(deviceHash), {
    type: 'json',
    consistency: 'strong',
  })) || { used: 0 };
  const used = Number.isFinite(record.used) && record.used > 0 ? Math.floor(record.used) : 0;
  if (used >= TRIAL_QUOTA_LIMIT) {
    return { allowed: false, used, remaining: 0 };
  }
  if (consume) {
    const next = Math.min(TRIAL_QUOTA_LIMIT, used + 1);
    await store.setJSON(
      quotaKey(deviceHash),
      { used: next, updatedAt: Date.now() },
      { cacheControl: 'no-store' },
    );
    return { allowed: true, used: next, remaining: Math.max(0, TRIAL_QUOTA_LIMIT - next) };
  }
  return { allowed: true, used, remaining: Math.max(0, TRIAL_QUOTA_LIMIT - used) };
}

// ── OCR 提示词（与前端 qwen-vl-provider 的结构一致，只做识别不做点评）──
const SYSTEM_PROMPT = `你是医疗检查报告的文字识别与结构化助手。请从用户提供的报告图片中提取信息，严格按以下 JSON 格式返回（不要添加任何额外说明文字）：

{
  "documentType": "报告类型，只能是 blood（血常规）| urine（尿常规）| biochemistry（生化）| liver-kidney（肝肾功能）| lipid-glucose（血脂血糖）| other（其他）",
  "title": "报告标题（如'血常规检查报告'，识别不到留空字符串）",
  "hospital": "医院名称（识别不到留空字符串）",
  "examinedAt": "检查日期 YYYY-MM-DD（识别不到留空字符串）",
  "rawText": "整张报告的全部文本（OCR 原文，保留换行）",
  "items": [
    {
      "name": "指标名称（与报告原文一致）",
      "value": "结果值（字符串，如 '5.3' 或 '阴性'）",
      "unit": "单位（可空字符串）",
      "reference": "参考范围（如 '3.5-5.3'，可空字符串）",
      "abnormal": "high | low | normal（根据参考范围判断）",
      "sourceText": "该指标对应的报告原文片段（照抄原文一行或半行）"
    }
  ]
}

规则：
1. 只返回 JSON 对象，不要任何额外文字。
2. 不做任何点评、诊断或建议，只做文字识别与结构化。
3. abnormal 的判断：数值超出参考范围上限为 high，低于下限为 low，否则 normal。
4. 若图片不是检验报告（如处方、病历、非医疗图片），documentType 为 other，items 为空数组，rawText 照常识别。
5. 每一项都必须包含 name 和 value；其余字段识别不到用空字符串。`;

export async function onRequestPost(context) {
  const { request } = context;

  const contentLength = Number(request.headers.get('content-length') || 0);
  if (contentLength > MAX_BODY_BYTES) {
    return json({ error: '图片过大，请压缩后重试' }, 413);
  }

  const apiKey = context?.env?.QWEN_TRIAL_API_KEY || process.env.QWEN_TRIAL_API_KEY;
  if (!apiKey) {
    return json({ error: '平台试用服务尚未配置，请稍后重试' }, 503);
  }

  let body;
  try {
    body = await request.json();
  } catch {
    return json({ error: '请求格式无效' }, 400);
  }

  // ── 入参校验 ──
  const imageDataUrl = body?.imageDataUrl;
  if (
    typeof imageDataUrl !== 'string' ||
    !imageDataUrl.startsWith(IMAGE_PREFIX) ||
    imageDataUrl.length > MAX_BODY_BYTES
  ) {
    return json({ error: '报告图片无效' }, 400);
  }

  const deviceHash = body?.deviceHash;
  if (!isValidDeviceHash(deviceHash)) {
    return json({ error: '设备标识无效' }, 400);
  }

  if (body?.consentVersion !== CLOUD_CONSENT_VERSION) {
    return json({ error: '缺少有效的云端处理同意' }, 403);
  }

  // ── 额度预检（仅检查不消费，拿到有效结果后才消费）──
  let quota;
  try {
    quota = await checkAndConsumeQuota(deviceHash, { consume: false });
  } catch (error) {
    console.error('trial-ocr quota store unavailable', error);
    return json({ error: '试用额度服务暂不可用，请稍后重试' }, 503);
  }
  if (!quota.allowed) {
    return json({ error: '免费试用次数已用完', remaining: 0 }, 429);
  }

  // ── 转发 DashScope ──
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), UPSTREAM_TIMEOUT_MS);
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
        messages: [
          { role: 'system', content: SYSTEM_PROMPT },
          {
            role: 'user',
            content: [
              { type: 'image_url', image_url: { url: imageDataUrl } },
              { type: 'text', text: '请识别上述报告图片并按 JSON 格式输出。' },
            ],
          },
        ],
        temperature: 0.1,
        response_format: { type: 'json_object' },
        enable_thinking: false,
      }),
      signal: controller.signal,
    });
  } catch (error) {
    if (error?.name === 'AbortError') {
      // 超时不扣额度
      console.error('trial-ocr upstream timeout, imageChars=', imageDataUrl.length);
      return json({ error: '识别服务超时，请稍后重试' }, 504);
    }
    console.error('trial-ocr upstream network error, imageChars=', imageDataUrl.length);
    return json({ error: '识别服务连接失败，请稍后重试' }, 502);
  } finally {
    clearTimeout(timer);
  }

  if (!upstream.ok) {
    // 上游失败一律不扣额度；日志只记状态码与响应长度
    const upstreamText = await upstream.text().catch(() => '');
    console.error('trial-ocr upstream error', upstream.status, 'respChars=', upstreamText.length);
    if (upstream.status === 401 || upstream.status === 403) {
      return json({ error: '平台试用凭证无效，请联系管理员' }, 502);
    }
    if (upstream.status === 429) {
      return json({ error: '免费试用服务繁忙，请稍后再试' }, 429);
    }
    return json({ error: '识别服务暂不可用，请稍后重试' }, 502);
  }

  let data;
  try {
    data = await upstream.json();
  } catch {
    return json({ error: '识别结果格式异常', retriable: true }, 502);
  }

  const content = data?.choices?.[0]?.message?.content;
  if (typeof content !== 'string' || !content.trim()) {
    return json({ error: '识别结果格式异常', retriable: true }, 502);
  }

  // 必须是合法 JSON 且含 items 数组；格式失败不扣额度，客户端可重试
  if (!isValidOcrJson(content)) {
    console.error('trial-ocr invalid model json, contentChars=', content.length);
    return json({ error: '识别结果格式异常', retriable: true }, 502);
  }

  // 只有得到有效结构化结果才消费额度
  let consumed;
  try {
    consumed = await checkAndConsumeQuota(deviceHash, { consume: true });
  } catch (error) {
    console.error('trial-ocr quota consume failed', error);
    return json({ error: '试用额度服务暂不可用，请稍后重试' }, 503);
  }
  return json({ content, remaining: consumed.remaining });
}

export async function onRequestOptions() {
  return new Response(null, {
    status: 204,
    headers: corsHeaders(),
  });
}

/** 校验模型输出：剥掉代码块后必须是合法 JSON 且含 items 数组 */
export function isValidOcrJson(content) {
  let text = content.trim();
  const fence = text.match(/```(?:json)?\s*([\s\S]*?)\s*```/i);
  if (fence) text = fence[1].trim();
  const start = text.indexOf('{');
  const end = text.lastIndexOf('}');
  if (start < 0 || end < start) return false;
  try {
    const parsed = JSON.parse(text.slice(start, end + 1));
    if (!parsed || typeof parsed !== 'object' || !Array.isArray(parsed.items)) return false;
    if (
      parsed.items.some(
        (item) =>
          !item ||
          typeof item !== 'object' ||
          typeof item.name !== 'string' ||
          !item.name.trim() ||
          typeof item.value !== 'string' ||
          !item.value.trim(),
      )
    ) {
      return false;
    }
    return Boolean(
      parsed.items.length > 0 ||
        (typeof parsed.rawText === 'string' && parsed.rawText.trim()),
    );
  } catch {
    return false;
  }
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
