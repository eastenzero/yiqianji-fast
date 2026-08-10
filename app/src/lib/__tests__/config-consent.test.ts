import { beforeEach, describe, expect, it, vi } from 'vitest';
import {
  CLOUD_CONSENT_VERSION,
  acceptCloudConsent,
  getCloudConsentVersion,
  getDeviceHash,
  getOCRApiKey,
  hasCloudConsent,
  hasValidOCRKey,
  revokeCloudConsent,
  setRuntimeConfig,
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

describe('云端处理同意', () => {
  beforeEach(() => {
    vi.stubGlobal('localStorage', new MemoryLocalStorage());
  });

  it('初始未同意', () => {
    expect(hasCloudConsent()).toBe(false);
    expect(getCloudConsentVersion()).toBeNull();
  });

  it('同意后版本匹配', () => {
    acceptCloudConsent();
    expect(getCloudConsentVersion()).toBe(CLOUD_CONSENT_VERSION);
    expect(hasCloudConsent()).toBe(true);
  });

  it('存储版本与当前版本不一致视为未同意', () => {
    localStorage.setItem(
      'yiqianji.cloud-consent.v1',
      JSON.stringify({ version: '2020-old-version', acceptedAt: '2020-01-01' }),
    );
    expect(hasCloudConsent()).toBe(false);
  });

  it('撤回后不再视为同意', () => {
    acceptCloudConsent();
    expect(hasCloudConsent()).toBe(true);
    revokeCloudConsent();
    expect(hasCloudConsent()).toBe(false);
    expect(getCloudConsentVersion()).toBeNull();
  });
});

describe('设备哈希', () => {
  beforeEach(() => {
    vi.stubGlobal('localStorage', new MemoryLocalStorage());
  });

  it('两次计算结果一致且为 64 位 hex', async () => {
    const a = await getDeviceHash();
    const b = await getDeviceHash();
    expect(a).toBe(b);
    expect(a).toMatch(/^[a-f0-9]{64}$/);
  });

  it('设备 ID 持久化（清空 consent 不影响哈希）', async () => {
    const a = await getDeviceHash();
    revokeCloudConsent();
    const b = await getDeviceHash();
    expect(a).toBe(b);
  });
});

describe('OCR 通义 Key 路由', () => {
  beforeEach(() => {
    vi.stubGlobal('localStorage', new MemoryLocalStorage());
  });

  it('主 Provider 为通义时允许复用主 Key', () => {
    setRuntimeConfig({ provider: 'qwen', qwenApiKey: 'sk-qwen-main', ocrUseSeparateKey: false });
    expect(getOCRApiKey()).toBe('sk-qwen-main');
    expect(hasValidOCRKey()).toBe(true);
  });

  it('主 Provider 非通义时不把其他厂商 Key 发给 DashScope', () => {
    setRuntimeConfig({ provider: 'openai', qwenApiKey: 'sk-openai-main', ocrUseSeparateKey: false });
    expect(getOCRApiKey()).toBe('');
    expect(hasValidOCRKey()).toBe(false);
  });

  it('任意主 Provider 都可使用独立通义 OCR Key', () => {
    setRuntimeConfig({
      provider: 'deepseek',
      qwenApiKey: 'sk-deepseek-main',
      ocrUseSeparateKey: true,
      ocrQwenApiKey: 'sk-qwen-ocr',
    });
    expect(getOCRApiKey()).toBe('sk-qwen-ocr');
    expect(hasValidOCRKey()).toBe(true);
  });
});
