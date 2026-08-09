/**
 * 平台试用共享额度（Edge Function 版）
 *
 * OCR（cloud-functions/api/trial-ocr.js）与摘要（本目录 trial-summary.js）
 * 共用同一个 Blob store `trial-quota`、同一 key 规则（quota/<deviceHash>）、
 * 同一上限（5 次）。cloud-functions 目录运行时独立，那边保留一份等价实现，
 * 改动时两份需保持同步。
 *
 * Blob 使用强一致读取。存储不可用时由调用方返回 503（fail-closed），
 * 避免绕过五次额度并持续消耗平台 Key。
 */

export const TRIAL_QUOTA_LIMIT = 5;
export const DEVICE_HASH_PATTERN = /^[a-f0-9]{64}$/;

const STORE_NAME = 'trial-quota';

export function isValidDeviceHash(value) {
  return typeof value === 'string' && DEVICE_HASH_PATTERN.test(value);
}

export function quotaKey(deviceHash) {
  return `quota/${deviceHash}`;
}

async function getQuotaStore() {
  const mod = await import('@edgeone/pages-blob');
  return mod.getStore({ name: STORE_NAME, consistency: 'strong' });
}

/**
 * 基于给定 store 的额度检查/消费（store 注入便于测试）。
 * @returns {{ allowed: boolean, used: number, remaining: number }}
 */
export async function checkAndConsumeQuotaWithStore(store, deviceHash, { consume = false } = {}) {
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

/**
 * 检查（可选消费）deviceHash 的试用额度。
 * Blob 交互异常时 fail-open（允许请求、不计数）。
 */
export async function checkAndConsumeQuota(deviceHash, options = {}) {
  return checkAndConsumeQuotaWithStore(await getQuotaStore(), deviceHash, options);
}
