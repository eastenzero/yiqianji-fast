import type {
  LifestyleRecord,
  MedicalReport,
  MedicationRecord,
  Patient,
  SourceFact,
  SymptomRecord,
  VitalKind,
  VitalRecord,
} from '@/types';

/**
 * 事实层：把本地记录转成程序生成的、带稳定 ID 的事实清单。
 * 摘要 v2 中 AI 只能引用这些事实 ID 与内置来源 ID，统计数字全部由程序计算。
 *
 * ID 规则：
 *   fact:patient:<patientId>
 *   fact:vital:<recordId>        fact:symptom:<recordId>
 *   fact:med:<recordId>          fact:lifestyle:<recordId>
 *   fact:report-item:<reportId>:<itemIndex>
 *   fact:vital-stats:<kind>
 */

export interface BuildSourceFactsInput {
  patient?: Patient;
  vitals: VitalRecord[];
  symptoms: SymptomRecord[];
  medications: MedicationRecord[];
  lifestyles: LifestyleRecord[];
  reports: MedicalReport[];
}

/** 报告指标纳入摘要的核对状态：auto/confirmed/corrected/旧数据 undefined */
export function isVerifiableItem(item: MedicalReport['items'][number]): boolean {
  return (
    item.verificationStatus === undefined ||
    item.verificationStatus === 'auto' ||
    item.verificationStatus === 'confirmed' ||
    item.verificationStatus === 'corrected'
  );
}

export function buildSourceFacts(input: BuildSourceFactsInput): SourceFact[] {
  const facts: SourceFact[] = [];
  const { patient, vitals, symptoms, medications, lifestyles, reports } = input;

  if (patient) {
    facts.push(buildPatientFact(patient));
  }

  for (const v of vitals) {
    facts.push({
      id: `fact:vital:${v.id}`,
      kind: 'vital',
      text: `${formatDateTime(v.occurredAt)} ${labelOfVital(v.kind)}：${formatVitalValue(v)}${v.note ? `（备注：${v.note}）` : ''}`,
      factDate: v.occurredAt,
      refRecordId: v.id,
    });
  }

  for (const s of symptoms) {
    const parts = [
      `${formatDateTime(s.occurredAt)} 症状「${s.title}」，程度 ${s.severity}/5`,
    ];
    if (s.durationMinutes) parts.push(`持续约 ${s.durationMinutes} 分钟`);
    if (s.triggers?.length) parts.push(`诱因：${s.triggers.join('、')}`);
    if (s.reliefs?.length) parts.push(`缓解方式：${s.reliefs.join('、')}`);
    if (s.note) parts.push(`备注：${s.note}`);
    facts.push({
      id: `fact:symptom:${s.id}`,
      kind: 'symptom',
      text: parts.join('，'),
      factDate: s.occurredAt,
      refRecordId: s.id,
    });
  }

  for (const m of medications) {
    facts.push({
      id: `fact:med:${m.id}`,
      kind: 'medication',
      text: `${formatDateTime(m.takenAt)} 服用 ${m.name} ${m.dosage}（${m.frequency}）${m.note ? `（备注：${m.note}）` : ''}`,
      factDate: m.takenAt,
      refRecordId: m.id,
    });
  }

  for (const l of lifestyles) {
    facts.push({
      id: `fact:lifestyle:${l.id}`,
      kind: 'lifestyle',
      text: `${formatDateTime(l.occurredAt)} ${labelOfLifestyle(l.kind)}：${l.content}${l.durationMinutes ? `（约 ${l.durationMinutes} 分钟）` : ''}`,
      factDate: l.occurredAt,
      refRecordId: l.id,
    });
  }

  for (const r of reports) {
    r.items.forEach((item, itemIndex) => {
      if (!isVerifiableItem(item)) return; // 待核对项不进入摘要
      const flag =
        item.abnormal === 'high' ? '，标记偏高' : item.abnormal === 'low' ? '，标记偏低' : '';
      facts.push({
        id: `fact:report-item:${r.id}:${itemIndex}`,
        kind: 'report-item',
        text: `${formatDate(r.examinedAt)} 报告《${r.title}》指标「${item.name}」：${item.value}${item.unit || ''}${item.reference ? `（参考范围 ${item.reference}）` : ''}${flag}`,
        factDate: r.examinedAt,
        refRecordId: r.id,
        refReportId: r.id,
      });
    });
  }

  // 每种体征聚合一条统计事实
  const kinds = [...new Set(vitals.map((v) => v.kind))];
  for (const kind of kinds) {
    const stat = computeVitalStats(vitals.filter((v) => v.kind === kind));
    if (!stat) continue;
    facts.push({
      id: `fact:vital-stats:${kind}`,
      kind: 'vital-stats',
      text: stat.text,
    });
  }

  return facts;
}

// ─── 统计辅助（导出供测试） ───────────────────────────────

export interface SummaryStats {
  count: number;
  mean: number;
  min: number;
  max: number;
}

/** 次数/均值/最小/最大（均值保留 1 位小数） */
export function computeSummaryStats(values: number[]): SummaryStats | null {
  if (!values.length) return null;
  const sum = values.reduce((a, b) => a + b, 0);
  return {
    count: values.length,
    mean: round1(sum / values.length),
    min: round1(Math.min(...values)),
    max: round1(Math.max(...values)),
  };
}

