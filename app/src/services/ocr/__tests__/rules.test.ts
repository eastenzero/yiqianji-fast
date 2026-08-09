import { describe, expect, it } from 'vitest';
import { parseReferenceRange, parseNumericValue, verifyItem } from '../rules';

describe('parseReferenceRange', () => {
  it.each([
    ['3.5-5.3', { low: 3.5, high: 5.3 }],
    ['3.5~5.3', { low: 3.5, high: 5.3 }],
    ['3.5–5.3', { low: 3.5, high: 5.3 }],
    ['3.5—5.3', { low: 3.5, high: 5.3 }],
    ['3.5 - 5.3', { low: 3.5, high: 5.3 }],
  ])('区间 %s', (input, expected) => {
    expect(parseReferenceRange(input)).toEqual(expected);
  });

  it.each([
    ['<6.1', { low: null, high: 6.1 }],
    ['≤40', { low: null, high: 40 }],
    ['<=40', { low: null, high: 40 }],
    ['>3', { low: 3, high: null }],
    ['>=3', { low: 3, high: null }],
    ['≥3', { low: 3, high: null }],
  ])('阈值 %s', (input, expected) => {
    expect(parseReferenceRange(input)).toEqual(expected);
  });

  it('百分比与负数', () => {
    expect(parseReferenceRange('50%-70%')).toEqual({ low: 50, high: 70 });
    expect(parseReferenceRange('-0.3-0.3')).toEqual({ low: -0.3, high: 0.3 });
  });

  it('纯文字返回 null', () => {
    expect(parseReferenceRange('阴性')).toBeNull();
    expect(parseReferenceRange('')).toBeNull();
    expect(parseReferenceRange('未见异常')).toBeNull();
  });
});

describe('parseNumericValue', () => {
  it('常规数值与比较符', () => {
    expect(parseNumericValue('5.3')).toBe(5.3);
    expect(parseNumericValue('<5')).toBe(5);
    expect(parseNumericValue('>10')).toBe(10);
  });

  it('千分位逗号与科学计数', () => {
    expect(parseNumericValue('1,200')).toBe(1200);
    expect(parseNumericValue('1.2e3')).toBe(1200);
  });

  it('失败返回 null', () => {
    expect(parseNumericValue('abc')).toBeNull();
    expect(parseNumericValue('阴性')).toBeNull();
    expect(parseNumericValue('')).toBeNull();
  });
});

describe('verifyItem', () => {
  it('正常且可解析 → auto', () => {
    const outcome = verifyItem({
      name: '白细胞',
      value: '5.3',
      unit: '10^9/L',
      reference: '3.5-9.5',
      abnormal: 'normal',
    });
    expect(outcome).toEqual({ status: 'auto' });
  });

  it('异常且模型与规则一致 → pending「异常指标需确认」', () => {
    const outcome = verifyItem({
      name: '血红蛋白',
      value: '180',
      unit: 'g/L',
      reference: '130-175',
      abnormal: 'high',
    });
    expect(outcome.status).toBe('pending');
    if (outcome.status === 'pending') {
      expect(outcome.reason).toBe('异常指标需确认');
      expect(outcome.ruleAbnormal).toBe('high');
    }
  });

  it('模型 high 规则 normal → 冲突 pending', () => {
    const outcome = verifyItem({
      name: '血小板',
      value: '200',
      unit: '10^9/L',
      reference: '125-350',
      abnormal: 'high',
    });
    expect(outcome.status).toBe('pending');
    if (outcome.status === 'pending') {
      expect(outcome.reason).toContain('冲突');
      expect(outcome.ruleAbnormal).toBe('normal');
    }
  });

  it('缺单位 → pending「缺少单位」', () => {
    const outcome = verifyItem({
      name: '血糖',
      value: '5.0',
      unit: '',
      reference: '3.9-6.1',
      abnormal: 'normal',
    });
    expect(outcome.status).toBe('pending');
    if (outcome.status === 'pending') expect(outcome.reason).toBe('缺少单位');
  });

  it('数值无法解析 → pending', () => {
    const outcome = verifyItem({
      name: '尿蛋白',
      value: '微量',
      unit: '',
      reference: '阴性',
      abnormal: 'normal',
    });
    expect(outcome.status).toBe('pending');
    if (outcome.status === 'pending') expect(outcome.reason).toContain('无法本地解析');
  });

  it('定性阴性 + 模型 normal → auto', () => {
    expect(
      verifyItem({ name: '尿蛋白', value: '阴性', reference: '阴性', abnormal: 'normal' })
        .status,
    ).toBe('auto');
    expect(
      verifyItem({ name: 'HIV', value: 'negative', abnormal: 'normal' }).status,
    ).toBe('auto');
    expect(verifyItem({ name: '潜血', value: '(-)', abnormal: 'normal' }).status).toBe('auto');
  });

  it('阈值型参考范围：> 判定 low', () => {
    const outcome = verifyItem({
      name: '睾酮',
      value: '2',
      unit: 'nmol/L',
      reference: '>3',
      abnormal: 'low',
    });
    expect(outcome.status).toBe('pending');
    if (outcome.status === 'pending') expect(outcome.ruleAbnormal).toBe('low');
  });
});
