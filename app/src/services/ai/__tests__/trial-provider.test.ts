import { afterEach, describe, expect, it, vi } from 'vitest';
import { AIOutputTruncatedError } from '../types';
import { PlatformTrialProvider } from '../trial-provider';

describe('PlatformTrialProvider', () => {
  afterEach(() => {
    vi.unstubAllGlobals();
  });

  it('平台代理返回 length 时抛出截断错误并保留未扣减额度', async () => {
    vi.stubGlobal(
      'fetch',
      vi.fn().mockResolvedValue(
        new Response(
          JSON.stringify({
            content: '{"claims":[',
            finishReason: 'length',
            remaining: 5,
          }),
          { status: 200, headers: { 'content-type': 'application/json' } },
        ),
      ),
    );
    const provider = new PlatformTrialProvider(
      'https://trial.example/api/trial-summary',
      'a'.repeat(64),
    );

    await expect(
      provider.complete([{ role: 'user', content: '生成摘要' }], { maxTokens: 4096 }),
    ).rejects.toBeInstanceOf(AIOutputTruncatedError);
    expect(provider.lastRemaining).toBe(5);
  });
});
