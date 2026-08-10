import {
  CLOUD_CONSENT_VERSION,
  getDeviceHash,
  getPlatformTrialOcrApiUrl,
  getPlatformTrialTotal,
  hasCloudConsent,
  setPlatformTrialUsed,
} from '@/lib/config';
import { parseOcrResponse } from './qwen-vl-provider';
import { OCRValidationError, type OCRResult } from './schema';

interface TrialOcrResponse {
  content?: string;
  remaining?: number;
  error?: string;
  retriable?: boolean;
}

/**
 * 平台试用 OCR 通道（浏览器 → Cloud Function → DashScope）。
 * 与用户 Key 直连通道（recognizeReport）互为双轨：无 Key 且同意云端处理时使用。
 * 结构化校验失败（OCRValidationError）自动重试一次，与直连通道行为一致；
 * 网络/HTTP/额度错误不重试，也不扣本地计数。
 */
export async function recognizeReportViaTrial(
  imageDataUrl: string,
  signal?: AbortSignal,
): Promise<{ result: OCRResult; remaining: number }> {
  // UI 层应先弹同意弹窗；这里做防御性检查
  if (!hasCloudConsent()) {
    throw new Error('缺少有效的云端处理同意');
  }
  const url = getPlatformTrialOcrApiUrl();
  if (!url) {
    throw new Error('平台试用服务未配置');
  }
  const deviceHash = await getDeviceHash();

  try {
    return await requestTrialOcr(url, deviceHash, imageDataUrl, signal);
  } catch (e) {
    if (!(e instanceof OCRValidationError)) throw e;
    return requestTrialOcr(url, deviceHash, imageDataUrl, signal);
  }
}

async function requestTrialOcr(
  url: string,
  deviceHash: string,
  imageDataUrl: string,
  signal?: AbortSignal,
): Promise<{ result: OCRResult; remaining: number }> {
  let resp: Response;
  try {
    resp = await fetch(url, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({
        imageDataUrl,
        deviceHash,
        consentVersion: CLOUD_CONSENT_VERSION,
      }),
      signal,
    });
  } catch (error) {
    if (error instanceof DOMException && error.name === 'AbortError') throw error;
    throw new Error('免费试用服务连接失败，请检查网络后重试');
  }

  let data: TrialOcrResponse = {};
  try {
    data = (await resp.json()) as TrialOcrResponse;
  } catch {
    // 由下面统一生成用户可读错误
  }

  if (!resp.ok) {
    // 错误路径一律不扣本地计数（本地计数只跟随服务端成功的 remaining 回写）
    if (resp.status === 502 && data.retriable) {
      // 模型返回格式异常：抛 OCRValidationError 交给上层自动重试一次
      throw new OCRValidationError(data.error || '识别结果格式异常', data.content || '');
    }
    if (resp.status === 401 || resp.status === 403) {
      throw new Error(data.error || '平台试用凭证无效，请联系管理员');
    }
    if (resp.status === 429) {
      throw new Error(data.error || '免费试用次数已用完，请在设置页填入通义千问 API Key');
    }
    if (resp.status === 504) {
      throw new Error(data.error || '识别服务超时，请稍后重试');
    }
    throw new Error(data.error || '平台试用服务暂不可用，请稍后重试');
  }

  if (typeof data.content !== 'string' || !data.content.trim()) {
    throw new OCRValidationError('免费试用服务未返回识别内容', '');
  }

  // 与直连通道共用同一套清洗 + zod 校验；失败同样交给上层重试一次
  const result = parseOcrResponse(data.content);

  const remaining =
    typeof data.remaining === 'number' && Number.isFinite(data.remaining)
      ? Math.max(0, Math.min(getPlatformTrialTotal(), Math.round(data.remaining)))
      : 0;
  // 服务端是额度真源：成功后用 remaining 回写本地显示
  setPlatformTrialUsed(getPlatformTrialTotal() - remaining);

  return { result, remaining };
}
