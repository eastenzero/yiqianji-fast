import { describe, expect, it } from 'vitest';
import { isValidOcrJson } from '../cloud-functions/api/trial-ocr.js';

describe('trial OCR 服务端结构校验', () => {
  it('合法指标或非报告原文可通过', () => {
    expect(
      isValidOcrJson(JSON.stringify({
        rawText: '白细胞 5.3',
        items: [{ name: '白细胞', value: '5.3' }],
      })),
    ).toBe(true);
    expect(isValidOcrJson('{"rawText":"普通图片文字","items":[]}')).toBe(true);
  });

  it('缺 name/value、空结果或非法 JSON 不通过，避免先扣额度', () => {
    expect(isValidOcrJson('{"rawText":"x","items":[{"value":"5.3"}]}')).toBe(false);
    expect(isValidOcrJson('{"rawText":"","items":[]}')).toBe(false);
    expect(isValidOcrJson('not json')).toBe(false);
  });
});
