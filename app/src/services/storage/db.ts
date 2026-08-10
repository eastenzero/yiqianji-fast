import Dexie, { type Table } from 'dexie';
import type {
  Patient,
  VitalRecord,
  SymptomRecord,
  MedicationRecord,
  LifestyleRecord,
  MedicalReport,
  ConsultationSummary,
} from '@/types';

/**
 * IndexedDB 存储定义。
 * 升级 schema 时请递增版本号并在 .version(n).upgrade(...) 中处理迁移。
 */
export class YiQianJiDB extends Dexie {
  patients!: Table<Patient, string>;
  vitals!: Table<VitalRecord, string>;
  symptoms!: Table<SymptomRecord, string>;
  medications!: Table<MedicationRecord, string>;
  lifestyles!: Table<LifestyleRecord, string>;
  reports!: Table<MedicalReport, string>;
  summaries!: Table<ConsultationSummary, string>;

  constructor() {
    super('yiqianji');
    this.version(1).stores({
      patients: 'id, name, updatedAt',
      vitals: 'id, patientId, kind, occurredAt',
      symptoms: 'id, patientId, occurredAt',
      medications: 'id, patientId, takenAt',
      lifestyles: 'id, patientId, kind, occurredAt',
      reports: 'id, patientId, examinedAt',
      summaries: 'id, patientId, createdAt',
    });
    // v2：报告指标引入核对状态（verificationStatus）
    this.version(2)
      .stores({
        patients: 'id, name, updatedAt',
        vitals: 'id, patientId, kind, occurredAt',
        symptoms: 'id, patientId, occurredAt',
        medications: 'id, patientId, takenAt',
        lifestyles: 'id, patientId, kind, occurredAt',
        reports: 'id, patientId, examinedAt',
        summaries: 'id, patientId, createdAt',
      })
      .upgrade(async (tx) => {
        await tx
          .table('reports')
          .toCollection()
          .modify((report: MedicalReport) => {
            if (Array.isArray(report.items)) {
              for (const item of report.items) {
                if (item.verificationStatus) continue;
                if (item.abnormal === 'high' || item.abnormal === 'low') {
                  item.verificationStatus = 'pending';
                  item.verificationReason = '旧数据迁移：异常指标待确认';
                } else {
                  item.verificationStatus = 'auto';
                }
              }
            }
            if (!report.schemaVersion) report.schemaVersion = 2;
          });
      });
  }
}

export const db = new YiQianJiDB();
