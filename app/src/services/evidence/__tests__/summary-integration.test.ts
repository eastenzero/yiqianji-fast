import 'fake-indexeddb/auto';
import { beforeEach, describe, expect, it } from 'vitest';
import { db } from '@/services/storage';
import { generateConsultationSummary, parseClaimsJson } from '@/services/summary';
import { validateClaims } from '../validate';
import { buildSourceFacts } from '../facts';
import { EVIDENCE_SOURCES } from '../sources';
import { AIOutputTruncatedError, type IAIProvider } from '@/services/ai';
import type { MedicalReport, Patient, SymptomRecord, VitalRecord } from '@/types';

const DAY = 24 * 60 * 60 * 1000;

/** 依次返回给定文本的 stub AI Provider（最后一次后重复末条） */
function stubProvider(responses: string[]): IAIProvider & { callCount: () => number } {
  let calls = 0;
  return {
    name: 'stub',
    callCount: () => calls,
    complete: async () => responses[Math.min(calls++, responses.length - 1)],
  };
}

async function clearAll() {
  await Promise.all([
    db.patients.clear(),
    db.vitals.clear(),
    db.symptoms.clear(),
    db.medications.clear(),
    db.lifestyles.clear(),
    db.reports.clear(),
    db.summaries.clear(),
  ]);
}

async function seed(patientId: string) {
  const now = Date.now();
  const patient: Patient = {
    id: patientId,
    name: '测试患者',
    gender: 'male',
    birthday: '1980-01-01',
    conditions: ['高血压'],
    createdAt: now,
    updatedAt: now,
  };
  await db.patients.add(patient);

  const bgValues = [5.6, 5.8, 6.0, 6.8, 7.0, 7.2];
  for (let i = 0; i < bgValues.length; i += 1) {
    const v: VitalRecord = {
      id: `v${i}`,
      patientId,
      kind: 'bg',
      value: bgValues[i],
      unit: 'mmol/L',
      occurredAt: now - (10 - i) * DAY,
      createdAt: now,
      updatedAt: now,
    };
    await db.vitals.add(v);
  }

  const symptom: SymptomRecord = {
    id: 's1',
    patientId,
    title: '头晕',
    severity: 3,
    occurredAt: now - 2 * DAY,
    createdAt: now,
    updatedAt: now,
  };
  await db.symptoms.add(symptom);

  const report: MedicalReport = {
    id: 'rep_1',
    patientId,
    title: '血常规',
    examinedAt: now - 3 * DAY,
    items: [
      {
        name: '血红蛋白',
        value: '180',
        unit: 'g/L',
        reference: '130-175',
        abnormal: 'high',
        verificationStatus: 'confirmed',
      },
      {
        name: '血小板',
        value: '999',
        unit: '10^9/L',
        abnormal: 'high',
        verificationStatus: 'pending', // 未确认异常：不得进入摘要
      },
    ],
    createdAt: now,
    updatedAt: now,
  };
  await db.reports.add(report);
}

