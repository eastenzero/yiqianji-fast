import { describe, expect, it } from 'vitest';
import {
  cleanModelJson,
  ocrResultSchema,
  OCRValidationError,
} from '../schema';
import { parseOcrResponse } from '../qwen-vl-provider';

describe('cleanModelJson', () => {
  it('剥掉 ```json 代码块包裹', () => {
    const raw = '```json\n{"a": 1}\n```';
    expect(cleanModelJson(raw)).toBe('{"a": 1}');
  });

  it('截取第一个 { 到最后一个 }，容忍前后废话', () => {
    const raw = '好的，结果如下：\n{"a": 1}\n以上。';
    expect(cleanModelJson(raw)).toBe('{"a": 1}');
  });

  it('没有花括号时原样返回', () => {
    expect(cleanModelJson('hello')).toBe('hello');
  });
});

describe('ocrResultSchema', () => {
  it('合法 JSON 通过并补默认值', () => {
    const parsed = ocrResultSchema.parse({
      title: '血常规',
      items: [{ name: '白细胞', value: '5.3' }],
    });
    expect(parsed.documentType).toBe('other');
    expect(parsed.hospital).toBe('');
    expect(parsed.items[0].unit).toBe('');
    expect(parsed.items[0].abnormal).toBe('normal');
    expect(parsed.items[0].sourceText).toBe('');
  });

  it('abnormal 非法值由 catch 兜底为 normal', () => {
    const parsed = ocrResultSchema.parse({
      rawText: 'x',
      items: [{ name: '血红蛋白', value: '160', abnormal: 'very-high' }],
    });
    expect(parsed.items[0].abnormal).toBe('normal');
  });

  it('documentType 非法值兜底为 other', () => {
    const parsed = ocrResultSchema.parse({ rawText: 'x', documentType: 'xray' });
    expect(parsed.documentType).toBe('other');
  });

  it('item 缺 name 时数组级 catch 降级为空数组（parseOcrResponse 会进一步判失败）', () => {
    const result = ocrResultSchema.safeParse({
      rawText: 'x',
      items: [{ value: '5.3' }],
    });
    expect(result.success).toBe(true);
    if (result.success) expect(result.data.items).toEqual([]);
  });
});

describe('parseOcrResponse', () => {
  it('带 markdown 包裹的合法返回解析成功', () => {
    const content =
      '```json\n{"documentType":"blood","title":"血常规","rawText":"...","items":[{"name":"白细胞","value":"5.3","unit":"10^9/L","reference":"3.5-9.5","abnormal":"normal","sourceText":"白细胞 5.3"}]}\n```';
    const result = parseOcrResponse(content);
    expect(result.documentType).toBe('blood');
    expect(result.items).toHaveLength(1);
  });

  it('完全无法 JSON.parse 时抛 OCRValidationError（含 raw）', () => {
    expect(() => parseOcrResponse('这不是 JSON')).toThrow(OCRValidationError);
    try {
      parseOcrResponse('这不是 JSON');
    } catch (e) {
      expect(e).toBeInstanceOf(OCRValidationError);
      expect((e as OCRValidationError).raw).toBe('这不是 JSON');
    }
  });

  it('items 为空且 rawText 为空视为失败', () => {
    expect(() => parseOcrResponse('{"items":[],"rawText":""}')).toThrow(OCRValidationError);
  });

  it('items 元素缺 name 时校验失败', () => {
    expect(() =>
      parseOcrResponse('{"rawText":"x","items":[{"value":"5.3"}]}'),
    ).toThrow(OCRValidationError);
  });
});
