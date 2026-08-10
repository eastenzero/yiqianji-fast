import { describe, expect, it } from 'vitest';
import type { MedicalReport, Patient, SymptomRecord, VitalRecord } from '@/types';
import {
  ageBand,
  buildSourceFacts,
  computeSummaryStats,
  computeTrend,
  computeVitalStats,
  isVerifiableItem,
} from '../facts';

const T0 = Date.UTC(2026, 6, 20, 8, 0, 0); // 2026-07-20 08:00 UTC
const DAY = 24 * 60 * 60 * 1000;

function makeVital(id: string, kind: VitalRecord['kind'], value: VitalRecord['value'], offsetDays: number): VitalRecord {
  return {
    id,
    patientId: 'p1',
    kind,
    value,
    unit: kind === 'bp' ? 'mmHg' : 'mmol/L',
    occurredAt: T0 + offsetDays * DAY,
    createdAt: T0,
    updatedAt: T0,
  };
}

function makeReport(items: MedicalReport['items']): MedicalReport {
  return {
    id: 'rep_1',
    patientId: 'p1',
    title: '血常规',
    examinedAt: T0,
    items,
    createdAt: T0,
    updatedAt: T0,
  };
}

describe('buildSourceFacts', () => {
  it('同一输入两次生成，ID 完全一致（稳定 ID）', () => {
    const input = {
      vitals: [makeVital('v1', 'bg', 6.1, 0)],
      symptoms: [
        {
          id: 's1', patientId: 'p1', title: '头晕', severity: 3 as const,
          occurredAt: T0, createdAt: T0, updatedAt: T0,
        } satisfies SymptomRecord,
      ],
      medications: [
        { id: 'm1', patientId: 'p1', name: '二甲双胍', dosage: '500mg', frequency: 'bid', takenAt: T0, createdAt: T0, updatedAt: T0 },
      ],
      lifestyles: [
        { id: 'l1', patientId: 'p1', kind: 'exercise' as const, content: '快走 30 分钟', occurredAt: T0, createdAt: T0, updatedAt: T0 },
      ],
      reports: [makeReport([{ name: '白细胞', value: '5.3' }])],
    };
    const a = buildSourceFacts(input).map((f) => f.id);
    const b = buildSourceFacts(input).map((f) => f.id);
    expect(a).toEqual(b);
    expect(a).toContain('fact:vital:v1');
    expect(a).toContain('fact:symptom:s1');
    expect(a).toContain('fact:med:m1');
    expect(a).toContain('fact:lifestyle:l1');
    expect(a).toContain('fact:report-item:rep_1:0');
    expect(a).toContain('fact:vital-stats:bg');
  });

  it('pending 报告指标不生成事实，auto/confirmed/corrected/undefined 生成', () => {
    const report = makeReport([
      { name: 'A', value: '1' }, // 旧数据 undefined
      { name: 'B', value: '2', verificationStatus: 'auto' },
      { name: 'C', value: '3', verificationStatus: 'confirmed' },
      { name: 'D', value: '4', verificationStatus: 'corrected' },
      { name: 'E', value: '5', verificationStatus: 'pending' },
    ]);
    const facts = buildSourceFacts({ vitals: [], symptoms: [], medications: [], lifestyles: [], reports: [report] });
    const ids = facts.map((f) => f.id);
    expect(ids).toContain('fact:report-item:rep_1:0');
    expect(ids).toContain('fact:report-item:rep_1:1');
    expect(ids).toContain('fact:report-item:rep_1:2');
    expect(ids).toContain('fact:report-item:rep_1:3');
    expect(ids).not.toContain('fact:report-item:rep_1:4');
    // 已确认异常项文本包含报告标题/日期/指标/异常标记
    const abnormal = makeReport([
      { name: '血红蛋白', value: '180', unit: 'g/L', reference: '130-175', abnormal: 'high', verificationStatus: 'confirmed' },
    ]);
    const [fact] = buildSourceFacts({ vitals: [], symptoms: [], medications: [], lifestyles: [], reports: [abnormal] });
    expect(fact.text).toContain('血常规');
    expect(fact.text).toContain('血红蛋白');
    expect(fact.text).toContain('180g/L');
    expect(fact.text).toContain('130-175');
    expect(fact.text).toContain('标记偏高');
  });

  it('isVerifiableItem 判定', () => {
    expect(isVerifiableItem({ name: 'A', value: '1' })).toBe(true);
    expect(isVerifiableItem({ name: 'A', value: '1', verificationStatus: 'auto' })).toBe(true);
    expect(isVerifiableItem({ name: 'A', value: '1', verificationStatus: 'confirmed' })).toBe(true);
    expect(isVerifiableItem({ name: 'A', value: '1', verificationStatus: 'corrected' })).toBe(true);
    expect(isVerifiableItem({ name: 'A', value: '1', verificationStatus: 'pending' })).toBe(false);
  });

  it('vital-stats：均值/范围/趋势由程序计算', () => {
    const values = [100, 102, 98, 118, 122, 120];
    const vitals = values.map((v, i) => makeVital(`v${i}`, 'bg', v, i));
    const stat = computeVitalStats(vitals)!;
    expect(stat.stats.count).toBe(6);
    expect(stat.stats.mean).toBe(110);
    expect(stat.stats.min).toBe(98);
    expect(stat.stats.max).toBe(122);
    expect(stat.trend).toBe('上升'); // 前三次均值 100，末三次均值 120
    expect(stat.text).toContain('均值 110');
    expect(stat.text).toContain('趋势：上升');
  });

  it('computeSummaryStats / computeTrend', () => {
    expect(computeSummaryStats([1, 2, 3])).toEqual({ count: 3, mean: 2, min: 1, max: 3 });
    expect(computeSummaryStats([])).toBeNull();
    expect(computeTrend([100, 100, 100, 120, 120, 120])).toBe('上升');
    expect(computeTrend([120, 120, 120, 100, 100, 100])).toBe('下降');
    expect(computeTrend([100, 100, 100, 102, 102, 102])).toBe('平稳');
    expect(computeTrend([100, 200, 100, 200, 100])).toBe('数据不足');
  });

  it('血压分别统计收缩压/舒张压', () => {
    const vitals = [0, 1, 2].map((i) =>
      makeVital(`bp${i}`, 'bp', { systolic: 120 + i * 10, diastolic: 80 }, i),
    );
    const stat = computeVitalStats(vitals)!;
    expect(stat.text).toContain('收缩压均值 130');
    expect(stat.text).toContain('舒张压均值 80');
  });

  it('无 patient 时不生成 patient 事实；有 patient 时含年龄段与慢病标签', () => {
    const base = { vitals: [], symptoms: [], medications: [], lifestyles: [], reports: [] };
    expect(buildSourceFacts(base).some((f) => f.kind === 'patient')).toBe(false);

    const patient: Patient = {
      id: 'p1', name: '张三', gender: 'male',
      birthday: '1980-06-15',
      conditions: ['高血压'],
      allergies: ['青霉素'],
      createdAt: T0, updatedAt: T0,
    };
    const facts = buildSourceFacts({ ...base, patient });
    const pf = facts.find((f) => f.kind === 'patient')!;
    expect(pf.id).toBe('fact:patient:p1');
    expect(pf.text).toContain('性别男');
    expect(pf.text).toContain('高血压');
    expect(pf.text).toContain('青霉素');
    expect(pf.text).not.toContain('1980'); // 不暴露精确生日
  });

  it('ageBand 输出 10 岁一段', () => {
    const band = ageBand('1980-01-01');
    expect(band).toMatch(/^\d+–\d+岁$/);
    expect(ageBand(undefined)).toBeNull();
    expect(ageBand('not-a-date')).toBeNull();
  });

  it('事实日期使用本地时区，不因 UTC 转换跨日', () => {
    const localTime = new Date(2026, 7, 9, 0, 30).getTime();
    const vital = makeVital('local-date', 'bg', 5.6, 0);
    vital.occurredAt = localTime;
    const facts = buildSourceFacts({
      vitals: [vital],
      symptoms: [],
      medications: [],
      lifestyles: [],
      reports: [],
    });
    expect(facts.find((fact) => fact.id === 'fact:vital:local-date')?.text).toContain(
      '2026-08-09 00:30',
    );
  });
});
