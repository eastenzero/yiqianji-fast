import { AIProviderError } from '../ai/types';
import type { IOCRProvider } from './types';
import { cleanModelJson, OCRValidationError, ocrReportItemSchema, ocrResultSchema, type OCRResult } from './schema';

/**
 * 通义千问 VL 多模态 OCR 实现。
 * 复用 OpenAI 兼容接口 /chat/completions，支持 image_url 内容块。
 * 只做文字识别与结构化，不做医学点评。
 */

export interface QwenVLProviderConfig {
  apiKey: string;
  baseUrl?: string;
  model?: string;
}

const DEFAULT_BASE_URL = 'https://dashscope.aliyuncs.com/compatible-mode/v1';
const DEFAULT_MODEL = 'qwen3.7-flash-2026-07-15';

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

export class QwenVLProvider implements IOCRProvider {
  readonly name = 'qwen-vl';
  private readonly apiKey: string;
  private readonly baseUrl: string;
  private readonly model: string;

  constructor(config: QwenVLProviderConfig) {
    if (!config.apiKey) {
      throw new AIProviderError('[QwenVLProvider] 缺少 apiKey');
    }
    this.apiKey = config.apiKey;
    this.baseUrl = (config.baseUrl || DEFAULT_BASE_URL).replace(/\/$/, '');
    this.model = config.model || DEFAULT_MODEL;
  }

  async recognize(imageDataUrl: string, signal?: AbortSignal): Promise<OCRResult> {
    const body = {
      model: this.model,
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
    };

    const resp = await fetch(`${this.baseUrl}/chat/completions`, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        Authorization: `Bearer ${this.apiKey}`,
      },
      body: JSON.stringify(body),
      signal,
    });

    if (!resp.ok) {
      const text = await resp.text().catch(() => '');
      throw new AIProviderError(
        `[QwenVLProvider] 请求失败 ${resp.status}: ${text.slice(0, 300)}`,
        resp.status,
        text,
      );
    }

    const data = (await resp.json()) as {
      choices?: Array<{ message?: { content?: string } }>;
    };
    const content = data.choices?.[0]?.message?.content || '';
    return parseOcrResponse(content);
  }
}

/**
 * 解析模型返回：cleanModelJson → JSON.parse → zod 校验。
 * 任何一步失败（含 items 为空且 rawText 为空）都抛 OCRValidationError。
 */
export function parseOcrResponse(content: string): OCRResult {
  const cleaned = cleanModelJson(content);

  let parsed: unknown;
  try {
    parsed = JSON.parse(cleaned);
  } catch {
    throw new OCRValidationError('OCR 返回内容不是合法 JSON', content);
  }

  const result = ocrResultSchema.safeParse(parsed);
  if (!result.success) {
    throw new OCRValidationError(
      `OCR 返回结构不符合预期: ${result.error.issues
        .slice(0, 3)
        .map((i) => `${i.path.join('.')}: ${i.message}`)
        .join('; ')}`,
      content,
    );
  }

  // items 数组有 catch([]) 兜底，单个元素非法会被静默清空；
  // 这里显式逐条校验，元素缺 name/value 视为整体校验失败（交给上层重试）
  const rawItems = (parsed as { items?: unknown }).items;
  if (Array.isArray(rawItems)) {
    const bad = rawItems.some((it) => !ocrReportItemSchema.safeParse(it).success);
    if (bad) {
      throw new OCRValidationError('OCR 返回的指标项缺少 name/value', content);
    }
  }

  if (result.data.items.length === 0 && result.data.rawText.trim() === '') {
    throw new OCRValidationError('OCR 未识别出任何内容（items 与 rawText 均为空）', content);
  }

  return result.data;
}