describe('generateConsultationSummary（v2 集成，fake-indexeddb）', () => {
  beforeEach(clearAll);

  it('AI 返回部分未知 ID：该 claim 被校验移除，summary.schemaVersion === 2 并入库', async () => {
    await seed('p_it1');
    const ai = stubProvider([
      JSON.stringify({
        claims: [
          {
            section: 'vitalsTrend',
            text: '血糖共记录 6 次，均值 6.4 mmol/L，趋势：上升',
            factIds: ['fact:vital-stats:bg'],
            sourceIds: ['src-cds-2024'],
          },
          { section: 'symptoms', text: '编造的无依据结论', factIds: ['fact:symptom:nope'], sourceIds: [] },
        ],
      }),
    ]);

    const summary = await generateConsultationSummary({ patientId: 'p_it1', days: 14, aiProvider: ai });

    expect(summary.schemaVersion).toBe(2);
    expect(summary.claims).toHaveLength(1);
    expect(summary.claims![0].text).toContain('血糖');
    expect(summary.claims![0].factIds).toEqual(['fact:vital-stats:bg']);
    expect(summary.references).toEqual(['src-cds-2024']);
    expect(summary.generatedBy).toEqual({ provider: 'stub', model: undefined });
    // v1 兼容字段由 claims 组装
    expect(summary.vitalsTrend).toContain('血糖');
    expect(summary.markdown).toContain('# 就诊前摘要');
    expect(summary.markdown).toContain('（依据：');
    // 事实快照只含被引用的事实，且不含 pending 报告项
    const snapshotIds = summary.factSnapshot!.map((f) => f.id);
    expect(snapshotIds).toEqual(['fact:vital-stats:bg']);
    expect(snapshotIds.some((id) => id.includes('rep_1:1'))).toBe(false);
    // 已持久化
    const stored = await db.summaries.get(summary.id);
    expect(stored?.schemaVersion).toBe(2);
    expect(stored?.claims).toHaveLength(1);
  });

  it('AI 两次都返回非 JSON：程序化兜底，claims 全部带有效 factIds', async () => {
    await seed('p_it2');
    const ai = stubProvider(['这不是 JSON', '仍然不是 JSON']);

    const summary = await generateConsultationSummary({ patientId: 'p_it2', days: 14, aiProvider: ai });

    expect(ai.callCount()).toBe(2); // 自动重试一次后走兜底
    expect(summary.schemaVersion).toBe(2);
    expect(summary.claims!.length).toBeGreaterThan(0);
    for (const c of summary.claims!) {
      expect(c.factIds.length + c.sourceIds.length).toBeGreaterThan(0);
    }
    // 兜底 claims 能通过校验层（factIds 全部真实存在）
    const facts = buildSourceFacts({
      patient: await db.patients.get('p_it2'),
      vitals: await db.vitals.where('patientId').equals('p_it2').toArray(),
      symptoms: await db.symptoms.where('patientId').equals('p_it2').toArray(),
      medications: [],
      lifestyles: [],
      reports: await db.reports.where('patientId').equals('p_it2').toArray(),
    });
    const { dropped } = validateClaims(summary.claims, facts, EVIDENCE_SOURCES);
    expect(dropped).toEqual([]);
    // v1 字段与 markdown 非空
    expect(summary.chiefComplaint).toBeTruthy();
    expect(summary.symptoms).toBeTruthy();
    expect(summary.vitalsTrend).toBeTruthy();
    expect(summary.reportHighlights).toContain('血红蛋白');
    expect(summary.reportHighlights).not.toContain('血小板'); // pending 项不进摘要
    expect(summary.markdown).toContain('# 就诊前摘要');
  });

  it('第一次输出非法、第二次合法：重试后采用 AI 结果', async () => {
    await seed('p_it3');
    const ai = stubProvider([
      'garbage',
      JSON.stringify({
        claims: [
          { section: 'symptoms', text: '近两周头晕 1 次，程度 3/5', factIds: ['fact:symptom:s1'], sourceIds: [] },
        ],
      }),
    ]);

    const summary = await generateConsultationSummary({ patientId: 'p_it3', days: 14, aiProvider: ai });

    expect(ai.callCount()).toBe(2);
    expect(summary.claims).toHaveLength(1);
    expect(summary.claims![0].text).toContain('头晕');
  });

  it('第一次输出被模型截断：不解析残缺 JSON，重试后采用完整结果', async () => {
    await seed('p_it4');
    let calls = 0;
    const ai: IAIProvider = {
      name: 'stub-truncated',
      complete: async (_messages, options) => {
        expect(options?.maxTokens).toBeUndefined();
        calls += 1;
        if (calls === 1) throw new AIOutputTruncatedError();
        return JSON.stringify({
          claims: [
            { section: 'symptoms', text: '近两周头晕 1 次，程度 3/5', factIds: ['fact:symptom:s1'], sourceIds: [] },
          ],
        });
      },
    };

    const summary = await generateConsultationSummary({ patientId: 'p_it4', days: 14, aiProvider: ai });

    expect(calls).toBe(2);
    expect(summary.claims).toHaveLength(1);
    expect(summary.claims![0].text).toContain('头晕');
  });
});

describe('parseClaimsJson', () => {
  it('容忍代码围栏与前后杂文本', () => {
    expect(parseClaimsJson('```json\n{"claims": []}\n```')).toEqual([]);
    expect(parseClaimsJson('前缀 {"claims":[{"section":"symptoms","text":"a","factIds":["f"],"sourceIds":[]}]} 后缀')).toHaveLength(1);
    expect(parseClaimsJson('not json')).toBeUndefined();
    expect(parseClaimsJson('{"other": 1}')).toBeUndefined();
  });
});
