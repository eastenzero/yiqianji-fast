import 'fake-indexeddb/auto';
import { beforeEach, describe, expect, it } from 'vitest';
import Dexie from 'dexie';
import type { MedicalReport } from '@/types';

// db.ts 中库名固定为 'yiqianji'，测试直接用该名（fake-indexeddb 环境）
const DB_NAME = 'yiqianji';

/** 用 v1 schema 建库并插入旧格式数据 */
async function seedV1(reports: MedicalReport[]) {
  const v1 = new Dexie(DB_NAME);
  v1.version(1).stores({
    patients: 'id, name, updatedAt',
    vitals: 'id, patientId, kind, occurredAt',
    symptoms: 'id, patientId, occurredAt',
    medications: 'id, patientId, takenAt',
    lifestyles: 'id, patientId, kind, occurredAt',
    reports: 'id, patientId, examinedAt',
    summaries: 'id, patientId, createdAt',
  });
  await v1.table('reports').bulkAdd(reports);
  await v1.close();
}

describe('Dexie v1 → v2 迁移（db.ts 真实 upgrade）', () => {
  beforeEach(async () => {
    await Dexie.delete(DB_NAME);
  });

  it('异常项迁移为 pending，正常项为 auto，补 schemaVersion', async () => {
    const oldReport: MedicalReport = {
      id: 'rep_1',
      patientId: 'p1',
      title: '血常规',
      examinedAt: 1700000000000,
      items: [
        { name: '白细胞', value: '5.3', unit: '10^9/L', abnormal: 'normal' },
        { name: '血红蛋白', value: '180', unit: 'g/L', abnormal: 'high' },
      ],
      createdAt: 1700000000000,
      updatedAt: 1700000000000,
    };
    await seedV1([oldReport]);

    // fake-indexeddb 已在顶部装载，动态 import 触发 version(2) upgrade
    const { YiQianJiDB } = await import('@/services/storage/db');
    const db = new YiQianJiDB();
    const migrated = (await db.table('reports').get('rep_1')) as MedicalReport;
    expect(migrated.schemaVersion).toBe(2);
    expect(migrated.items[0].verificationStatus).toBe('auto');
    expect(migrated.items[1].verificationStatus).toBe('pending');
    expect(migrated.items[1].verificationReason).toBe('旧数据迁移：异常指标待确认');
    await db.close();
  });

  it('已有 verificationStatus / schemaVersion 的数据不被覆盖', async () => {
    const report: MedicalReport = {
      id: 'rep_2',
      patientId: 'p1',
      title: '尿常规',
      examinedAt: 1700000000000,
      items: [
        {
          name: '尿蛋白',
          value: '阴性',
          abnormal: 'normal',
          verificationStatus: 'confirmed',
        },
      ],
      schemaVersion: 2,
      createdAt: 1700000000000,
      updatedAt: 1700000000000,
    };
    await seedV1([report]);

    const { YiQianJiDB } = await import('@/services/storage/db');
    const db = new YiQianJiDB();
    const migrated = (await db.table('reports').get('rep_2')) as MedicalReport;
    expect(migrated.items[0].verificationStatus).toBe('confirmed');
    expect(migrated.schemaVersion).toBe(2);
    await db.close();
  });
});
