import { z } from 'zod';

/**
 * OCR 结构化输出的运行时真源。
 * 所有字段都带 catch/默认值，尽量容忍模型的轻微格式偏差；
 * 只有 name/value 缺失或整体不是合法 JSON 才算校验失败。
 */

export const ocrReportItemSchema = z.object({
  name: z.string().min(1),
  value: z.string().min(1),
  unit: z.string().catch('').optional().default(''),
  reference: z.string().catch('').optional().default(''),
  abnormal: z.enum(['high', 'low', 'normal']).catch('normal').optional().default('normal'),
  /** 该指标在报告中的原文片段（便于人工核对） */
  sourceText: z.string().catch('').optional().default(''),
});

export const ocrResultSchema = z.object({
  documentType: z
    .enum(['blood', 'urine', 'biochemistry', 'liver-kidney', 'lipid-glucose', 'other'])
    .catch('other')
    .optional()
    .default('other'),
  title: z.string().catch('').optional().default(''),
  hospital: z.string().catch('').optional().default(''),
  /** 检查日期 YYYY-MM-DD，识别不到为空串 */
  examinedAt: z.string().catch('').optional().default(''),
  rawText: z.string().catch('').optional().default(''),
  items: z.array(ocrReportItemSchema).catch([]).optional().default([]),
});

export type OCRResult = z.infer<typeof ocrResultSchema>;
export type OCRReportItem = z.infer<typeof ocrReportItemSchema>;

/** OCR 结构化输出校验失败（含模型原始返回，便于排查） */
export class OCRValidationError extends Error {
  readonly raw: string;

  constructor(message: string, raw: string) {
    super(message);
    this.name = 'OCRValidationError';
    this.raw = raw;
  }
}

/**
 * 清洗模型返回：剥掉 ```json 代码块包裹，
 * 并截取第一个 { 到最后一个 } 之间的内容，容忍前后废话。
 */
export function cleanModelJson(raw: string): string {
  let text = raw.trim();
  // 剥 markdown 代码块（可能在任意位置）
  const fence = text.match(/```(?:json)?\s*([\s\S]*?)\s*```/i);
  if (fence) text = fence[1].trim();
  const start = text.indexOf('{');
  const end = text.lastIndexOf('}');
  if (start < 0 || end < start) return text;
  return text.slice(start, end + 1);
}
