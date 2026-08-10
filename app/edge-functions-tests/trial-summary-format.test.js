import { describe, expect, it } from 'vitest';
import {
  buildQwenRequestPayload,
  isValidStructuredSummary,
  onRequestPost,
  sanitizeMessages,
} from '../edge-functions/api/trial-summary.js';

const messages = [
  { role: 'system', content: '只输出 JSON' },
  {
    role: 'user',
    content: '- fact:vital:v1：血压 130/80\n- src-csh-2024：高血压指南',
  },
];

describe('trial summary 服务端结构校验', () => {
  it('结构化输出遵循百炼建议，不设置 max_tokens', () => {
    const payload = buildQwenRequestPayload({
      messages,
      temperature: 0.3,
      responseJson: true,
    });
    expect(payload).not.toHaveProperty('max_tokens');
    expect(payload.response_format).toEqual({ type: 'json_object' });
    expect(payload.enable_thinking).toBe(false);
  });

  it('平台代理允许合计 8 万字符，并在进入模型前拒绝更大的输入', () => {
    expect(sanitizeMessages([{ role: 'user', content: '中'.repeat(79_900) }])).toHaveLength(1);
    expect(sanitizeMessages([{ role: 'user', content: '中'.repeat(80_001) }])).toBeNull();
    expect(sanitizeMessages([
      { role: 'system', content: '中'.repeat(40_001) },
      { role: 'user', content: '中'.repeat(40_000) },
    ])).toBeNull();
  });

  it('只接受引用本次请求事实/来源 ID 的 claims', () => {
    expect(
      isValidStructuredSummary(
        JSON.stringify({
          claims: [{
            section: 'vitalsTrend',
            text: '记录显示血压 130/80',
            factIds: ['fact:vital:v1'],
            sourceIds: ['src-csh-2024'],
          }],
        }),
        messages,
      ),
    ).toBe(true);
    expect(
      isValidStructuredSummary(
        JSON.stringify({
          claims: [{
            section: 'vitalsTrend',
            text: '编造内容',
            factIds: ['fact:vital:unknown'],
            sourceIds: [],
          }],
        }),
        messages,
      ),
    ).toBe(false);
  });

  it('非法 JSON、空 claims、无依据 claim 不通过', () => {
    expect(isValidStructuredSummary('not json', messages)).toBe(false);
    expect(isValidStructuredSummary('{"claims":[]}', messages)).toBe(false);
    expect(
      isValidStructuredSummary(
        '{"claims":[{"section":"symptoms","text":"无依据","factIds":[],"sourceIds":[]}]}',
        messages,
      ),
    ).toBe(false);
  });

  it('缺少 deviceHash 直接拒绝，不会进入模型调用', async () => {
    const response = await onRequestPost({
      request: new Request('https://example.test/api/trial-summary', {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({ messages, responseJson: true }),
      }),
      env: { QWEN_TRIAL_API_KEY: 'test-key' },
    });
    expect(response.status).toBe(400);
    await expect(response.json()).resolves.toMatchObject({ error: '设备标识无效' });
  });
});
