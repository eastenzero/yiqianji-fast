import type { EvidenceSource } from '@/types';

/**
 * 内置审核来源库（V0：高血压 + 糖尿病 + 基层公卫规范）。
 *
 * 原则：
 * - 版本化内置数据，不实时联网检索；
 * - summaryRules 为改写后的简短规则，不复制指南原文大段；
 * - 检验异常首先服从原报告打印的参考范围，指南仅作一般背景。
 */
export const EVIDENCE_SOURCES: EvidenceSource[] = [
  {
    id: 'src-csh-2024',
    title: '中国高血压防治指南（2024年修订版）',
    publisher: '《中国高血压防治指南》修订委员会',
    version: '2024年修订版',
    publishDate: '2024',
    url: 'https://cjournal.hep.com.cn/1673-7245/CN/2024/32/07',
    applicablePopulation: '成人高血压患者及高危人群（一般背景）',
    reviewedAt: '2026-08-08',
    summaryRules: [
      '诊室血压≥140/90mmHg 属于血压升高的一般背景信息',
      '指南信息仅作一般背景，不替代医院参考范围与医生判断',
    ],
  },
  {
    id: 'src-cds-2024',
    title: '中国糖尿病防治指南（2024版）',
    publisher: '中华医学会糖尿病学分会',
    version: '2024版',
    publishDate: '2024',
    url: 'https://diab.cma.org.cn/cn/ncontent.aspx?oid=3042',
    applicablePopulation: '成人糖尿病患者及高危人群（一般背景）',
    reviewedAt: '2026-08-08',
    summaryRules: [
      '空腹血糖、餐后血糖等指标的判读应以医院报告参考范围为准，指南数值仅作一般背景',
      '指南信息仅作一般背景，不替代医院参考范围与医生判断',
    ],
  },
  {
    id: 'src-nbps-2017',
    title: '国家基本公共卫生服务规范（第三版）',
    publisher: '国家卫生计生委（现国家卫生健康委）',
    version: '第三版',
    publishDate: '2017',
    url: 'https://www.nhc.gov.cn/ewebeditor/uploadfile/2017/04/20170417104506514.pdf',
    applicablePopulation: '基层高血压/2型糖尿病患者健康管理服务对象（一般背景）',
    reviewedAt: '2026-08-08',
    summaryRules: [
      '基层慢病管理建议定期随访、记录血压血糖等指标，属于健康管理的一般背景',
      '规范信息仅作一般背景，不替代医院参考范围与医生判断',
    ],
  },
];

/** 来源短名（用于摘要中的来源标签芯片） */
const SOURCE_SHORT_NAMES: Record<string, string> = {
  'src-csh-2024': '高血压指南2024',
  'src-cds-2024': '糖尿病指南2024',
  'src-nbps-2017': '公卫规范(三版)',
};

export function getEvidenceSource(id: string): EvidenceSource | undefined {
  return EVIDENCE_SOURCES.find((s) => s.id === id);
}

export function listEvidenceSourceIds(): string[] {
  return EVIDENCE_SOURCES.map((s) => s.id);
}

export function getSourceShortName(source: EvidenceSource): string {
  return SOURCE_SHORT_NAMES[source.id] ?? source.title;
}
