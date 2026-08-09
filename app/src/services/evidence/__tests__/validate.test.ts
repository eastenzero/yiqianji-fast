import { describe, expect, it } from 'vitest';
import type { SourceFact } from '@/types';
import { EVIDENCE_SOURCES } from '../sources';
import { validateClaims } from '../validate';
import {
  assembleV1Fields,
  buildFallbackClaims,
  buildMarkdownFromClaims,
  collectFactSnapshot,
  collectReferences,
} from '../fallback';

const FACTS: SourceFact[] = [
  { id: 'fact:patient:p1', kind: 'patient', text: '患者基本情况：性别男；年龄段 40–49岁；慢病标签：高血压' },
  { id: 'fact:symptom:s1', kind: 'symptom', text: '2026-07-20 08:00 症状「头晕」，程度 3/5', factDate: 1, refRecordId: 's1' },
  { id: 'fact:vital-stats:bp', kind: 'vital-stats', text: '血压共记录 6 次，收缩压均值 130 mmHg，收缩压趋势：上升' },
  {
    id: 'fact:report-item:rep_1:0',
    kind: 'report-item',
    text: '2026-07-20 报告《血常规》指标「血红蛋白」：180g/L（参考范围 130-175），标记偏高',
    refReportId: 'rep_1',
  },
];

describe('validateClaims', () => {
  it('合法 claim 通过并补 claim_<n> ID', () => {
    const { claims, dropped } = validateClaims(
      [
        { section: 'symptoms', text: '近两周头晕 1 次', factIds: ['fact:symptom:s1'], sourceIds: [] },
        { section: 'vitalsTrend', text: '血压升高是一般背景', factIds: ['fact:vital-stats:bp'], sourceIds: ['src-csh-2024'] },
      ],
      FACTS,
      EVIDENCE_SOURCES,
    );
    expect(dropped).toEqual([]);
    expect(claims).toHaveLength(2);
    expect(claims[0].id).toBe('claim_1');
    expect(claims[1].id).toBe('claim_2');
    expect(claims[1].sourceIds).toEqual(['src-csh-2024']);
  });

  it('未知 factId / sourceId 移除并记录原因', () => {
    const { claims, dropped } = validateClaims(
      [
        { section: 'symptoms', text: 'A', factIds: ['fact:symptom:nope'], sourceIds: [] },
        { section: 'vitalsTrend', text: 'B', factIds: [], sourceIds: ['src-unknown'] },
      ],
      FACTS,
      EVIDENCE_SOURCES,
    );
    expect(claims).toEqual([]);
    expect(dropped).toHaveLength(2);
    expect(dropped[0].reason).toContain('未知事实 ID');
    expect(dropped[1].reason).toContain('未知来源 ID');
  });

  it('零 ID claim 移除', () => {
    const { claims, dropped } = validateClaims(
      [{ section: 'symptoms', text: '无依据的结论', factIds: [], sourceIds: [] }],
      FACTS,
      EVIDENCE_SOURCES,
    );
    expect(claims).toEqual([]);
    expect(dropped[0].reason).toContain('缺少事实或来源 ID');
  });

  it('非法 section 移除', () => {
    const { claims, dropped } = validateClaims(
      [{ section: 'diagnosis', text: '诊断为高血压', factIds: ['fact:symptom:s1'], sourceIds: [] }],
      FACTS,
      EVIDENCE_SOURCES,
    );
    expect(claims).toEqual([]);
    expect(dropped[0].reason).toContain('非法 section');
  });

  it('含「待核对」表述移除', () => {
    const { claims, dropped } = validateClaims(
      [{ section: 'reportHighlights', text: '血红蛋白 180 待核对', factIds: ['fact:report-item:rep_1:0'], sourceIds: [] }],
      FACTS,
      EVIDENCE_SOURCES,
    );
    expect(claims).toEqual([]);
    expect(dropped[0].reason).toContain('待核对');
  });

  it('空 text / 非数组输入移除', () => {
    const r1 = validateClaims([{ section: 'symptoms', text: '  ', factIds: ['fact:symptom:s1'], sourceIds: [] }], FACTS, EVIDENCE_SOURCES);
    expect(r1.claims).toEqual([]);
    expect(r1.dropped[0].reason).toContain('text 为空');
    const r2 = validateClaims(undefined, FACTS, EVIDENCE_SOURCES);
    expect(r2.claims).toEqual([]);
    expect(r2.dropped[0].reason).toContain('不是 claims 数组');
  });
});

describe('程序化兜底与组装（fallback）', () => {
  it('兜底 claims 全部自带有效 factIds（校验层零移除）', () => {
    const claims = buildFallbackClaims(FACTS);
    expect(claims.length).toBeGreaterThan(0);
    for (const c of claims) {
      expect(c.factIds.length + c.sourceIds.length).toBeGreaterThan(0);
    }
    const { dropped } = validateClaims(claims, FACTS, EVIDENCE_SOURCES);
    expect(dropped).toEqual([]);
  });

  it('兜底覆盖主诉/症状/趋势/报告/关注点分区', () => {
    const claims = buildFallbackClaims(FACTS);
    const sections = new Set(claims.map((c) => c.section));
    expect(sections).toContain('chiefComplaint');
    expect(sections).toContain('symptoms');
    expect(sections).toContain('vitalsTrend');
    expect(sections).toContain('reportHighlights');
    expect(sections).toContain('focusPoints'); // 趋势上升 → 关注点
  });

  it('assembleV1Fields / buildMarkdownFromClaims 输出非空', () => {
    const claims = buildFallbackClaims(FACTS);
    const v1 = assembleV1Fields(claims);
    expect(v1.chiefComplaint).toBeTruthy();
    expect(v1.symptoms).toBeTruthy();
    expect(v1.vitalsTrend).toBeTruthy();
    expect(v1.reportHighlights).toBeTruthy();
    expect(v1.focusPoints.length).toBeGreaterThan(0);

    const md = buildMarkdownFromClaims(claims);
    expect(md).toContain('# 就诊前摘要');
    expect(md).toContain('## 症状详情');
    expect(md).toContain('（依据：');
  });

  it('collectReferences / collectFactSnapshot 按实际引用收集', () => {
    const claims = [
      { id: 'claim_1', section: 'vitalsTrend' as const, text: 'A', factIds: ['fact:vital-stats:bp'], sourceIds: ['src-csh-2024'] },
      { id: 'claim_2', section: 'symptoms' as const, text: 'B', factIds: ['fact:symptom:s1'], sourceIds: ['src-csh-2024'] },
    ];
    expect(collectReferences(claims)).toEqual(['src-csh-2024']);
    const snapshot = collectFactSnapshot(claims, FACTS).map((f) => f.id);
    expect(snapshot.sort()).toEqual(['fact:symptom:s1', 'fact:vital-stats:bp']);
  });
});
