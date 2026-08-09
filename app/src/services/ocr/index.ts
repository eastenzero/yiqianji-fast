import { QwenVLProvider } from './qwen-vl-provider';
import type { IOCRProvider } from './types';
import { OCRValidationError, type OCRResult } from './schema';
import { getRuntimeConfig, getOCRApiKey, PROVIDERS } from '@/lib/config';

export * from './types';
export { QwenVLProvider, parseOcrResponse } from './qwen-vl-provider';
export { recognizeReportViaTrial } from './trial-ocr-provider';

let cached: IOCRProvider | null = null;

/**
 * OCR 固定走阿里通义 VL（DashScope），不随主 Provider 切换。
 * 这样即使用户主 AI 选了 OpenAI / DeepSeek，报告识别依然可用。
 */
export function getOCRProvider(): IOCRProvider {
  if (cached) return cached;
  const cfg = getRuntimeConfig();
  cached = new QwenVLProvider({
    apiKey: getOCRApiKey(),
    baseUrl: PROVIDERS.qwen.baseUrl, // 固定 dashscope，忽略主 provider 的 baseUrl
    model: cfg.qwenVlModel,
  });
  return cached;
}

export function resetOCRProvider(): void {
  cached = null;
}

/**
 * 识别报告图片。结构化校验失败（OCRValidationError）时自动重试一次，
 * 仍失败则向上抛（调用方决定保留图片不导入）。网络/HTTP 错误不重试。
 */
export async function recognizeReport(
  imageDataUrl: string,
  signal?: AbortSignal,
): Promise<OCRResult> {
  const provider = getOCRProvider();
  try {
    return await provider.recognize(imageDataUrl, signal);
  } catch (e) {
    if (!(e instanceof OCRValidationError)) throw e;
    return provider.recognize(imageDataUrl, signal);
  }
}