export type Trend = '上升' | '下降' | '平稳' | '数据不足';

/** 末三次均值 vs 前三次均值，相对变化超过 5% 判定上升/下降 */
export function computeTrend(valuesInOrder: number[]): Trend {
  if (valuesInOrder.length < 6) return '数据不足';
  const first = valuesInOrder.slice(0, 3);
  const last = valuesInOrder.slice(-3);
  const firstMean = first.reduce((a, b) => a + b, 0) / first.length;
  const lastMean = last.reduce((a, b) => a + b, 0) / last.length;
  const base = Math.abs(firstMean);
  if (base === 0) return lastMean === 0 ? '平稳' : lastMean > 0 ? '上升' : '下降';
  const change = (lastMean - firstMean) / base;
  if (change > 0.05) return '上升';
  if (change < -0.05) return '下降';
  return '平稳';
}

export interface VitalStatsResult {
  text: string;
  stats: SummaryStats;
  trend: Trend;
}

/** 单种体征的聚合统计（血压分别统计收缩压/舒张压） */
export function computeVitalStats(records: VitalRecord[]): VitalStatsResult | null {
  if (!records.length) return null;
  const sorted = [...records].sort((a, b) => a.occurredAt - b.occurredAt);
  const kind = sorted[0].kind;
  const label = labelOfVital(kind);
  const unit = sorted[0].unit;
  const range = `${formatDate(sorted[0].occurredAt)} 至 ${formatDate(sorted[sorted.length - 1].occurredAt)}`;

  if (kind === 'bp') {
    const systolics = sorted.map((v) => (typeof v.value === 'number' ? v.value : v.value.systolic));
    const diastolics = sorted.map((v) => (typeof v.value === 'number' ? 0 : v.value.diastolic));
    const sStats = computeSummaryStats(systolics)!;
    const dStats = computeSummaryStats(diastolics)!;
    const trend = computeTrend(systolics);
    return {
      stats: sStats,
      trend,
      text: `${label}共记录 ${sStats.count} 次（${range}），收缩压均值 ${sStats.mean} ${unit}（范围 ${sStats.min}–${sStats.max}），舒张压均值 ${dStats.mean} ${unit}（范围 ${dStats.min}–${dStats.max}），收缩压趋势：${trend}`,
    };
  }

  const values = sorted.map((v) => (typeof v.value === 'number' ? v.value : v.value.systolic));
  const stats = computeSummaryStats(values)!;
  const trend = computeTrend(values);
  return {
    stats,
    trend,
    text: `${label}共记录 ${stats.count} 次（${range}），均值 ${stats.mean} ${unit}（范围 ${stats.min}–${stats.max}），趋势：${trend}`,
  };
}

// ─── 内部辅助 ─────────────────────────────────────────────

function buildPatientFact(patient: Patient): SourceFact {
  const parts: string[] = [];
  parts.push(`性别${patient.gender === 'male' ? '男' : patient.gender === 'female' ? '女' : '其他'}`);
  const band = ageBand(patient.birthday);
  if (band) parts.push(`年龄段 ${band}`);
  if (patient.conditions.length) parts.push(`慢病标签：${patient.conditions.join('、')}`);
  if (patient.allergies?.length) parts.push(`过敏史：${patient.allergies.join('、')}`);
  return {
    id: `fact:patient:${patient.id}`,
    kind: 'patient',
    text: `患者基本情况：${parts.join('；')}`,
    refRecordId: patient.id,
  };
}

/** 年龄段（10 岁一段），不暴露精确生日 */
export function ageBand(birthday?: string): string | null {
  if (!birthday) return null;
  const birth = new Date(birthday);
  if (Number.isNaN(birth.getTime())) return null;
  const now = new Date();
  let age = now.getFullYear() - birth.getFullYear();
  const beforeBirthday =
    now.getMonth() < birth.getMonth() ||
    (now.getMonth() === birth.getMonth() && now.getDate() < birth.getDate());
  if (beforeBirthday) age -= 1;
  if (age < 0) return null;
  if (age < 18) return '18岁以下';
  const low = Math.floor(age / 10) * 10;
  return `${low}–${low + 9}岁`;
}

function formatVitalValue(v: VitalRecord): string {
  return typeof v.value === 'number'
    ? `${v.value} ${v.unit}`
    : `${v.value.systolic}/${v.value.diastolic} ${v.unit}`;
}

export function labelOfVital(kind: VitalKind): string {
  return { bp: '血压', bg: '血糖', hr: '心率', temp: '体温', weight: '体重', spo2: '血氧' }[kind];
}

export function labelOfLifestyle(kind: LifestyleRecord['kind']): string {
  return { diet: '饮食', exercise: '运动', sleep: '睡眠' }[kind];
}

function formatDate(ts: number): string {
  const date = new Date(ts);
  return `${date.getFullYear()}-${pad2(date.getMonth() + 1)}-${pad2(date.getDate())}`;
}

function formatDateTime(ts: number): string {
  const date = new Date(ts);
  return `${formatDate(ts)} ${pad2(date.getHours())}:${pad2(date.getMinutes())}`;
}

function pad2(value: number): string {
  return String(value).padStart(2, '0');
}

function round1(n: number): number {
  return Math.round(n * 10) / 10;
}
