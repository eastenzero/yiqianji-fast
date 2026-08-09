import type {
  SourceFact,
  SummaryClaim,
  SummaryClaimSection,
} from '@/types';
import { CLAIM_SECTIONS } from './validate';

/**
 * 程序化兜底与摘要组装（纯函数，便于测试）：
 * - buildFallbackClaims：AI 输出不可用时，直接由 facts 生成 claims（天然带正确 factIds）；
 * - assembleV1Fields：由 claims 拼接 v1 兼容字段；
 * - buildMarkdownFromClaims：由 claims 程序生成 Markdown（不使用模型原始 Markdown）。
 */

const SECTION_TITLES: Record<SummaryClaimSection, string> = {
  chiefComplaint: '核心主诉',
  symptoms: '症状详情',
  vitalsTrend: '体征趋势',
  medications: '用药情况',
  lifestyle: '生活习惯',
  reportHighlights: '报告异常点',
  focusPoints: '供医生核对的信息',
};

export function getSectionTitle(section: SummaryClaimSection): string {
  return SECTION_TITLES[section];
}

const MAX_PER_SECTION = 10;

export function buildFallbackClaims(facts: SourceFact[]): SummaryClaim[] {
  const claims: SummaryClaim[] = [];
  const push = (section: SummaryClaimSection, text: string, factIds: string[], sourceIds: string[] = []) => {
    claims.push({ id: `claim_${claims.length + 1}`, section, text, factIds, sourceIds });
  };

  const byKind = (kind: SourceFact['kind']) => facts.filter((f) => f.kind === kind);
  const patientFact = byKind('patient')[0];
  const symptoms = byKind('symptom');
  const vitalStats = byKind('vital-stats');
  const medications = byKind('medication');
  const lifestyles = byKind('lifestyle');
  const reportItems = byKind('report-item');

  // 核心主诉：症状概览优先，其次患者基本情况
  if (symptoms.length) {
    const titles = [...new Set(symptoms.map((f) => f.text.match(/症状「(.+?)」/)?.[1]).filter(Boolean))];
    push(
      'chiefComplaint',
      `近期记录症状 ${symptoms.length} 次，主要为：${titles.slice(0, 5).join('、') || '见症状详情'}`,
      symptoms.slice(0, MAX_PER_SECTION).map((f) => f.id),
    );
  } else if (patientFact) {
    push('chiefComplaint', patientFact.text, [patientFact.id]);
  }

  // 症状详情：每条症状一条 claim
  for (const f of symptoms.slice(0, MAX_PER_SECTION)) {
    push('symptoms', f.text, [f.id]);
  }
  if (symptoms.length > MAX_PER_SECTION) {
    push(
      'symptoms',
      `另有 ${symptoms.length - MAX_PER_SECTION} 条症状记录未逐条列出`,
      symptoms.slice(MAX_PER_SECTION).map((f) => f.id),
    );
  }

  // 体征趋势：每种体征的统计事实一条 claim
  for (const f of vitalStats) {
    push('vitalsTrend', f.text, [f.id]);
  }

  // 用药：每条用药记录一条 claim
  for (const f of medications.slice(0, MAX_PER_SECTION)) {
    push('medications', f.text, [f.id]);
  }
  if (medications.length > MAX_PER_SECTION) {
    push(
      'medications',
      `另有 ${medications.length - MAX_PER_SECTION} 条用药记录未逐条列出`,
      medications.slice(MAX_PER_SECTION).map((f) => f.id),
    );
  }

  // 生活习惯
  for (const f of lifestyles.slice(0, MAX_PER_SECTION)) {
    push('lifestyle', f.text, [f.id]);
  }
  if (lifestyles.length > MAX_PER_SECTION) {
    push(
      'lifestyle',
      `另有 ${lifestyles.length - MAX_PER_SECTION} 条生活习惯记录未逐条列出`,
      lifestyles.slice(MAX_PER_SECTION).map((f) => f.id),
    );
  }

  // 报告异常点：异常指标逐条 + 正常指标汇总
  const abnormalItems = reportItems.filter((f) => f.text.includes('标记偏高') || f.text.includes('标记偏低'));
  const normalItems = reportItems.filter((f) => !abnormalItems.includes(f));
  for (const f of abnormalItems.slice(0, MAX_PER_SECTION)) {
    push('reportHighlights', f.text, [f.id]);
  }
  if (normalItems.length) {
    push(
      'reportHighlights',
      `另有 ${normalItems.length} 项已纳入报告指标，原报告未标记偏高或偏低`,
      normalItems.slice(0, MAX_PER_SECTION).map((f) => f.id),
    );
  }

  // 供医生核对的信息
  for (const f of vitalStats) {
    if (f.text.includes('趋势：上升') || f.text.includes('趋势：下降')) {
      push('focusPoints', `体征变化请医生关注：${f.text}`, [f.id]);
    }
  }
  for (const f of abnormalItems.slice(0, 5)) {
    push('focusPoints', `报告异常指标请医生核对：${f.text}`, [f.id]);
  }
  if (patientFact && patientFact.text.includes('过敏史')) {
    push('focusPoints', `过敏史请医生留意：${patientFact.text}`, [patientFact.id]);
  }

  return claims;
}

/** 由 claims 拼接 v1 兼容字段 */
export function assembleV1Fields(claims: SummaryClaim[]): {
  chiefComplaint: string;
  symptoms: string;
  vitalsTrend: string;
  medications: string;
  lifestyle: string;
  reportHighlights: string;
  focusPoints: string[];
} {
  const join = (section: SummaryClaimSection) =>
    claims
      .filter((c) => c.section === section)
      .map((c) => c.text)
      .join('\n');
  return {
    chiefComplaint: join('chiefComplaint'),
    symptoms: join('symptoms'),
    vitalsTrend: join('vitalsTrend'),
    medications: join('medications'),
    lifestyle: join('lifestyle'),
    reportHighlights: join('reportHighlights'),
    focusPoints: claims.filter((c) => c.section === 'focusPoints').map((c) => c.text),
  };
}

/** 由 claims 程序生成 Markdown，每条结论附依据标注 */
export function buildMarkdownFromClaims(claims: SummaryClaim[]): string {
  const lines: string[] = ['# 就诊前摘要', ''];
  for (const section of CLAIM_SECTIONS) {
    const sectionClaims = claims.filter((c) => c.section === section);
    if (!sectionClaims.length) continue;
    lines.push(`## ${SECTION_TITLES[section]}`, '');
    for (const c of sectionClaims) {
      lines.push(`- ${c.text}${evidenceNote(c)}`);
    }
    lines.push('');
  }
  return lines.join('\n').trim();
}

function evidenceNote(claim: SummaryClaim): string {
  const parts: string[] = [];
  if (claim.factIds.length) parts.push(`${claim.factIds.length} 条记录`);
  if (claim.sourceIds.length) parts.push(`${claim.sourceIds.length} 项指南`);
  return parts.length ? `（依据：${parts.join('，')}）` : '';
}

/** claims 实际引用到的来源 ID（去重，保持出现顺序） */
export function collectReferences(claims: SummaryClaim[]): string[] {
  return [...new Set(claims.flatMap((c) => c.sourceIds))];
}

/** claims 引用到的事实快照 */
export function collectFactSnapshot(claims: SummaryClaim[], facts: SourceFact[]): SourceFact[] {
  const used = new Set(claims.flatMap((c) => c.factIds));
  return facts.filter((f) => used.has(f.id));
}
