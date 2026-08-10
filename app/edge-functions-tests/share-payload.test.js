import { describe, expect, it } from 'vitest';
import {
  TOKEN_PATTERN,
  sanitizePayload,
  stripSensitiveKeys,
} from '../edge-functions/api/_share-payload.js';

function baseSummary(overrides = {}) {
  return {
    id: 'sum-1',
    patientId: 'patient-1',
    from: 1700000000000,
    to: 1700086400000,
    chiefComplaint: '晨起血压偏高',
    symptoms: '头晕',
    vitalsTrend: '血压均值 135/88',
    medications: '氨氯地平 5mg',
    lifestyle: '睡眠不足',
    reportHighlights: ' LDL 偏高 ',
    focusPoints: ['晨峰血压', '  单药控制不足  '],
    markdown: '# 完整 markdown 不应外发',
    createdAt: 1700086400000,
    updatedAt: 1700086400000,
    ...overrides,
  };
}

describe('sanitizePayload — v1 兼容', () => {
  it('v1 payload 保持既有 record 结构（patientName 始终存在）', () => {
    const result = sanitizePayload({ v: 1, patientName: ' 张三 ', summary: baseSummary() });
    expect(result).not.toBeNull();
    expect(result.v).toBe(1);
    expect(result.patientName).toBe('张三');
    expect(result.summary.id).toBe('shared-summary');
    expect(result.summary.patientId).toBe('shared');
    expect(result.summary.markdown).toBe('');
    expect(result.summary.reportHighlights).toBe('LDL 偏高');
    expect(result.summary.focusPoints).toEqual(['晨峰血压', '单药控制不足']);
  });

  it('v1 不带姓名时 patientName 为空字符串（历史行为）', () => {
    const result = sanitizePayload({ v: 1, summary: baseSummary() });
    expect(result.patientName).toBe('');
  });

  it('v1 保留阶段3 的 claims/factSnapshot/references 字段', () => {
    const result = sanitizePayload({
      v: 1,
      summary: baseSummary({
        schemaVersion: 2,
        claims: [
          { id: 'claim_1', section: 'chiefComplaint', text: '血压偏高', factIds: ['f1'], sourceIds: ['s1'] },
        ],
        references: ['src-csh-2024'],
        factSnapshot: [{ id: 'f1', kind: 'vital', text: '血压 135/88', factDate: 1700000000000 }],
        generatedBy: { provider: 'qwen', model: 'qwen3-max' },
      }),
    });
    expect(result.summary.schemaVersion).toBe(2);
    expect(result.summary.claims).toHaveLength(1);
    expect(result.summary.references).toEqual(['src-csh-2024']);
    expect(result.summary.factSnapshot).toHaveLength(1);
    expect(result.summary.generatedBy).toEqual({ provider: 'qwen', model: 'qwen3-max' });
  });
});

describe('sanitizePayload — v2 默认匿名', () => {
  it('v2 缺省不带 patientName key', () => {
    const result = sanitizePayload({ v: 2, summary: baseSummary() });
    expect(result.v).toBe(2);
    expect('patientName' in result).toBe(false);
  });

  it('v2 空白姓名视为匿名', () => {
    const result = sanitizePayload({ v: 2, patientName: '   ', summary: baseSummary() });
    expect('patientName' in result).toBe(false);
  });

  it('v2 带姓名时截断 40 字并 trim', () => {
    const result = sanitizePayload({ v: 2, patientName: ' 李四 ', summary: baseSummary() });
    expect(result.patientName).toBe('李四');

    const long = sanitizePayload({ v: 2, patientName: '张'.repeat(50), summary: baseSummary() });
    expect(long.patientName).toHaveLength(40);
  });
});

describe('sanitizePayload — 敏感字段净化', () => {
  it('递归移除 imageDataUrl / rawText，ocrMeta 与 sourceText 也不进入结果', () => {
    const result = sanitizePayload({
      v: 2,
      patientName: '王五',
      imageDataUrl: 'data:image/png;base64,xxx',
      rawText: 'OCR 原文',
      summary: baseSummary({
        imageDataUrl: 'data:image/png;base64,yyy',
        rawText: 'OCR 原文',
        ocrMeta: { model: 'qwen-vl' },
        factSnapshot: [
          {
            id: 'f1',
            kind: 'report-item',
            text: 'LDL 3.5',
            sourceText: '低密度脂蛋白 3.5',
            rawText: '嵌套原文',
            imageDataUrl: 'data:image/png;base64,zzz',
            refRecordId: 'local-record-id',
            refReportId: 'local-report-id',
          },
        ],
      }),
    });
    expect(result).not.toBeNull();
    const serialized = JSON.stringify(result);
    expect(serialized).not.toContain('imageDataUrl');
    expect(serialized).not.toContain('rawText');
    expect(serialized).not.toContain('ocrMeta');
    expect(serialized).not.toContain('sourceText');
    expect(serialized).not.toContain('local-record-id');
    expect(serialized).not.toContain('local-report-id');
    expect(serialized).not.toContain('base64');
    // factSnapshot 白名单字段仍保留
    expect(result.summary.factSnapshot).toEqual([{ id: 'f1', kind: 'report-item', text: 'LDL 3.5' }]);
  });

  it('stripSensitiveKeys 递归处理嵌套对象与数组', () => {
    const cleaned = stripSensitiveKeys({
      a: 1,
      imageDataUrl: 'x',
      nested: { rawText: 'y', keep: [{ imageDataUrl: 'z', ok: true }] },
    });
    expect(cleaned).toEqual({ a: 1, nested: { keep: [{ ok: true }] } });
  });
});

describe('sanitizePayload — 截断与拒绝', () => {
  it('超长字段按规则截断', () => {
    const result = sanitizePayload({
      v: 2,
      summary: baseSummary({ chiefComplaint: '主'.repeat(700) }),
    });
    expect(result.summary.chiefComplaint).toHaveLength(600);
  });

  it('focusPoints 最多 8 条且单条截断 200 字', () => {
    const result = sanitizePayload({
      v: 2,
      summary: baseSummary({ focusPoints: Array.from({ length: 12 }, (_, i) => `点${i}`) }),
    });
    expect(result.summary.focusPoints).toHaveLength(8);
  });

  it('非法 v 拒绝：v 缺失 / v:3 / 字符串 v', () => {
    expect(sanitizePayload({ summary: baseSummary() })).toBeNull();
    expect(sanitizePayload({ v: 3, summary: baseSummary() })).toBeNull();
    expect(sanitizePayload({ v: '2', summary: baseSummary() })).toBeNull();
  });

  it('summary 缺失或缺 from/to 拒绝', () => {
    expect(sanitizePayload({ v: 2 })).toBeNull();
    expect(sanitizePayload({ v: 2, summary: { ...baseSummary(), from: 0 } })).toBeNull();
    expect(sanitizePayload(null)).toBeNull();
    expect(sanitizePayload('x')).toBeNull();
  });
});

describe('TOKEN_PATTERN', () => {
  it('接受 12 位字母数字_- token', () => {
    expect(TOKEN_PATTERN.test('AbC123_-xyZ0')).toBe(true);
    expect(TOKEN_PATTERN.test('a'.repeat(12))).toBe(true);
  });

  it('拒绝长度不符或含非法字符的 token', () => {
    expect(TOKEN_PATTERN.test('short')).toBe(false);
    expect(TOKEN_PATTERN.test('a'.repeat(13))).toBe(false);
    expect(TOKEN_PATTERN.test('a'.repeat(11) + '!')).toBe(false);
    expect(TOKEN_PATTERN.test('')).toBe(false);
  });
});
