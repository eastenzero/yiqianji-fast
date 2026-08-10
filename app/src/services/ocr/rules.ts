/**
 * 本地规则复核：对 OCR 提取的指标做可复现的二次校验。
 * 能本地确认且正常 → auto（直接导入）；
 * 无法确认 / 异常 / 与模型标记冲突 → pending（待人工核对）。
 */

export interface Range {
  low: number | null;
  high: number | null;
}

const NUM = String.raw`[+-]?(?:\d{1,3}(?:,\d{3})+|\d+)(?:\.\d+)?(?:[eE][+-]?\d+)?`;

/**
 * 解析参考范围：
 *   区间："3.5-5.3"、"3.5~5.3"、"3.5–5.3"、"3.5—5.3"
 *   阈值："<6.1"、"≤40"、">3"、">=3"、"≦40"、"≧3"
 * 纯文字（如"阴性"）或无法解析时返回 null。
 */
export function parseReferenceRange(ref: string): Range | null {
  if (!ref) return null;
  const text = ref.trim();
  if (!/\d/.test(text)) return null; // 纯文字（"阴性"、"正常"等）

  // 阈值形式：< ≤ ≦ > ≥ ≧（允许 "=" 跟在比较符后）
  const m = text.match(new RegExp(`([<≤≦>≥≧]=?)\\s*(${NUM})\\s*%?`));
  if (m) {
    const n = parseNumericValue(m[2]);
    if (n === null) return null;
    if (m[1].startsWith('<') || m[1].startsWith('≤') || m[1].startsWith('≦')) {
      return { low: null, high: n };
    }
    return { low: n, high: null };
  }

  // 区间形式：a-b / a~b / a–b / a—b（数字间允许空格与百分号，排除误匹配负号：左操作数必须存在）
  const range = text.match(new RegExp(`(${NUM})\\s*%?\\s*[-~–—]\\s*(${NUM})\\s*%?`));
  if (range) {
    const low = parseNumericValue(range[1]);
    const high = parseNumericValue(range[2]);
    if (low !== null && high !== null) return { low, high };
  }

  return null;
}

/**
 * 解析结果值为数字：允许 "<5"、">10"、科学计数、千分位逗号、百分号。
 * 失败返回 null。
 */
export function parseNumericValue(value: string): number | null {
  if (!value) return null;
  let text = value.trim();
  // 去掉比较符号、等号、百分号、单位等前后缀，取第一个数字
  text = text.replace(/^≈\s*/, '');
  const m = text.match(/[+-]?(?:\d{1,3}(?:,\d{3})+|\d+)(?:\.\d+)?(?:[eE][+-]?\d+)?/);
  if (!m) return null;
  const n = Number(m[0].replace(/,/g, ''));
  return Number.isFinite(n) ? n : null;
}

export type VerifyOutcome =
  | { status: 'auto' }
  | { status: 'pending'; reason: string; ruleAbnormal?: 'high' | 'low' | 'normal' };

const NEGATIVE_WORDS = ['阴性', 'negative', 'neg', '(-)', '（-）', '-'];

function isNegativeQualitative(value: string): boolean {
  const v = value.trim().toLowerCase();
  return NEGATIVE_WORDS.includes(v) || /^[-—–]+$/.test(v);
}

export function verifyItem(item: {
  name: string;
  value: string;
  unit?: string;
  reference?: string;
  abnormal?: 'high' | 'low' | 'normal';
}): VerifyOutcome {
  const value = (item.value || '').trim();
  const reference = (item.reference || '').trim();
  const unit = (item.unit || '').trim();
  const modelAbnormal = item.abnormal || 'normal';

  // 定性阴性且模型标 normal → 自动确认
  if (isNegativeQualitative(value) && modelAbnormal === 'normal') {
    return { status: 'auto' };
  }

  const num = parseNumericValue(value);
  const range = parseReferenceRange(reference);
  if (num === null || !range) {
    return { status: 'pending', reason: '数值/参考范围无法本地解析' };
  }

  // 有参考范围但缺单位 → 待核对
  if (!unit) {
    return { status: 'pending', reason: '缺少单位' };
  }

  let ruleAbnormal: 'high' | 'low' | 'normal' = 'normal';
  if (range.low !== null && num < range.low) ruleAbnormal = 'low';
  else if (range.high !== null && num > range.high) ruleAbnormal = 'high';

  if (ruleAbnormal !== modelAbnormal) {
    return {
      status: 'pending',
      reason: `模型标记与本地规则冲突（模型 ${modelAbnormal} / 规则 ${ruleAbnormal}）`,
      ruleAbnormal,
    };
  }
  if (ruleAbnormal === 'normal') {
    return { status: 'auto' };
  }
  return { status: 'pending', reason: '异常指标需确认', ruleAbnormal };
}
