import { deflateSync, inflateSync, strFromU8, strToU8 } from 'fflate';
import type { ConsultationSummary } from '@/types';

export const OFFLINE_QR_MAX_BYTES = 620;

const OFFLINE_QR_BUDGETS = [
  { c: 120, sy: 180, vt: 180, me: 140, li: 100, rh: 140, fp: 3, fpc: 50 },
  { c: 80, sy: 120, vt: 120, me: 100, li: 80, rh: 100, fp: 3, fpc: 40 },
  { c: 50, sy: 80, vt: 80, me: 60, li: 50, rh: 60, fp: 2, fpc: 30 },
  { c: 40, sy: 60, vt: 60, me: 50, li: 40, rh: 50, fp: 1, fpc: 30 },
  { c: 36, sy: 48, vt: 48, me: 40, li: 0, rh: 36, fp: 1, fpc: 24 },
  { c: 32, sy: 36, vt: 40, me: 32, li: 0, rh: 0, fp: 1, fpc: 20 },
] as const;

interface SharedSummaryPayload {
  v: 1;
  patientName?: string;
  summary: ConsultationSummary;
}

interface CompactSharedSummaryPayload {
  v: 2;
  n?: string;
  s: {
    f?: number;
    t?: number;
    c?: string;
    sy?: string;
    vt?: string;
    me?: string;
    li?: string;
    rh?: string;
    fp?: string[];
  };
}

export function createOfflineDoctorShareUrl(
  summary: ConsultationSummary,
  patientName?: string,
  maxBytes?: number,
): string {
  const budgets = maxBytes ? [undefined, ...OFFLINE_QR_BUDGETS] : [undefined];
  let fallback = '';
  for (const budget of budgets) {
    const url = buildDoctorShareUrl(summary, patientName, budget);
    fallback = url;
    if (!maxBytes || getUtf8ByteLength(url) <= maxBytes) return url;
  }
  return fallback;
}

export function readOfflineDoctorShareFromUrl(): {
  summary: ConsultationSummary;
  patientName?: string;
} | null {
  const hash = window.location.hash.startsWith('#')
    ? window.location.hash.slice(1)
    : window.location.hash;
  const hashParams = new URLSearchParams(hash);
  const compressedToken = hashParams.get('z');
  const legacyToken = hashParams.get('d') ?? hashParams.get('data');
  if (!compressedToken && !legacyToken) return null;

  try {
    const text = compressedToken
      ? strFromU8(inflateSync(decodeBytes(compressedToken)))
      : decodeText(legacyToken!);
    const parsed = JSON.parse(text) as Partial<SharedSummaryPayload | CompactSharedSummaryPayload>;
    if (parsed.v === 2) return readCompactSharedSummary(parsed);
    if (parsed.v === 1 && isConsultationSummary(parsed.summary)) {
      return {
        summary: parsed.summary,
        patientName: typeof parsed.patientName === 'string' ? parsed.patientName : undefined,
      };
    }
    return null;
  } catch {
    return null;
  }
}

export function getUtf8ByteLength(value: string): number {
  return new TextEncoder().encode(value).length;
}

function buildDoctorShareUrl(
  summary: ConsultationSummary,
  patientName?: string,
  budget?: (typeof OFFLINE_QR_BUDGETS)[number],
): string {
  const payload: CompactSharedSummaryPayload = {
    v: 2,
    n: patientName,
    s: compactSummary(summary, budget),
  };
  const url = new URL('/d', window.location.origin);
  url.hash = `z=${encodeBytes(deflateSync(strToU8(JSON.stringify(payload)), { level: 9 }))}`;
  return url.toString();
}

function compactSummary(
  summary: ConsultationSummary,
  budget?: (typeof OFFLINE_QR_BUDGETS)[number],
): CompactSharedSummaryPayload['s'] {
  return stripEmpty({
    f: summary.from,
    t: summary.to,
    c: truncateText(summary.chiefComplaint, budget?.c),
    sy: truncateText(summary.symptoms, budget?.sy),
    vt: truncateText(summary.vitalsTrend, budget?.vt),
    me: truncateText(summary.medications, budget?.me),
    li: truncateText(summary.lifestyle, budget?.li),
    rh: truncateText(summary.reportHighlights, budget?.rh),
    fp: budget
      ? summary.focusPoints.slice(0, budget.fp).map((item) => truncateText(item, budget.fpc))
      : summary.focusPoints,
  });
}

function truncateText(value: string, max?: number): string {
  if (max === undefined || value.length <= max) return value;
  if (max <= 0) return '';
  return `${value.slice(0, Math.max(1, max - 1)).trimEnd()}…`;
}

function stripEmpty<T extends Record<string, unknown>>(value: T): T {
  const entries = Object.entries(value).filter(([, item]) => {
    if (item === undefined || item === '') return false;
    if (Array.isArray(item) && item.length === 0) return false;
    return true;
  });
  return Object.fromEntries(entries) as T;
}

function readCompactSharedSummary(
  payload: Partial<CompactSharedSummaryPayload>,
): { summary: ConsultationSummary; patientName?: string } | null {
  if (!payload.s || typeof payload.s !== 'object') return null;
  const summary = payload.s;
  const to = typeof summary.t === 'number' ? summary.t : Date.now();
  const from = typeof summary.f === 'number' ? summary.f : to;
  return {
    summary: {
      id: 'share',
      patientId: 'shared',
      from,
      to,
      chiefComplaint: typeof summary.c === 'string' ? summary.c : '',
      symptoms: typeof summary.sy === 'string' ? summary.sy : '',
      vitalsTrend: typeof summary.vt === 'string' ? summary.vt : '',
      medications: typeof summary.me === 'string' ? summary.me : '',
      lifestyle: typeof summary.li === 'string' ? summary.li : '',
      reportHighlights: typeof summary.rh === 'string' ? summary.rh : '',
      focusPoints: Array.isArray(summary.fp)
        ? summary.fp.filter((item): item is string => typeof item === 'string')
        : [],
      markdown: '',
      createdAt: to,
      updatedAt: to,
    },
    patientName: typeof payload.n === 'string' ? payload.n : undefined,
  };
}

function isConsultationSummary(value: unknown): value is ConsultationSummary {
  if (!value || typeof value !== 'object') return false;
  const summary = value as Partial<ConsultationSummary>;
  const stringFields: Array<keyof ConsultationSummary> = [
    'id',
    'patientId',
    'chiefComplaint',
    'symptoms',
    'vitalsTrend',
    'medications',
    'lifestyle',
    'reportHighlights',
    'markdown',
  ];
  return (
    stringFields.every((key) => typeof summary[key] === 'string') &&
    typeof summary.from === 'number' &&
    typeof summary.to === 'number' &&
    typeof summary.createdAt === 'number' &&
    typeof summary.updatedAt === 'number' &&
    Array.isArray(summary.focusPoints)
  );
}

function encodeBytes(bytes: Uint8Array): string {
  let binary = '';
  for (let i = 0; i < bytes.length; i += 1) binary += String.fromCharCode(bytes[i]);
  return btoa(binary).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/g, '');
}

function decodeBytes(token: string): Uint8Array {
  const base64 = token.replace(/-/g, '+').replace(/_/g, '/');
  const padded = base64.padEnd(base64.length + ((4 - (base64.length % 4)) % 4), '=');
  const binary = atob(padded);
  const bytes = new Uint8Array(binary.length);
  for (let i = 0; i < binary.length; i += 1) bytes[i] = binary.charCodeAt(i);
  return bytes;
}

function decodeText(token: string): string {
  return new TextDecoder().decode(decodeBytes(token));
}
