import { afterEach, describe, expect, it, vi } from 'vitest';
import type { ConsultationSummary } from '@/types';
import {
  createDoctorSharePayload,
  fetchDoctorShare,
  revokeDoctorShare,
} from '../doctor-share';

function baseSummary(overrides: Record<string, unknown> = {}): ConsultationSummary {
  return {
    id: 'sum-1',
    patientId: 'patient-1',
    from: 1700000000000,
    to: 1700086400000,
    chiefComplaint: '晨起血压偏高',
    symptoms: '头晕',
    vitalsTrend: '血压均值 135/88',
    medications: '氨氯地平 5mg',
    lifestyle: '睡眠不足',
    reportHighlights: 'LDL 偏高',
    focusPoints: ['晨峰血压'],
    markdown: '# markdown',
    createdAt: 1700086400000,
    updatedAt: 1700086400000,
    ...overrides,
  } as ConsultationSummary;
}

function mockFetchOnce(response: {
  ok: boolean;
  status?: number;
  body?: unknown;
}) {
  const fetchMock = vi.fn().mockResolvedValue({
    ok: response.ok,
    status: response.status ?? (response.ok ? 200 : 500),
    json: async () => response.body ?? {},
  });
  vi.stubGlobal('fetch', fetchMock);
  return fetchMock;
}

afterEach(() => {
  vi.unstubAllGlobals();
});

describe('createDoctorSharePayload', () => {
  it('默认生成 v:2 且不带 patientName', () => {
    const payload = createDoctorSharePayload(baseSummary());
    expect(payload.v).toBe(2);
    expect('patientName' in payload).toBe(false);
    expect(payload.summary.id).toBe('shared-summary');
    expect(payload.summary.patientId).toBe('shared');
    expect(payload.summary.markdown).toBe('');
  });

  it('includeName: true 但未提供姓名时仍匿名', () => {
    const payload = createDoctorSharePayload(baseSummary(), { includeName: true });
    expect('patientName' in payload).toBe(false);
  });

  it('includeName: true 且提供姓名时携带（trim 后）', () => {
    const payload = createDoctorSharePayload(baseSummary(), {
      includeName: true,
      patientName: ' 张三 ',
    });
    expect(payload.patientName).toBe('张三');
  });

  it('includeName 缺省/false 时即使提供姓名也不携带', () => {
    const payload = createDoctorSharePayload(baseSummary(), { patientName: '张三' });
    expect('patientName' in payload).toBe(false);
  });

  it('防御性剔除 imageDataUrl / rawText / ocrMeta（含嵌套）', () => {
    const summary = baseSummary({
      imageDataUrl: 'data:image/png;base64,xxx',
      rawText: 'OCR 原文',
      ocrMeta: { model: 'qwen-vl' },
      factSnapshot: [
        {
          id: 'f1',
          kind: 'report-item',
          text: 'LDL 3.5',
          rawText: '嵌套原文',
          imageDataUrl: 'data:x',
          refRecordId: 'local-record-id',
          refReportId: 'local-report-id',
        },
      ],
    });
    const payload = createDoctorSharePayload(summary, { includeName: true, patientName: '张三' });
    const serialized = JSON.stringify(payload);
    expect(serialized).not.toContain('imageDataUrl');
    expect(serialized).not.toContain('rawText');
    expect(serialized).not.toContain('ocrMeta');
    expect(serialized).not.toContain('local-record-id');
    expect(serialized).not.toContain('local-report-id');
    expect(serialized).not.toContain('base64');
    expect(payload.summary.factSnapshot).toHaveLength(1);
  });
});

describe('revokeDoctorShare', () => {
  it('成功：DELETE 到 ?token= 地址', async () => {
    const fetchMock = mockFetchOnce({ ok: true, body: { revoked: true } });
    await expect(revokeDoctorShare('AbC123_-xyZ0')).resolves.toBeUndefined();
    expect(fetchMock).toHaveBeenCalledWith(
      '/api/share-summary?token=AbC123_-xyZ0',
      { method: 'DELETE' },
    );
  });

  it('404 视为已撤销（幂等成功）', async () => {
    mockFetchOnce({ ok: false, status: 404, body: { error: '分享不存在或已被删除' } });
    await expect(revokeDoctorShare('AbC123_-xyZ0')).resolves.toBeUndefined();
  });

  it('其他错误抛中文错（优先服务端 error 文案）', async () => {
    mockFetchOnce({ ok: false, status: 500, body: { error: '服务暂不可用' } });
    await expect(revokeDoctorShare('AbC123_-xyZ0')).rejects.toThrow('服务暂不可用');
  });

  it('服务端无 error 文案时使用默认中文提示', async () => {
    mockFetchOnce({ ok: false, status: 503, body: {} });
    await expect(revokeDoctorShare('AbC123_-xyZ0')).rejects.toThrow('撤销失败，请稍后重试');
  });
});

describe('fetchDoctorShare', () => {
  it('接受 v:1 历史分享', async () => {
    mockFetchOnce({
      ok: true,
      body: { v: 1, patientName: '张三', summary: baseSummary() },
    });
    const result = await fetchDoctorShare('AbC123_-xyZ0');
    expect(result.v).toBe(1);
    expect(result.patientName).toBe('张三');
    expect(result.summary.id).toBe('sum-1');
  });

  it('接受 v:2 匿名分享', async () => {
    mockFetchOnce({ ok: true, body: { v: 2, summary: baseSummary() } });
    const result = await fetchDoctorShare('AbC123_-xyZ0');
    expect(result.v).toBe(2);
    expect(result.patientName).toBeUndefined();
  });

  it('v1 空字符串姓名归一为匿名', async () => {
    mockFetchOnce({ ok: true, body: { v: 1, patientName: '', summary: baseSummary() } });
    const result = await fetchDoctorShare('AbC123_-xyZ0');
    expect(result.patientName).toBeUndefined();
  });

  it('v 缺失或非 1/2 报错', async () => {
    mockFetchOnce({ ok: true, body: { v: 3, summary: baseSummary() } });
    await expect(fetchDoctorShare('AbC123_-xyZ0')).rejects.toThrow('分享内容格式无效');

    mockFetchOnce({ ok: true, body: { summary: baseSummary() } });
    await expect(fetchDoctorShare('AbC123_-xyZ0')).rejects.toThrow('分享内容格式无效');
  });

  it('404 / 410 分别映射为中文错误', async () => {
    mockFetchOnce({ ok: false, status: 404 });
    await expect(fetchDoctorShare('AbC123_-xyZ0')).rejects.toThrow('分享不存在或已被删除');

    mockFetchOnce({ ok: false, status: 410 });
    await expect(fetchDoctorShare('AbC123_-xyZ0')).rejects.toThrow('分享已过期，请让患者重新生成');
  });
});
