import { useState } from 'react';
import { FileText, BookOpen } from 'lucide-react';
import type { ConsultationSummary, SourceFact, SummaryClaim } from '@/types';
import { getEvidenceSource, getSourceShortName } from '@/services/evidence/sources';

/**
 * 摘要 v2 的可追溯渲染：每条 claim 文本后带来源标签。
 * - 「记录 ×N」芯片：点击展开对应事实快照（来自本地记录/已确认报告指标）
 * - 指南芯片：点击展开来源详情（标题/机构/版本/链接/适用限制）
 * Summary 页与 DoctorView 页共用。
 */

/** 是否为 v2 可追溯摘要 */
export function hasTraceableClaims(summary: ConsultationSummary): boolean {
  return summary.schemaVersion === 2 && Boolean(summary.claims?.length);
}

export function ClaimsSection({
  title,
  claims,
  factSnapshot,
  variant = 'default',
}: {
  title: string;
  claims: SummaryClaim[];
  factSnapshot?: SourceFact[];
  variant?: 'default' | 'accent' | 'focus';
}) {
  const [active, setActive] = useState<string | null>(null);
  if (!claims.length) return null;

  const toggle = (key: string) => setActive((cur) => (cur === key ? null : key));

  return (
    <section>
      <h3 className="text-xs font-bold text-primary-container mb-2 uppercase tracking-widest">
        {title}
      </h3>
      {variant === 'focus' ? (
        <ul className="space-y-2">
          {claims.map((claim, i) => (
            <li
              key={claim.id}
              className="text-sm text-on-surface bg-primary-fixed/30 rounded-lg px-3 py-2"
            >
              <div className="flex items-start gap-2">
                <span className="text-primary font-bold shrink-0">{i + 1}.</span>
                <div className="flex-1 space-y-1.5">
                  <span>{claim.text}</span>
                  <ClaimChips claim={claim} active={active} onToggle={toggle} />
                  <ClaimDetail claim={claim} factSnapshot={factSnapshot} active={active} />
                </div>
              </div>
            </li>
          ))}
        </ul>
      ) : (
        <div
          className={
            variant === 'accent'
              ? 'text-lg font-medium text-on-surface leading-relaxed bg-primary-fixed/30 rounded-lg p-4'
              : 'text-sm text-on-surface leading-relaxed'
          }
        >
          {claims.map((claim) => (
            <div key={claim.id} className="py-1 space-y-1.5">
              <span>{claim.text}</span>
              <ClaimChips claim={claim} active={active} onToggle={toggle} />
              <ClaimDetail claim={claim} factSnapshot={factSnapshot} active={active} />
            </div>
          ))}
        </div>
      )}
    </section>
  );
}

function ClaimChips({
  claim,
  active,
  onToggle,
}: {
  claim: SummaryClaim;
  active: string | null;
  onToggle: (key: string) => void;
}) {
  if (!claim.factIds.length && !claim.sourceIds.length) return null;
  return (
    <span className="flex flex-wrap gap-1.5">
      {claim.factIds.length > 0 && (
        <button
          type="button"
          onClick={() => onToggle(`${claim.id}|facts`)}
          className={`inline-flex items-center gap-1 rounded-full px-2 py-0.5 text-[11px] font-semibold transition ${
            active === `${claim.id}|facts`
              ? 'bg-primary text-white'
              : 'bg-primary-fixed text-primary hover:bg-primary-fixed/70'
          }`}
        >
          <FileText className="w-3 h-3" />
          记录 ×{claim.factIds.length}
        </button>
      )}
      {claim.sourceIds.map((sourceId) => {
        const source = getEvidenceSource(sourceId);
        const key = `${claim.id}|${sourceId}`;
        return (
          <button
            key={sourceId}
            type="button"
            onClick={() => onToggle(key)}
            className={`inline-flex items-center gap-1 rounded-full px-2 py-0.5 text-[11px] font-semibold transition ${
              active === key
                ? 'bg-tertiary text-white'
                : 'bg-tertiary-fixed text-on-tertiary-fixed hover:bg-tertiary-fixed/70'
            }`}
          >
            <BookOpen className="w-3 h-3" />
            {source ? getSourceShortName(source) : sourceId}
          </button>
        );
      })}
    </span>
  );
}

function ClaimDetail({
  claim,
  factSnapshot,
  active,
}: {
  claim: SummaryClaim;
  factSnapshot?: SourceFact[];
  active: string | null;
}) {
  if (active === `${claim.id}|facts`) {
    const snapshotById = new Map((factSnapshot ?? []).map((f) => [f.id, f]));
    return (
      <div className="rounded-lg border border-surface-container-high bg-surface-container-low p-3 space-y-1.5 text-xs font-normal">
        <div className="font-bold text-secondary">依据的本地记录</div>
        <ul className="space-y-1 list-disc pl-4 text-on-surface-variant">
          {claim.factIds.map((id) => {
            const fact = snapshotById.get(id);
            return <li key={id}>{fact ? fact.text : `（未找到事实快照：${id}）`}</li>;
          })}
        </ul>
      </div>
    );
  }
  const sourceId = active?.startsWith(`${claim.id}|`) && active !== `${claim.id}|facts`
    ? active.slice(`${claim.id}|`.length)
    : null;
  const source = sourceId ? getEvidenceSource(sourceId) : undefined;
  if (!source) return null;
  return (
    <div className="rounded-lg border border-surface-container-high bg-surface-container-low p-3 space-y-1 text-xs font-normal text-on-surface-variant">
      <div className="font-bold text-secondary">《{source.title}》</div>
      <p>
        发布机构：{source.publisher} · 版本：{source.version} · 发布：{source.publishDate}
      </p>
      <p>适用人群：{source.applicablePopulation}</p>
      <p>内置审核日期：{source.reviewedAt}</p>
      <a
        href={source.url}
        target="_blank"
        rel="noopener noreferrer"
        className="inline-block text-primary underline break-all"
      >
        查看来源链接
      </a>
      <p className="text-outline">指南信息仅作一般背景，不替代医院参考范围与医生判断</p>
    </div>
  );
}
