import { describe, expect, it } from 'vitest';
import {
  DEVICE_HASH_PATTERN,
  TRIAL_QUOTA_LIMIT,
  checkAndConsumeQuotaWithStore,
  isValidDeviceHash,
  quotaKey,
} from '../edge-functions/api/_quota.js';

const HASH = 'a'.repeat(64);

/** 内存版 Blob store，仅模拟 get/setJSON 接口 */
function memoryStore() {
  const map = new Map();
  return {
    async get(key) {
      return map.has(key) ? map.get(key) : null;
    },
    async setJSON(key, value) {
      map.set(key, value);
    },
  };
}

describe('trial quota 纯逻辑', () => {
  it('isValidDeviceHash 只接受 64 位小写 hex', () => {
    expect(isValidDeviceHash(HASH)).toBe(true);
    expect(isValidDeviceHash('abc')).toBe(false);
    expect(isValidDeviceHash('A'.repeat(64))).toBe(false);
    expect(isValidDeviceHash(undefined)).toBe(false);
    expect(DEVICE_HASH_PATTERN.test(HASH)).toBe(true);
  });

  it('quotaKey 规则与 OCR/摘要两端一致', () => {
    expect(quotaKey(HASH)).toBe(`quota/${HASH}`);
  });

  it('新设备：允许，remaining = 上限', async () => {
    const store = memoryStore();
    const res = await checkAndConsumeQuotaWithStore(store, HASH, { consume: false });
    expect(res).toEqual({ allowed: true, used: 0, remaining: TRIAL_QUOTA_LIMIT });
  });

  it('消费后 used+1，达到上限后拒绝', async () => {
    const store = memoryStore();
    for (let i = 1; i <= TRIAL_QUOTA_LIMIT; i += 1) {
      const res = await checkAndConsumeQuotaWithStore(store, HASH, { consume: true });
      expect(res.allowed).toBe(true);
      expect(res.used).toBe(i);
      expect(res.remaining).toBe(TRIAL_QUOTA_LIMIT - i);
    }
    const denied = await checkAndConsumeQuotaWithStore(store, HASH, { consume: false });
    expect(denied).toEqual({ allowed: false, used: TRIAL_QUOTA_LIMIT, remaining: 0 });
  });

  it('非法 used 记录按 0 处理', async () => {
    const store = memoryStore();
    await store.setJSON(quotaKey(HASH), { used: 'oops' });
    const res = await checkAndConsumeQuotaWithStore(store, HASH, { consume: false });
    expect(res).toEqual({ allowed: true, used: 0, remaining: TRIAL_QUOTA_LIMIT });
  });

  it('不同 deviceHash 额度互相独立', async () => {
    const store = memoryStore();
    const other = 'b'.repeat(64);
    await checkAndConsumeQuotaWithStore(store, HASH, { consume: true });
    const res = await checkAndConsumeQuotaWithStore(store, other, { consume: false });
    expect(res).toEqual({ allowed: true, used: 0, remaining: TRIAL_QUOTA_LIMIT });
  });
});
