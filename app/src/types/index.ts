/**
 * 领域模型
 * 所有实体都带 id + createdAt + updatedAt，便于未来同步到服务端。
 */

/** 患者基本信息（当前单用户；未来多账号可扩展） */
export interface Patient {
  id: string;
  name: string;
  gender: 'male' | 'female' | 'other';
  birthday?: string; // ISO
  conditions: string[]; // 慢病标签，如 ["高血压二期", "糖尿病"]
  allergies?: string[];
  avatarUrl?: string;
  createdAt: number;
  updatedAt: number;
}

/** 体征数据类型 */
export type VitalKind =
  | 'bp' // 血压
  | 'bg' // 血糖
  | 'hr' // 心率
  | 'temp' // 体温
  | 'weight' // 体重
  | 'spo2'; // 血氧

/** 体征记录 */
export interface VitalRecord {
  id: string;
  patientId: string;
  kind: VitalKind;
  /** 数值（血压用 systolic/diastolic） */
  value: number | { systolic: number; diastolic: number };
  unit: string;
  note?: string;
  occurredAt: number; // 发生时间
  createdAt: number;
  updatedAt: number;
}

/** 症状 / 不适补记 */
export interface SymptomRecord {
  id: string;
  patientId: string;
  title: string; // 主诉，如"胸闷"
  severity: 1 | 2 | 3 | 4 | 5; // 程度
  triggers?: string[]; // 诱因
  reliefs?: string[]; // 缓解方式
  durationMinutes?: number;
  note?: string;
  occurredAt: number;
  createdAt: number;
  updatedAt: number;
}

/** 用药记录 */
export interface MedicationRecord {
  id: string;
  patientId: string;
  name: string;
  dosage: string; // 如 "5mg"
  frequency: string; // 如 "qd"（每日一次）
  takenAt: number;
  note?: string;
  createdAt: number;
  updatedAt: number;
}

/** 生活习惯（饮食/运动/睡眠） */
export interface LifestyleRecord {
  id: string;
  patientId: string;
  kind: 'diet' | 'exercise' | 'sleep';
  content: string;
  durationMinutes?: number;
  occurredAt: number;
  createdAt: number;
  updatedAt: number;
}

/** 检查报告（上传 + OCR 解析后） */
export interface MedicalReport {
  id: string;
  patientId: string;
  title: string; // 如 "血常规报告"
  hospital?: string;
  examinedAt: number;
  /** 原图 base64（本地存储，离线可查） */
  imageDataUrl?: string;
  /** OCR 提取的原始文字 */
  rawText?: string;
  /** 结构化解析出的指标 */
  items: ReportItem[];
  /** AI 对报告的点评摘要（旧数据兼容，新 OCR 不再写入） */
  aiNotes?: string;
  /** OCR 判定的报告类型（blood/urine/biochemistry/liver-kidney/lipid-glucose/other） */
  documentType?: string;
  /** 导入状态：imported 全部自动确认 / partial 含待核对项 / failed 结构化识别失败仅留图 */
  importStatus?: 'imported' | 'partial' | 'failed';
  /** OCR 过程元信息 */
  ocrMeta?: {
    model?: string;
    durationMs?: number;
    imageBytes?: number;
    imageWidth?: number;
    imageHeight?: number;
    preparedAt?: number;
  };
  /** 导入过程中的警告（如结构化失败提示） */
  warnings?: string[];
  /** 数据结构版本，v2 起带核对状态 */
  schemaVersion?: 2;
  createdAt: number;
  updatedAt: number;
}

export interface ReportItem {
  name: string; // 指标名，如"红细胞计数"
  value: string; // 数值
  unit?: string;
  reference?: string; // 参考范围
  abnormal?: 'high' | 'low' | 'normal'; // 异常标记
  /** 该指标在报告中的原文片段（OCR 照抄，便于核对） */
  sourceText?: string;
  /** 核对状态：auto 自动确认 / pending 待核对 / confirmed 已确认 / corrected 已修正 */
  verificationStatus?: 'auto' | 'pending' | 'confirmed' | 'corrected';
  /** 待核对原因（本地规则复核给出） */
  verificationReason?: string;
}

/** 内置审核来源（指南/规范，版本化，不实时联网检索） */
export interface EvidenceSource {
  id: string; // 如 src-csh-2024
  title: string;
  publisher: string;
  version: string;
  publishDate: string;
  url: string;
  applicablePopulation: string;
  /** 内置审核日期 */
  reviewedAt: string;
  /** 改写后的简短规则（不复制指南原文大段） */
  summaryRules: string[];
}

/** 程序生成的可追溯事实（摘要 v2 的依据单元） */
export interface SourceFact {
  /** 稳定 ID：同一记录重新生成摘要时 ID 不变 */
  id: string;
  kind:
    | 'vital'
    | 'symptom'
    | 'medication'
    | 'lifestyle'
    | 'report-item'
    | 'vital-stats'
    | 'patient';
  /** 程序生成的中文事实描述 */
  text: string;
  /** 发生时间 */
  factDate?: number;
  /** 对应本地记录 ID */
  refRecordId?: string;
  refReportId?: string;
}

/** 摘要 v2 的分区 */
export type SummaryClaimSection =
  | 'chiefComplaint'
  | 'symptoms'
  | 'vitalsTrend'
  | 'medications'
  | 'lifestyle'
  | 'reportHighlights'
  | 'focusPoints';

/** 摘要中的一条可追溯结论 */
export interface SummaryClaim {
  id: string; // claim_<n>
  section: SummaryClaimSection;
  text: string;
  factIds: string[];
  sourceIds: string[];
}

/** AI 生成的就诊前摘要 */
export interface ConsultationSummary {
  id: string;
  patientId: string;
  /** 覆盖时间范围 */
  from: number;
  to: number;
  /** 核心主诉（AI 提炼） */
  chiefComplaint: string;
  /** 症状详情 */
  symptoms: string;
  /** 体征趋势 */
  vitalsTrend: string;
  /** 用药情况 */
  medications: string;
  /** 生活习惯 */
  lifestyle: string;
  /** 报告异常点 */
  reportHighlights: string;
  /** 给医生的建议关注点 */
  focusPoints: string[];
  /** 完整 Markdown 摘要（用于展示/分享） */
  markdown: string;
  /** v2：可追溯结论列表（每条带事实/来源 ID） */
  claims?: SummaryClaim[];
  /** v2：实际引用到的来源 ID（去重） */
  references?: string[];
  /** v2：claims 引用到的事实快照（事实不单独持久化，随摘要保存供展示回溯） */
  factSnapshot?: SourceFact[];
  /** 摘要数据结构版本，v2 起带 claims */
  schemaVersion?: 2;
  /** 生成方信息 */
  generatedBy?: { provider: string; model?: string };
  createdAt: number;
  updatedAt: number;
}

/** Repository 查询选项 */
export interface QueryOptions {
  patientId?: string;
  from?: number;
  to?: number;
  limit?: number;
}
