import { afterEach, describe, expect, it, vi } from 'vitest';
import { AIOutputTruncatedError } from '../types';
import { QwenProvider } from '../qwen-provider';

describe('QwenProvider', () => {
  afterEach(() => {
    vi.unstubAllGlobals();
  });

  it('JSON 模式关闭思考、遵循官方建议不设置 max_tokens，并识别 length 截断', async () => {
    const fetchMock = vi.fn().mockResolvedValue(
      new Response(
        JSON.stringify({
          choices: [{
            message: { content: '{"claims":[' },
            finish_reason: 'length',
          }],
        }),
        { status: 200, headers: { 'content-type': 'application/json' } },
      ),
    );
    vi.stubGlobal('fetch', fetchMock);
    const provider = new QwenProvider({ apiKey: 'test-key' });

    await expect(
      provider.complete(
        [{ role: 'user', content: '生成摘要' }],
        { maxTokens: 4096, responseJson: true },
      ),
    ).rejects.toBeInstanceOf(AIOutputTruncatedError);

    const request = fetchMock.mock.calls[0][1] as RequestInit;
    const body = JSON.parse(request.body as string);
    expect(body).not.toHaveProperty('max_tokens');
    expect(body.response_format).toEqual({ type: 'json_object' });
    expect(body.enable_thinking).toBe(false);
  });

  it('finish_reason=stop 时返回完整内容', async () => {
    const fetchMock = vi.fn().mockResolvedValue(
        new Response(
          JSON.stringify({
            choices: [{
              message: { content: '{"claims":[]}' },
              finish_reason: 'stop',
            }],
          }),
          { status: 200, headers: { 'content-type': 'application/json' } },
        ),
    );
    vi.stubGlobal('fetch', fetchMock);
    const provider = new QwenProvider({ apiKey: 'test-key' });

    await expect(
      provider.complete([{ role: 'user', content: '生成摘要' }], { responseJson: true }),
    ).resolves.toBe('{"claims":[]}');
  });

  it('自定义 OpenAI 兼容地址不携带通义私有参数', async () => {
    const fetchMock = vi.fn().mockResolvedValue(
      new Response(
        JSON.stringify({
          choices: [{ message: { content: '{"claims":[]}' }, finish_reason: 'stop' }],
        }),
        { status: 200, headers: { 'content-type': 'application/json' } },
      ),
    );
    vi.stubGlobal('fetch', fetchMock);
    const provider = new QwenProvider({
      apiKey: 'test-key',
      baseUrl: 'https://openai-compatible.example/v1',
    });

    await provider.complete(
      [{ role: 'user', content: '生成摘要' }],
      { responseJson: true },
    );

    const request = fetchMock.mock.calls[0][1] as RequestInit;
    const body = JSON.parse(request.body as string);
    expect(body.response_format).toEqual({ type: 'json_object' });
    expect(body).not.toHaveProperty('enable_thinking');
  });
});
