import type {
  EvidenceSource,
  SourceFact,
  SummaryClaim,
  SummaryClaimSection,
} from '@/types';

/**
 * 摘要 v2 校验层：模型返回的每条 claim 必须可追溯。
 * 未知 ID、无依据句子、含待核对表述的 claim 一律移除并记录原因。
 */

export const CLAIM_SECTIONS: SummaryClaimSection[] = [
  'chiefComplaint',
  'symptoms',
  'vitalsTrend',
  'medications',
  'lifestyle',
  'reportHighlights',
  'focusPoints',
];

export interface DroppedClaim {
  claim: unknown;
  reason: string;
}

export interface ValidateClaimsResult {
  claims: SummaryClaim[];
  dropped: DroppedClaim[];
}

/** 「待核对」相关表述不得出现在摘要中 */
const PENDING_PATTERN = /待核对|待确认|未确认/;

export function validateClaims(
  rawClaims: unknown,
  facts: SourceFact[],
  sources: EvidenceSource[],
): ValidateClaimsResult {
  const dropped: DroppedClaim[] = [];
  const claims: SummaryClaim[] = [];

  if (!Array.isArray(rawClaims)) {
    return { claims, dropped: [{ claim: rawClaims, reason: '输出不是 claims 数组' }] };
  }

  const factIds = new Set(facts.map((f) => f.id));
  const sourceIds = new Set(sources.map((s) => s.id));

  for (const raw of rawClaims.slice(0, 18)) {
    const reason = validateOne(raw, factIds, sourceIds);
    if (reason) {
      dropped.push({ claim: raw, reason });
      continue;
    }
    const obj = raw as { section: SummaryClaimSection; text: string; factIds: string[]; sourceIds: string[] };
    claims.push({
      id: `claim_${claims.length + 1}`,
      section: obj.section,
      text: obj.text.trim(),
      factIds: [...new Set(obj.factIds)],
      sourceIds: [...new Set(obj.sourceIds)],
    });
  }

  return { claims, dropped };
}

/** 返回 null 表示通过，否则为移除原因 */
function validateOne(raw: unknown, factIds: Set<string>, sourceIds: Set<string>): string | null {
  if (!raw || typeof raw !== 'object') return 'claim 不是对象';
  const obj = raw as Record<string, unknown>;

  if (typeof obj.text !== 'string' || !obj.text.trim()) return 'text 为空';
  if (obj.text.trim().length > 120) return 'text 超过 120 字';
  if (typeof obj.section !== 'string' || !CLAIM_SECTIONS.includes(obj.section as SummaryClaimSection)) {
    return `非法 section: ${String(obj.section)}`;
  }
  if (PENDING_PATTERN.test(obj.text)) return '包含待核对/未确认相关表述';

  const claimFactIds = normalizeIdArray(obj.factIds);
  const claimSourceIds = normalizeIdArray(obj.sourceIds);
  if (!claimFactIds.length && !claimSourceIds.length) return '缺少事实或来源 ID';

  const unknownFact = claimFactIds.find((id) => !factIds.has(id));
  if (unknownFact) return `未知事实 ID: ${unknownFact}`;
  const unknownSource = claimSourceIds.find((id) => !sourceIds.has(id));
  if (unknownSource) return `未知来源 ID: ${unknownSource}`;

  // 通过校验后把规范化的 ID 数组写回对象，供上层使用
  obj.factIds = claimFactIds;
  obj.sourceIds = claimSourceIds;
  return null;
}

function normalizeIdArray(value: unknown): string[] {
  if (!Array.isArray(value)) return [];
  return value.filter((v): v is string => typeof v === 'string' && Boolean(v.trim()));
}
