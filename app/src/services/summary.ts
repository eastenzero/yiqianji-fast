import type { ConsultationSummary, SummaryClaim } from '@/types';
import { getAIProvider } from './ai';
import { AIOutputTruncatedError, type IAIProvider } from './ai';
import { getRepositories } from './storage';
import { uid } from '@/lib/utils';
import { buildSourceFacts } from './evidence/facts';
import { EVIDENCE_SOURCES } from './evidence/sources';
import { validateClaims } from './evidence/validate';
import {
  assembleV1Fields,
  buildFallbackClaims,
  buildMarkdownFromClaims,
  collectFactSnapshot,
  collectReferences,
} from './evidence/fallback';

/**
 * 就诊前摘要生成 use-case（v2：可追溯的可信摘要）。
 * 流程：
 *   1. 从本地 IndexedDB 读取指定时间窗内的全部数据
 *   2. 由程序生成带稳定 ID 的事实清单（统计数字全部由程序计算）
 *   3. AI 只负责组织语言：逐条输出 claim 并附事实/来源 ID（纯 JSON）
 *   4. 校验层移除未知 ID、无依据句子；失败自动重试一次
 *   5. 仍失败则程序化兜底：直接由 facts 分组生成 claims，保证功能可用
 *   6. v1 兼容字段与 Markdown 由 claims 程序组装，保存到 summaries 表
 */

const SYSTEM_PROMPT = `你是一名专业的医学信息整理助手。用户会给你一份带编号的"事实清单"（每条形如 fact:xxx + 描述）和一份"来源清单"（指南/规范，含适用规则）。请基于这些事实，生成一份结构化的"就诊前摘要"，供医生在几十秒内阅读。

输出要求：只输出一个 JSON 对象，不要输出任何其他文字，格式为：
{
  "claims": [
    {
      "section": "chiefComplaint|symptoms|vitalsTrend|medications|lifestyle|reportHighlights|focusPoints",
      "text": "一条结论（中文，简洁中立）",
      "factIds": ["fact:..."],
      "sourceIds": ["src-..."]
    }
  ]
}

必须遵守：
1. 每条 claim 必须给出至少一个 factId 或 sourceId，且只能使用清单中出现的 ID。
2. 统计数字（次数、均值、范围、趋势）必须照抄事实文本中的数值，不得自行计算或改写。
3. 检验指标的异常判断以报告打印的参考范围为准，只做"记录显示/报告标注"级别的描述。
4. 指南来源只作一般背景（如"按 xx 指南的一般背景，…"），不替代医院参考范围与医生判断。
5. 不诊断、不给治疗建议、不生成个体化目标。
6. 某个 section 数据不足时，对该 section 输出一条说明文字（如"当前记录不足以判断趋势"），并附相关 factId；没有相关事实时附最相近的事实 ID。
7. focusPoints 段每条一个 claim，用于提示医生核对的重点。
8. claims 总数不超过 18 条，每条 text 不超过 120 字。`;

export interface GenerateSummaryOptions {
  patientId: string;
  /** 默认覆盖过去 14 天 */
  days?: number;
  signal?: AbortSignal;
  aiProvider?: IAIProvider;
}

export async function generateConsultationSummary(
  options: GenerateSummaryOptions,
): Promise<ConsultationSummary> {
  const { patientId, days = 14, signal, aiProvider } = options;
  const repo = getRepositories();
  const to = Date.now();
  const from = to - days * 24 * 60 * 60 * 1000;

  const [patient, vitals, symptoms, medications, lifestyles, reports] = await Promise.all([
    repo.patients.getById(patientId),
    repo.vitals.list({ patientId, from, to }),
    repo.symptoms.list({ patientId, from, to }),
    repo.medications.list({ patientId, from, to }),
    repo.lifestyles.list({ patientId, from, to }),
    repo.reports.list({ patientId, from, to }),
  ]);

  const facts = buildSourceFacts({ patient, vitals, symptoms, medications, lifestyles, reports });
  const ai = aiProvider ?? getAIProvider();

  const claims = await generateClaimsWithRetry(ai, facts, signal);
  const v1 = assembleV1Fields(claims);

  const summary: ConsultationSummary = {
    id: uid('sum'),
    patientId,
    from,
    to,
    ...v1,
    markdown: buildMarkdownFromClaims(claims),
    claims,
    references: collectReferences(claims),
    factSnapshot: collectFactSnapshot(claims, facts),
    schemaVersion: 2,
    generatedBy: { provider: ai.name, model: ai.model },
    createdAt: Date.now(),
    updatedAt: Date.now(),
  };

  await repo.summaries.create(summary);
  return summary;
}

/**
 * 按百炼结构化输出建议不设置 max_tokens，由模型使用自身最大输出长度；
 * 若输出被截断或 JSON 校验失败，自动重试一次；
 * 仍失败走程序化兜底（不依赖 AI，claims 天然带正确 factIds）。
 */
async function generateClaimsWithRetry(
  ai: IAIProvider,
  facts: ReturnType<typeof buildSourceFacts>,
  signal?: AbortSignal,
): Promise<SummaryClaim[]> {
  const userPrompt = buildUserPrompt(facts);
  for (let attempt = 0; attempt < 2; attempt += 1) {
    let raw: string;
    try {
      raw = await ai.complete(
        [
          { role: 'system', content: SYSTEM_PROMPT },
          { role: 'user', content: userPrompt },
        ],
        { temperature: 0.3, signal, responseJson: true },
      );
    } catch (error) {
      // 截断结果不可解析；允许再请求一次。鉴权、限流和网络错误仍交给界面提示。
      if (error instanceof AIOutputTruncatedError) continue;
      throw error;
    }
    const { claims } = validateClaims(parseClaimsJson(raw), facts, EVIDENCE_SOURCES);
    if (claims.length) return claims;
  }
  return buildFallbackClaims(facts);
}

/** 从 AI 输出中提取 claims 数组（容忍代码围栏与前后杂文本） */
export function parseClaimsJson(raw: string): unknown {
  const cleaned = raw
    .trim()
    .replace(/^```(?:json)?\s*/i, '')
    .replace(/\s*```$/i, '')
    .trim();
  try {
    const obj = JSON.parse(cleaned) as { claims?: unknown };
    return obj?.claims;
  } catch {
    // 尝试截取第一个 { 到最后一个 } 之间的内容再解析
    const start = cleaned.indexOf('{');
    const end = cleaned.lastIndexOf('}');
    if (start >= 0 && end > start) {
      try {
        const obj = JSON.parse(cleaned.slice(start, end + 1)) as { claims?: unknown };
        return obj?.claims;
      } catch {
        return undefined;
      }
    }
    return undefined;
  }
}

function buildUserPrompt(facts: ReturnType<typeof buildSourceFacts>): string {
  const lines: string[] = [];
  lines.push('# 事实清单（可引用的 factId）');
  if (facts.length) {
    for (const f of facts) lines.push(`- ${f.id}：${f.text}`);
  } else {
    lines.push('- （无任何记录）');
  }
  lines.push('');
  lines.push('# 来源清单（可引用的 sourceId，仅作一般背景）');
  for (const s of EVIDENCE_SOURCES) {
    lines.push(`- ${s.id}：《${s.title}》（${s.version}）`);
    for (const rule of s.summaryRules) lines.push(`  - 规则：${rule}`);
  }
  lines.push('');
  if (!facts.length) {
    lines.push('当前没有任何记录，请对主要 section 各输出一条"数据不足"说明（focusPoints 可只输出一条）。');
  } else {
    lines.push('请基于以上事实生成就诊前摘要 claims。');
  }
  return lines.join('\n');
}
