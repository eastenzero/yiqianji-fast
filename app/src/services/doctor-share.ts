import type { ConsultationSummary } from '@/types';

export interface DoctorSharePayloadV1 {
  v: 1;
  patientName?: string;
  summary: ConsultationSummary;
}

export interface DoctorSharePayloadV2 {
  v: 2;
  patientName?: string;
  summary: ConsultationSummary;
}

/** 分享 payload：v2 默认匿名（缺省不带 patientName），v1 仅用于读取历史分享 */
export type DoctorSharePayload = DoctorSharePayloadV1 | DoctorSharePayloadV2;

export interface DoctorShareOptions {
  /** 仅在显式为 true 且提供了 patientName 时，payload 才携带姓名 */
  includeName?: boolean;
  patientName?: string;
}

export interface PublishedDoctorShare {
  token: string;
  expiresAt: number;
  url: string;
}

interface ShareApiResponse {
  token: string;
  expiresAt: number;
}

interface StoredShareResponse {
  v?: number;
  patientName?: string;
  summary?: ConsultationSummary;
  createdAt?: number;
  expiresAt?: number;
}

const DEFAULT_PUBLIC_SHARE_ORIGIN = 'https://yiqianji-fast.xiaoguan.site';

/** 分享绝不携带的敏感字段（报告原图 / OCR 原文 / OCR 元信息），与服务端净化保持一致 */
const SHARE_SENSITIVE_KEYS = new Set([
  'imageDataUrl',
  'rawText',
  'ocrMeta',
  'sourceText',
  'refRecordId',
  'refReportId',
]);

export function createDoctorSharePayload(
  summary: ConsultationSummary,
  options: DoctorShareOptions = {},
): DoctorSharePayloadV2 {
  const payload: DoctorSharePayloadV2 = {
    v: 2,
    summary: sanitizeSummaryForShare(summary),
  };
  const patientName = options.includeName ? options.patientName?.trim() : '';
  if (patientName) payload.patientName = patientName;
  return payload;
}

export async function publishDoctorShare(
  summary: ConsultationSummary,
  options: DoctorShareOptions = {},
): Promise<PublishedDoctorShare> {
  const response = await fetch(getShareApiUrl(), {
    method: 'POST',
    headers: {
      'content-type': 'application/json',
    },
    body: JSON.stringify(createDoctorSharePayload(summary, options)),
  });

  if (!response.ok) {
    throw new Error(await readError(response, '短链生成失败，请稍后重试'));
  }

  const data = (await response.json()) as ShareApiResponse;
  if (!data.token) throw new Error('短链生成失败，请稍后重试');

  return {
    token: data.token,
    expiresAt: data.expiresAt,
    url: createPublishedShareUrl(data.token),
  };
}

/** 撤销已发布的分享；分享不存在（404）视为已撤销，幂等成功 */
export async function revokeDoctorShare(token: string): Promise<void> {
  const response = await fetch(getShareApiUrl(token), { method: 'DELETE' });
  if (response.ok || response.status === 404) return;
  throw new Error(await readError(response, '撤销失败，请稍后重试'));
}

export async function fetchDoctorShare(token: string): Promise<DoctorSharePayload> {
  const response = await fetch(getShareApiUrl(token));
  if (!response.ok) {
    if (response.status === 404) throw new Error('分享不存在或已被删除');
    if (response.status === 410) throw new Error('分享已过期，请让患者重新生成');
    throw new Error(await readError(response, '分享读取失败，请稍后重试'));
  }

  const data = (await response.json()) as StoredShareResponse;
  if ((data.v !== 1 && data.v !== 2) || !data.summary) throw new Error('分享内容格式无效');
  return {
    v: data.v,
    patientName: typeof data.patientName === 'string' && data.patientName ? data.patientName : undefined,
    summary: data.summary,
  } as DoctorSharePayload;
}

export function createPublishedShareUrl(token: string): string {
  const origin = (
    import.meta.env.VITE_DOCTOR_SHARE_PUBLIC_BASE || DEFAULT_PUBLIC_SHARE_ORIGIN
  ).replace(/\/+$/, '');
  return new URL(`/s/${encodeURIComponent(token)}`, `${origin}/`).toString();
}

export function hasShareApiBackend(): boolean {
  return Boolean(import.meta.env.VITE_DOCTOR_SHARE_API_BASE);
}

function sanitizeSummaryForShare(summary: ConsultationSummary): ConsultationSummary {
  return {
    ...(stripShareSensitiveKeys(summary) as ConsultationSummary),
    id: 'shared-summary',
    patientId: 'shared',
    markdown: '',
  };
}

function stripShareSensitiveKeys(value: unknown): unknown {
  if (Array.isArray(value)) return value.map(stripShareSensitiveKeys);
  if (!value || typeof value !== 'object') return value;
  const out: Record<string, unknown> = {};
  for (const [key, item] of Object.entries(value)) {
    if (SHARE_SENSITIVE_KEYS.has(key)) continue;
    out[key] = stripShareSensitiveKeys(item);
  }
  return out;
}

function getShareApiUrl(token?: string): string {
  const base = (import.meta.env.VITE_DOCTOR_SHARE_API_BASE || '/api/share-summary').replace(/\/+$/, '');
  return token ? `${base}?token=${encodeURIComponent(token)}` : base;
}

async function readError(response: Response, fallback: string): Promise<string> {
  try {
    const data = (await response.json()) as { error?: string };
    return data.error || fallback;
  } catch {
    return fallback;
  }
}
