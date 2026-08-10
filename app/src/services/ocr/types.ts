import type { OCRResult } from './schema';

export type { OCRResult, OCRReportItem } from './schema';
export { OCRValidationError, cleanModelJson, ocrResultSchema, ocrReportItemSchema } from './schema';

/**
 * OCR Provider 抽象：从图片中提取文字 + 结构化报告指标。
 */

export interface IOCRProvider {
  readonly name: string;
  /** 识别一张图片（dataURL 或 URL） */
  recognize(imageDataUrl: string, signal?: AbortSignal): Promise<OCRResult>;
}
