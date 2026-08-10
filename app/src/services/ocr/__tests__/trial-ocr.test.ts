import { beforeEach, describe, expect, it, vi } from 'vitest';
import { recognizeReportViaTrial } from '../trial-ocr-provider';
import { OCRValidationError } from '../schema';
import {
  acceptCloudConsent,
  revokeCloudConsent,
  getPlatformTrialUsed,
  getPlatformTrialRemaining,
  CLOUD_CONSENT_VERSION,
} from '@/lib/config';

/** node 环境没有 localStorage，用内存实现 stub */
class MemoryLocalStorage {
  private map = new Map<string, string>();
  getItem(key: string) {
    return this.map.has(key) ? this.map.get(key)! : null;
  }
  setItem(key: string, value: string) {
    this.map.set(key, String(value));
  }
  removeItem(key: string) {
    this.map.delete(key);
  }
  clear() {
    this.map.clear();
  }
  key(index: number) {
    return Array.from(this.map.keys())[index] ?? null;
  }
  get length() {
    return this.map.size;
  }
}

const VALID_CONTENT = JSON.stringify({
  documentType: 'blood',
  title: '血常规检查报告',
  hospital: '示例医院',
  examinedAt: '2026-08-01',
  rawText: '白细胞 5.3 10^9/L 3.5-9.5',
  items: [
    {
      name: '白细胞',
      value: '5.3',
      unit: '10^9/L',
      reference: '3.5-9.5',
      abnormal: 'normal',
      sourceText: '白细胞 5.3 10^9/L 3.5-9.5',
    },
  ],
});

function okJson(body: unknown): Response {
  return new Response(JSON.stringify(body), {
    status: 200,
    headers: { 'content-type': 'application/json' },
  });
}

function errJson(status: number, body: unknown): Response {
  return new Response(JSON.stringify(body), {
    status,
    headers: { 'content-type': 'application/json' },
  });
}

const TRIAL_URL = 'https://trial.example/api/trial-ocr';

describe('recognizeReportViaTrial', () => {
  beforeEach(() => {
    vi.stubGlobal('localStorage', new MemoryLocalStorage());
    (import.meta.env as Record<string, string | undefined>).VITE_TRIAL_OCR_API_BASE = TRIAL_URL;
    acceptCloudConsent();
  });

  it('成功：返回解析结果并同步服务端 remaining 到本地显示', async () => {
    const fetchMock = vi.fn().mockResolvedValue(
      okJson({ content: VALID_CONTENT, remaining: 4 }),
    );
    vi.stubGlobal('fetch', fetchMock);

    const { result, remaining } = await recognizeReportViaTrial(
      'data:image/jpeg;base64,AAAA',
    );

    expect(result.items[0].name).toBe('白细胞');
    expect(result.title).toBe('血常规检查报告');
    expect(remaining).toBe(4);
    expect(fetchMock).toHaveBeenCalledTimes(1);
    // 本地显示按服务端 remaining 回写（总 5 - 余 4 = 用 1）
    expect(getPlatformTrialRemaining()).toBe(4);
    expect(getPlatformTrialUsed()).toBe(1);

    // 请求体带同意版本与 64 位设备哈希
    const body = JSON.parse((fetchMock.mock.calls[0][1] as RequestInit).body as string);
    expect(body.consentVersion).toBe(CLOUD_CONSENT_VERSION);
    expect(body.deviceHash).toMatch(/^[a-f0-9]{64}$/);
    expect(body.imageDataUrl).toBe('data:image/jpeg;base64,AAAA');
  });

  it('429 额度用尽：抛错且不扣本地计数', async () => {
    vi.stubGlobal(
      'fetch',
      vi.fn().mockResolvedValue(errJson(429, { error: '免费试用次数已用完', remaining: 0 })),
    );

    await expect(
      recognizeReportViaTrial('data:image/jpeg;base64,AAAA'),
    ).rejects.toThrow('免费试用次数已用完');
    expect(getPlatformTrialUsed()).toBe(0);
  });

  it('网络错误：抛错且不扣本地计数', async () => {
    vi.stubGlobal('fetch', vi.fn().mockRejectedValue(new TypeError('fetch failed')));

    await expect(
      recognizeReportViaTrial('data:image/jpeg;base64,AAAA'),
    ).rejects.toThrow('免费试用服务连接失败');
    expect(getPlatformTrialUsed()).toBe(0);
  });

  it('retriable 格式失败：自动重试一次后成功', async () => {
    const fetchMock = vi
      .fn()
      .mockResolvedValueOnce(errJson(502, { error: '识别结果格式异常', retriable: true }))
      .mockResolvedValueOnce(okJson({ content: VALID_CONTENT, remaining: 3 }));
    vi.stubGlobal('fetch', fetchMock);

    const { result, remaining } = await recognizeReportViaTrial(
      'data:image/jpeg;base64,AAAA',
    );

    expect(fetchMock).toHaveBeenCalledTimes(2);
    expect(result.items).toHaveLength(1);
    expect(remaining).toBe(3);
    expect(getPlatformTrialRemaining()).toBe(3);
  });

  it('retriable 重试仍失败：抛 OCRValidationError 且不扣本地计数', async () => {
    const fetchMock = vi
      .fn()
      .mockImplementation(() =>
        Promise.resolve(errJson(502, { error: '识别结果格式异常', retriable: true })),
      );
    vi.stubGlobal('fetch', fetchMock);

    await expect(
      recognizeReportViaTrial('data:image/jpeg;base64,AAAA'),
    ).rejects.toBeInstanceOf(OCRValidationError);
    expect(fetchMock).toHaveBeenCalledTimes(2);
    expect(getPlatformTrialUsed()).toBe(0);
  });

  it('缺少云端处理同意：直接抛错，不发请求', async () => {
    revokeCloudConsent();
    const fetchMock = vi.fn();
    vi.stubGlobal('fetch', fetchMock);

    await expect(
      recognizeReportViaTrial('data:image/jpeg;base64,AAAA'),
    ).rejects.toThrow('缺少有效的云端处理同意');
    expect(fetchMock).not.toHaveBeenCalled();
  });
});
