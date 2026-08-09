/**
 * 医生分享短链 — 纯逻辑（payload 净化 / token 规则）
 *
 * 被 share-summary.js（EdgeOne）与 netlify/functions/share-summary.mjs（本地开发镜像）
 * 共同 import；测试见 edge-functions-tests/share-payload.test.js。
 *
 * 隐私约定：分享绝不携带报告原图（imageDataUrl）、OCR 原文（rawText）、
 * OCR 元信息（ocrMeta）与报告指标原文片段（sourceText）。
 */

export const TOKEN_PATTERN = /^[A-Za-z0-9_-]{12}$/;

/** 递归移除报告原文、图片、OCR 元信息及本地记录内部 ID（防御性净化） */
const SENSITIVE_KEYS = new Set([
  'imageDataUrl',
  'rawText',
  'ocrMeta',
  'sourceText',
  'refRecordId',
  'refReportId',
]);

export function stripSensitiveKeys(value) {
  if (Array.isArray(value)) return value.map(stripSensitiveKeys);
  if (!value || typeof value !== 'object') return value;
  const out = {};
  for (const [key, item] of Object.entries(value)) {
    if (SENSITIVE_KEYS.has(key)) continue;
    out[key] = stripSensitiveKeys(item);
  }
  return out;
}

/**
 * 净化分享 payload。
 * - v:1：保持阶段3 之前的 record 结构（patientName 始终存在，可能为空字符串）
 * - v:2：缺省匿名，仅当 patientName 非空时携带（同样截断 40 字）
 * 返回 null 表示拒绝。
 */
export function sanitizePayload(rawValue) {
  if (!rawValue || typeof rawValue !== 'object') return null;
  if (rawValue.v !== 1 && rawValue.v !== 2) return null;

  // 显式净化：递归移除 imageDataUrl / rawText，即使客户端传了也丢弃
  const value = stripSensitiveKeys(rawValue);
  const s = value.summary;
  if (!s || typeof s !== 'object') return null;

  const from = asNumber(s.from);
  const to = asNumber(s.to);
  if (!from || !to) return null;

  const summary = {
    id: 'shared-summary',
    patientId: 'shared',
    from,
    to,
    chiefComplaint: trimString(s.chiefComplaint, 600),
    symptoms: trimString(s.symptoms, 1200),
    vitalsTrend: trimString(s.vitalsTrend, 1200),
    medications: trimString(s.medications, 1200),
    lifestyle: trimString(s.lifestyle, 1200),
    reportHighlights: trimString(s.reportHighlights, 1200),
    focusPoints: Array.isArray(s.focusPoints)
      ? s.focusPoints.map((item) => trimString(item, 200)).filter(Boolean).slice(0, 8)
      : [],
    markdown: '',
    createdAt: asNumber(s.createdAt) || Date.now(),
    updatedAt: asNumber(s.updatedAt) || Date.now(),
  };

  // 摘要 v2 可追溯字段（有则带，没有则不带；不破坏旧读取）
  if (s.schemaVersion === 2) summary.schemaVersion = 2;
  const claims = sanitizeClaims(s.claims);
  if (claims) summary.claims = claims;
  const references = sanitizeIdList(s.references, 10);
  if (references) summary.references = references;
  const factSnapshot = sanitizeFactSnapshot(s.factSnapshot);
  if (factSnapshot) summary.factSnapshot = factSnapshot;
  if (s.generatedBy && typeof s.generatedBy === 'object') {
    const provider = trimString(s.generatedBy.provider, 40);
    if (provider) {
      summary.generatedBy = { provider, model: trimString(s.generatedBy.model, 60) || undefined };
    }
  }

  const patientName = trimString(value.patientName, 40);
  if (value.v === 1) {
    return { v: 1, patientName, summary };
  }
  // v2 缺省不带姓名
  const payload = { v: 2, summary };
  if (patientName) payload.patientName = patientName;
  return payload;
}

function sanitizeClaims(value) {
  if (!Array.isArray(value)) return undefined;
  const claims = [];
  for (const item of value.slice(0, 40)) {
    if (!item || typeof item !== 'object') continue;
    const text = trimString(item.text, 500);
    const section = trimString(item.section, 40);
    if (!text || !section) continue;
    claims.push({
      id: trimString(item.id, 64),
      section,
      text,
      factIds: sanitizeIdList(item.factIds, 10) || [],
      sourceIds: sanitizeIdList(item.sourceIds, 10) || [],
    });
  }
  return claims.length ? claims : undefined;
}

function sanitizeFactSnapshot(value) {
  if (!Array.isArray(value)) return undefined;
  const facts = [];
  for (const item of value.slice(0, 80)) {
    if (!item || typeof item !== 'object') continue;
    const id = trimString(item.id, 80);
    const text = trimString(item.text, 300);
    if (!id || !text) continue;
    const fact = { id, kind: trimString(item.kind, 20), text };
    if (asNumber(item.factDate)) fact.factDate = asNumber(item.factDate);
    facts.push(fact);
  }
  return facts.length ? facts : undefined;
}

function sanitizeIdList(value, max) {
  if (!Array.isArray(value)) return undefined;
  const ids = value.map((item) => trimString(item, 80)).filter(Boolean).slice(0, max);
  return ids.length ? ids : undefined;
}

function trimString(value, max) {
  if (typeof value !== 'string') return '';
  return value.trim().slice(0, max);
}

function asNumber(value) {
  return typeof value === 'number' && Number.isFinite(value) ? value : 0;
}
