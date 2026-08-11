import { useMemo, useState } from 'react';
import { useLiveQuery } from 'dexie-react-hooks';
import { Link } from 'react-router-dom';
import {
  AreaChart,
  Area,
  XAxis,
  YAxis,
  Tooltip,
  ResponsiveContainer,
  ReferenceLine,
  ReferenceArea,
} from 'recharts';
import {
  Sparkles,
  Copy,
  ArrowRight,
  Pill,
  BriefcaseMedical,
  Info,
  Upload,
  Loader2,
  FileImage,
  Building2,
  Calendar,
  X,
  Trash2,
  KeyRound,
  Check,
  Pencil,
  AlertTriangle,
} from 'lucide-react';
import { db, getRepositories } from '@/services/storage';
import { useAppStore } from '@/stores/app-store';
import { recognizeReport, recognizeReportViaTrial, OCRValidationError } from '@/services/ocr';
import type { OCRResult } from '@/services/ocr';
import { prepareReportImage } from '@/services/ocr/image';
import { verifyItem } from '@/services/ocr/rules';
import { formatFriendlyDate, cn } from '@/lib/utils';
import {
  hasValidOCRKey,
  getRuntimeConfig,
  getPlatformTrialOcrApiUrl,
  getPlatformTrialRemaining,
  hasCloudConsent,
  acceptCloudConsent,
} from '@/lib/config';
import type { MedicalReport, ReportItem, VitalRecord } from '@/types';
import demoReportUrl from '../../e2e/fixtures/demo-lab-report-clean.png?url';

type VitalMetric = 'bp' | 'bg' | 'hr' | 'temp';

const METRIC_LABELS: Record<VitalMetric, string> = {
  bp: '血压',
  bg: '血糖',
  hr: '心率',
  temp: '体温',
};

const METRIC_UNITS: Record<VitalMetric, string> = {
  bp: 'mmHg',
  bg: 'mmol/L',
  hr: 'bpm',
  temp: '℃',
};

const NORMAL_RANGES: Record<VitalMetric, [number, number]> = {
  bp: [110, 135], // 收缩压正常区间
  bg: [3.9, 6.1],
  hr: [60, 100],
  temp: [36, 37.2],
};

export default function Report() {
  const patientId = useAppStore((s) => s.currentPatientId)!;

  const [metric, setMetric] = useState<VitalMetric>('bp');

  const vitals = useLiveQuery(
    async () => db.vitals.where('patientId').equals(patientId).toArray(),
    [patientId],
    [] as VitalRecord[],
  );

  const meds = useLiveQuery(
    async () => db.medications.where('patientId').equals(patientId).toArray(),
    [patientId],
    [],
  );

  const reports = useLiveQuery(
    async () =>
      db.reports
        .where('patientId')
        .equals(patientId)
        .reverse()
        .sortBy('examinedAt'),
    [patientId],
    [] as MedicalReport[],
  );

  const latestSummary = useLiveQuery(
    async () => {
      const all = await db.summaries.where('patientId').equals(patientId).toArray();
      return all.sort((a, b) => b.createdAt - a.createdAt)[0];
    },
    [patientId],
  );

  // 构造 30 天趋势数据
  const chartData = useMemo(() => {
    if (!vitals) return [];
    const now = Date.now();
    const thirtyDaysAgo = now - 30 * 24 * 60 * 60 * 1000;

    const filtered = vitals
      .filter((v) => v.kind === metric && v.occurredAt >= thirtyDaysAgo)
      .sort((a, b) => a.occurredAt - b.occurredAt);

    return filtered.map((v) => {
      const date = new Date(v.occurredAt);
      const label = `${date.getMonth() + 1}/${date.getDate()}`;
      let value: number;
      if (metric === 'bp' && typeof v.value === 'object') {
        value = v.value.systolic;
      } else if (typeof v.value === 'number') {
        value = v.value;
      } else {
        value = 0;
      }
      const [low, high] = NORMAL_RANGES[metric];
      const abnormal = value < low || value > high;
      return { day: label, value, abnormal, ts: v.occurredAt };
    });
  }, [vitals, metric]);

  const avgValue = useMemo(() => {
    if (!chartData.length) return 0;
    const sum = chartData.reduce((acc, d) => acc + d.value, 0);
    return Math.round((sum / chartData.length) * 10) / 10;
  }, [chartData]);

  const anomalies = chartData.filter((d) => d.abnormal);

  // 用药依从性：最近 14 天应服次数 vs 实服次数（演示按 1/天）
  const medAdherence = useMemo(() => {
    if (!meds || meds.length === 0) return { rate: 0, status: '暂无数据' };
    const now = Date.now();
    const fourteenDaysAgo = now - 14 * 24 * 60 * 60 * 1000;
    const recent = meds.filter((m) => m.takenAt >= fourteenDaysAgo);
    const uniqueNames = new Set(recent.map((m) => m.name));
    // 估算：14 天 × 每种药每日 1 次
    const expected = uniqueNames.size * 14;
    const actual = recent.length;
    const rate = expected === 0 ? 0 : Math.min(100, Math.round((actual / expected) * 100));
    let status = '需要改进';
    if (rate >= 90) status = '非常优异';
    else if (rate >= 75) status = '表现良好';
    else if (rate >= 50) status = '尚可';
    return { rate, status };
  }, [meds]);

  // 用药汇总（按药名去重，展示前 2 种）
  const medSummary = useMemo(() => {
    if (!meds) return [] as { name: string; dosage: string; frequency: string; daysSinceLast: number }[];
    const grouped = new Map<string, typeof meds>();
    meds.forEach((m) => {
      const arr = grouped.get(m.name) || [];
      arr.push(m);
      grouped.set(m.name, arr);
    });
    return Array.from(grouped.entries())
      .slice(0, 3)
      .map(([name, list]) => {
        const sorted = list.sort((a, b) => b.takenAt - a.takenAt);
        const latest = sorted[0];
        const daysSinceLast = Math.floor(
          (Date.now() - latest.takenAt) / (24 * 60 * 60 * 1000),
        );
        return {
          name,
          dosage: latest.dosage,
          frequency: latest.frequency,
          daysSinceLast,
        };
      });
  }, [meds]);

  return (
    <div className="space-y-8 animate-in fade-in duration-500 pb-10">
      {/* Header */}
      <section className="flex items-end justify-between gap-4 flex-wrap">
        <div>
          <h2 className="text-3xl font-bold text-on-surface tracking-tight mb-2 font-headline">
            健康报告
          </h2>
          <p className="text-secondary font-medium text-sm">
            面向医生的近期健康概览 · 更新于 {formatFriendlyDate(Date.now())}
          </p>
        </div>
      </section>

      {/* 就诊述求摘要 */}
      <SummaryCard summary={latestSummary} />

      {/* 体征趋势图 */}
      <VitalsTrendCard
        data={chartData}
        metric={metric}
        onChangeMetric={setMetric}
        avg={avgValue}
        anomalies={anomalies}
      />

      {/* 用药依从性 + 检查报告档案 */}
      <div className="grid grid-cols-1 gap-6">
        <MedicationComplianceCard
          rate={medAdherence.rate}
          status={medAdherence.status}
          meds={medSummary}
        />
        <ReportsTimelineCard reports={reports ?? []} />
      </div>

      {/* 免责声明 */}
      <footer className="pt-8 pb-4">
        <div className="bg-surface-container-high/40 rounded-2xl p-6 border border-surface-container">
          <div className="flex items-center gap-2 mb-3">
            <Info className="text-tertiary w-5 h-5" />
            <span className="font-bold text-secondary">免责声明</span>
          </div>
          <p className="text-xs text-secondary leading-relaxed font-medium">
            本报告由 AI 基于您的本地记录自动整理，仅用于辅助医患沟通。生成内容不代表医疗诊断或处方建议。所有医疗决策必须由执业医师根据实际面诊情况做出。如感到严重不适，请立即就医。
          </p>
        </div>
      </footer>
    </div>
  );
}

/* ========== 子组件 ========== */

function SummaryCard({
  summary,
}: {
  summary: import('@/types').ConsultationSummary | undefined;
}) {
  if (!summary) {
    return (
      <div className="bg-surface-container-lowest rounded-3xl p-8 text-center shadow-[0_-8px_32px_rgba(0,102,136,0.06)] border border-surface-container">
        <Sparkles className="w-10 h-10 text-primary/40 mx-auto mb-3" />
        <h3 className="font-bold text-on-surface mb-2 font-headline">尚未生成就诊摘要</h3>
        <p className="text-sm text-secondary mb-4">让 AI 基于近期记录整理医生可读摘要</p>
        <Link
          to="/summary"
          className="inline-flex items-center gap-1.5 px-5 h-11 rounded-xl bg-gradient-medical text-white font-semibold active:scale-95 transition"
        >
          <Sparkles className="w-4 h-4" />
          前往摘要页
        </Link>
      </div>
    );
  }

  return (
    <div className="bg-surface-container-lowest rounded-3xl overflow-hidden shadow-[0_-8px_32px_rgba(0,102,136,0.06)] relative border border-surface-container">
      <div className="absolute top-0 left-0 w-1.5 h-full bg-primary" />
      <div className="p-6">
        <div className="flex items-center justify-between mb-6 flex-wrap gap-2">
          <div className="flex items-center gap-2 px-3 py-1 bg-primary-container/10 rounded-full border border-primary-container/20">
            <Sparkles className="text-primary w-4 h-4" />
            <span className="text-primary font-bold text-xs uppercase tracking-wider">
              AI Generated
            </span>
          </div>
          <button
            onClick={() => {
              if (summary.markdown) {
                navigator.clipboard.writeText(summary.markdown).catch(() => { });
              }
            }}
            className="flex items-center gap-1 text-primary text-sm font-bold hover:opacity-80 transition-opacity"
          >
            <Copy className="w-4 h-4" />
            复制全文
          </button>
        </div>

        <h3 className="text-xl font-bold mb-4 font-headline">就诊述求摘要</h3>
        <div className="space-y-4 text-on-surface leading-loose text-[17px] font-body opacity-90">
          {summary.chiefComplaint && <p>{summary.chiefComplaint}</p>}
          {summary.symptoms && (
            <p className="text-[15px] text-on-surface-variant">{summary.symptoms}</p>
          )}
          {summary.vitalsTrend && (
            <p className="text-[15px] text-on-surface-variant">{summary.vitalsTrend}</p>
          )}
        </div>

        <div className="mt-8 pt-6 border-t border-outline-variant/20 flex items-center justify-between flex-wrap gap-2">
          <span className="text-xs text-outline">
            覆盖 {formatFriendlyDate(summary.from)} – {formatFriendlyDate(summary.to)}
          </span>
          <Link
            to="/summary"
            className="text-primary text-sm font-bold flex items-center gap-1 group"
          >
            查看完整摘要
            <ArrowRight className="w-4 h-4 group-hover:translate-x-1 transition-transform" />
          </Link>
        </div>
      </div>
    </div>
  );
}

function VitalsTrendCard({
  data,
  metric,
  onChangeMetric,
  avg,
  anomalies,
}: {
  data: { day: string; value: number; abnormal: boolean; ts: number }[];
  metric: VitalMetric;
  onChangeMetric: (m: VitalMetric) => void;
  avg: number;
  anomalies: { day: string; value: number; ts: number }[];
}) {
  const [low, high] = NORMAL_RANGES[metric];
  const unit = METRIC_UNITS[metric];

  return (
    <div className="bg-surface-container-lowest rounded-3xl p-6 shadow-[0_-8px_32px_rgba(0,102,136,0.06)] border border-surface-container">
      <div className="flex flex-col justify-between mb-8 gap-4">
        <h3 className="text-xl font-bold font-headline">体征趋势 (30天)</h3>
        <div className="flex bg-surface-container rounded-2xl p-1 gap-1 overflow-x-auto hide-scrollbar">
          {(['bp', 'bg', 'hr', 'temp'] as VitalMetric[]).map((m) => (
            <button
              key={m}
              onClick={() => onChangeMetric(m)}
              className={cn(
                'px-5 py-2 rounded-xl text-sm whitespace-nowrap transition-all font-medium',
                metric === m
                  ? 'bg-surface-container-lowest text-primary font-bold shadow-sm'
                  : 'text-on-surface-variant hover:bg-surface-container-highest',
              )}
            >
              {METRIC_LABELS[m]}
            </button>
          ))}
        </div>
      </div>

      {data.length === 0 ? (
        <div className="h-64 flex flex-col items-center justify-center text-outline text-sm rounded-2xl bg-surface-container-low/40 border border-dashed border-outline-variant/40">
          <FileImage className="w-8 h-8 mb-2 opacity-40" />
          最近 30 天暂无{METRIC_LABELS[metric]}记录
        </div>
      ) : (
        <>
          <div className="relative h-64 w-full bg-surface-container-low/30 rounded-2xl pt-4 pb-2 pr-4 overflow-hidden border border-outline-variant/10">
            <ResponsiveContainer width="100%" height="100%">
              <AreaChart data={data} margin={{ top: 10, right: 10, left: -20, bottom: 0 }}>
                <defs>
                  <linearGradient id="colorTrend" x1="0" y1="0" x2="0" y2="1">
                    <stop offset="5%" stopColor="var(--color-primary)" stopOpacity={0.25} />
                    <stop offset="95%" stopColor="var(--color-primary)" stopOpacity={0} />
                  </linearGradient>
                </defs>
                <XAxis
                  dataKey="day"
                  axisLine={false}
                  tickLine={false}
                  tick={{ fill: 'var(--color-outline)', fontSize: 12 }}
                  interval="preserveStartEnd"
                  dy={10}
                />
                <YAxis
                  domain={['dataMin - 5', 'dataMax + 5']}
                  axisLine={false}
                  tickLine={false}
                  tick={{ fill: 'var(--color-outline)', fontSize: 12 }}
                />
                <ReferenceArea
                  y1={low}
                  y2={high}
                  fill="var(--color-primary-fixed-dim)"
                  fillOpacity={0.12}
                  ifOverflow="extendDomain"
                />
                <Tooltip
                  contentStyle={{
                    borderRadius: '12px',
                    border: 'none',
                    boxShadow: '0 4px 16px rgba(0,0,0,0.1)',
                    padding: '8px 12px',
                  }}
                  formatter={(val) => [`${val} ${unit}`, METRIC_LABELS[metric]] as [string, string]}
                  labelFormatter={(label) => `日期 ${String(label ?? '')}`}
                />
                <Area
                  type="monotone"
                  dataKey="value"
                  stroke="var(--color-primary)"
                  strokeWidth={3}
                  fillOpacity={1}
                  fill="url(#colorTrend)"
                  activeDot={{ r: 6, fill: 'var(--color-primary)', stroke: 'white', strokeWidth: 2 }}
                />
                {anomalies.map((a) => (
                  <ReferenceLine
                    key={a.ts}
                    x={a.day}
                    stroke="var(--color-error)"
                    strokeDasharray="3 3"
                    strokeOpacity={0.6}
                  />
                ))}
              </AreaChart>
            </ResponsiveContainer>
            {anomalies.length > 0 && (
              <div className="absolute right-4 top-4 bg-error text-on-error text-[10px] px-2 py-1 flex items-center justify-center rounded font-bold shadow-sm z-10">
                异常 {anomalies.length} 次
              </div>
            )}
          </div>

          <div className="flex justify-between items-center mt-6 flex-wrap gap-3">
            <div className="flex items-center gap-4">
              <div className="flex items-center gap-2">
                <span className="w-3 h-3 rounded-full bg-primary-fixed-dim/40 border border-primary/30" />
                <span className="text-xs text-on-surface-variant font-medium">正常范围</span>
              </div>
              <div className="flex items-center gap-2">
                <span className="w-3 h-3 rounded-full bg-error" />
                <span className="text-xs text-on-surface-variant font-medium">异常波动</span>
              </div>
            </div>
            <p className="text-sm font-bold text-on-surface">
              平均值：<span className="text-primary">{avg} {unit}</span>
            </p>
          </div>
        </>
      )}
    </div>
  );
}

function MedicationComplianceCard({
  rate,
  status,
  meds,
}: {
  rate: number;
  status: string;
  meds: { name: string; dosage: string; frequency: string; daysSinceLast: number }[];
}) {
  return (
    <div className="bg-surface-container-lowest rounded-3xl p-6 shadow-[0_4px_24px_rgba(0,102,136,0.04)] border-l-[6px] border-primary border-y border-r border-y-surface-container border-r-surface-container">
      <div className="flex items-center justify-between mb-6">
        <h3 className="text-xl font-bold font-headline">用药状况</h3>
        <span className="text-primary font-bold text-3xl font-headline">{rate}%</span>
      </div>

      <div className="mb-8">
        <div className="flex justify-between text-sm text-on-surface-variant mb-2 font-medium">
          <span>近 14 天依从性</span>
          <span className="text-primary font-bold">{status}</span>
        </div>
        <div className="h-3 w-full bg-surface-container-highest rounded-full overflow-hidden">
          <div
            className="h-full bg-gradient-medical rounded-full transition-all duration-1000 ease-out"
            style={{ width: `${rate}%` }}
          />
        </div>
      </div>

      {meds.length === 0 ? (
        <div className="text-center text-outline text-sm py-4">
          还没有用药记录
          <Link to="/record?type=medication" className="text-primary underline ml-1">
            去添加
          </Link>
        </div>
      ) : (
        <ul className="space-y-5">
          {meds.map((m, idx) => (
            <li key={idx} className="flex items-start gap-4">
              <div
                className={cn(
                  'w-12 h-12 rounded-[1rem] flex items-center justify-center shrink-0 border',
                  idx % 2 === 0
                    ? 'bg-cyan-50 border-cyan-100'
                    : 'bg-orange-50 border-orange-100',
                )}
              >
                {idx % 2 === 0 ? (
                  <Pill className="text-cyan-700 w-6 h-6" />
                ) : (
                  <BriefcaseMedical className="text-tertiary w-6 h-6" />
                )}
              </div>
              <div className="flex-1 min-w-0">
                <p className="font-bold text-on-surface text-[15px] truncate">{m.name}</p>
                <p className="text-sm text-secondary mt-0.5">
                  {m.dosage} · {m.frequency}
                </p>
                {m.daysSinceLast <= 1 ? (
                  <span className="inline-block mt-2 text-[10px] bg-secondary-container text-on-secondary-container px-2 py-0.5 rounded font-bold tracking-wide">
                    今日已记录
                  </span>
                ) : (
                  <p className="text-xs text-error font-bold mt-1 flex items-center gap-1">
                    <Info className="w-3 h-3" />
                    {m.daysSinceLast} 天未记录
                  </p>
                )}
              </div>
            </li>
          ))}
        </ul>
      )}
    </div>
  );
}

function ReportsTimelineCard({ reports }: { reports: MedicalReport[] }) {
  const [selectedReport, setSelectedReport] = useState<MedicalReport | null>(null);
  const [showAll, setShowAll] = useState(false);
  const visibleReports = showAll ? reports : reports.slice(0, 5);

  return (
    <div className="bg-surface-container-lowest rounded-3xl p-6 shadow-[0_4px_24px_rgba(0,102,136,0.04)] border border-surface-container">
      <h3 className="text-xl font-bold mb-6 font-headline">检查报告档案</h3>
      {reports.length === 0 ? (
        <div className="text-center py-8 text-outline text-sm">
          <FileImage className="w-10 h-10 mx-auto mb-2 opacity-30" />
          还没有可供医生查看的检查报告
          <div className="mt-3">
            <Link
              to="/record?type=report"
              className="inline-flex items-center gap-1.5 text-primary font-semibold hover:underline"
            >
              <Upload className="w-3.5 h-3.5" />
              前往记录页上传
            </Link>
          </div>
        </div>
      ) : (
        <div className="space-y-6 relative before:absolute before:left-[19px] before:top-2 before:bottom-2 before:w-px before:bg-outline-variant/30">
          {visibleReports.map((r, idx) => {
            const hasAbnormal = r.items.some(
              (i) => i.abnormal && i.abnormal !== 'normal',
            );
            const pendingCount = r.items.filter(
              (i) => i.verificationStatus === 'pending',
            ).length;
            return (
              <div key={r.id} className="relative pl-10">
                <div className="absolute left-0 top-1 w-10 h-10 flex items-center justify-center bg-surface-container-lowest">
                  <div
                    className={cn(
                      'w-3 h-3 rounded-full ring-4 shadow-sm',
                      idx === 0
                        ? hasAbnormal || pendingCount > 0
                          ? 'bg-error ring-error/20'
                          : 'bg-primary ring-primary/20'
                        : 'bg-outline-variant ring-outline-variant/20',
                    )}
                  />
                </div>
                <button
                  type="button"
                  onClick={() => setSelectedReport(r)}
                  className={cn(
                    'w-full p-3 rounded-2xl transition-colors text-left',
                    idx === 0
                      ? 'bg-surface/50 border border-surface-container-high hover:bg-surface-container-low cursor-pointer'
                      : 'hover:bg-surface-container-low',
                  )}
                  aria-label={`查看并核对报告：${r.title}`}
                >
                  <div className="flex items-center gap-2 mb-1 flex-wrap">
                    <p
                      className={cn(
                        'text-xs font-bold',
                        idx === 0 ? 'text-primary' : 'text-outline',
                      )}
                    >
                      {formatFriendlyDate(r.examinedAt)}
                    </p>
                    {pendingCount > 0 && (
                      <span className="text-[10px] font-bold px-2 py-0.5 rounded-full bg-error text-on-error">
                        待核对 {pendingCount} 项
                      </span>
                    )}
                    {r.importStatus === 'failed' && (
                      <span className="text-[10px] font-bold px-2 py-0.5 rounded-full bg-error-container text-on-error-container">
                        识别失败
                      </span>
                    )}
                  </div>
                  <p className="font-bold text-on-surface text-[15px]">{r.title}</p>
                  <p className="text-sm text-secondary line-clamp-2 mt-1.5 leading-relaxed">
                    {r.hospital ? `${r.hospital} · ` : ''}
                    {r.aiNotes ||
                      `共 ${r.items.length} 项指标${hasAbnormal ? '，存在异常' : ''}`}
                  </p>
                </button>
              </div>
            );
          })}
        </div>
      )}
      {reports.length > 5 && (
        <button
          type="button"
          onClick={() => setShowAll((value) => !value)}
          className="w-full mt-6 py-3.5 bg-surface-container text-on-secondary-container rounded-xl font-bold text-sm hover:bg-surface-container-high active:scale-95 transition-all"
        >
          {showAll ? '收起报告列表' : `查看全部 ${reports.length} 份报告`}
        </button>
      )}
      {selectedReport && (
        <ReportReviewModal report={selectedReport} onClose={() => setSelectedReport(null)} />
      )}
    </div>
  );
}

export function ReportUploadPanel({ patientId }: { patientId: string }) {
  const [uploading, setUploading] = useState(false);
  const [loadingDemo, setLoadingDemo] = useState(false);
  const [showDemoPicker, setShowDemoPicker] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [preview, setPreview] = useState<MedicalReport | null>(null);
  const [pendingConsentFile, setPendingConsentFile] = useState<File | null>(null);
  const [trialRemaining, setTrialRemaining] = useState(getPlatformTrialRemaining());

  const directOk = hasValidOCRKey();
  const trialConfigured = Boolean(getPlatformTrialOcrApiUrl());
  const trialAvailable = !directOk && trialConfigured && trialRemaining > 0;

  const onFile = async (file: File) => {
    if (directOk) {
      await processFile(file, false);
      return;
    }
    if (!trialAvailable) {
      setError(
        trialConfigured
          ? '免费试用次数已用完，请在设置页填入通义千问 API Key'
          : '请先在设置中填入通义千问 OCR API Key',
      );
      return;
    }
    // 首次走云端前必须显式同意
    if (!hasCloudConsent()) {
      setPendingConsentFile(file);
      return;
    }
    await processFile(file, true);
  };

  const processFile = async (file: File, useTrial: boolean) => {
    setError(null);
    setUploading(true);
    try {
      const prepared = await prepareReportImage(file);
      const startedAt = Date.now();
      try {
        let result: OCRResult;
        let model: string;
        if (useTrial) {
          const trial = await recognizeReportViaTrial(prepared.dataUrl);
          result = trial.result;
          model = 'qwen3.7-flash-2026-07-15（平台试用）';
          setTrialRemaining(trial.remaining);
        } else {
          result = await recognizeReport(prepared.dataUrl);
          model = getRuntimeConfig().qwenVlModel;
        }
        const report = await createReportFromOcr(
          patientId,
          result,
          prepared,
          Date.now() - startedAt,
          model,
        );
        setPreview(report);
      } catch (e) {
        if (!(e instanceof OCRValidationError)) throw e;
        // 结构化识别失败（重试后仍失败）：保留原图入库，标记 failed
        const report = await createFailedReport(patientId, prepared);
        setPreview(report);
      }
    } catch (e) {
      setError(e instanceof Error ? e.message : '识别失败');
    } finally {
      setUploading(false);
    }
  };

  const useDemoReport = async () => {
    setError(null);
    setLoadingDemo(true);
    try {
      const response = await fetch(demoReportUrl);
      if (!response.ok) throw new Error('演示报告加载失败，请刷新页面后重试');
      const blob = await response.blob();
      const file = new File([blob], 'demo-lab-report-clean.png', {
        type: blob.type || 'image/png',
      });
      setShowDemoPicker(false);
      await onFile(file);
    } catch (e) {
      setError(e instanceof Error ? e.message : '演示报告加载失败');
    } finally {
      setLoadingDemo(false);
    }
  };

  return (
    <>
      <section className="bg-white rounded-3xl p-6 shadow-sm border border-surface-container">
        <div className="flex items-start gap-4">
          <div className="w-12 h-12 rounded-2xl bg-primary-fixed text-primary flex items-center justify-center shrink-0">
            <FileImage className="w-6 h-6" />
          </div>
          <div>
            <div className="flex items-center gap-2 flex-wrap">
              <h3 className="text-lg font-bold text-on-surface font-headline">上传检查报告</h3>
              <span className="rounded-full bg-primary-fixed px-2 py-0.5 text-[10px] font-bold text-primary">
                答辩演示模式
              </span>
            </div>
            <p className="text-sm text-secondary mt-1 leading-relaxed">
              网页已内置脱敏合成检验单，无需连接 U 盘或选择本地文件。
            </p>
          </div>
        </div>

        <button
          onClick={() => setShowDemoPicker(true)}
          disabled={uploading || loadingDemo}
          className={cn(
            'mt-5 w-full h-12 px-5 rounded-xl bg-gradient-medical text-white font-semibold shadow-lg active:scale-[0.98] transition flex items-center justify-center gap-2 disabled:opacity-60',
          )}
        >
          {uploading ? (
            <>
              <Loader2 className="w-4 h-4 animate-spin" />
              AI 识别中
            </>
          ) : (
            <>
              <Upload className="w-4 h-4" />
              上传报告
            </>
          )}
        </button>

        {error && (
          <div className="text-sm text-error flex items-start gap-2 mt-3">
            <X className="w-4 h-4 mt-0.5 shrink-0" />
            <span>{error}</span>
            {!hasValidOCRKey() && (
              <Link to="/settings" className="underline ml-auto shrink-0 flex items-center gap-1">
                <KeyRound className="w-3 h-3" /> 去设置
              </Link>
            )}
          </div>
        )}
        {!directOk && trialConfigured && (
          <div className="text-xs text-outline mt-3 text-center">
            剩余免费试用 {trialRemaining} 次（与摘要共用）
          </div>
        )}
        <p className="text-xs text-outline mt-4 leading-relaxed">
          点击后先预览测试样例；确认后执行真实 OCR，异常与不确定项目仍需人工核对。
        </p>
      </section>
      {showDemoPicker && (
        <DemoReportModal
          imageUrl={demoReportUrl}
          loading={loadingDemo}
          onConfirm={() => void useDemoReport()}
          onClose={() => setShowDemoPicker(false)}
        />
      )}
      {preview && <ReportReviewModal report={preview} onClose={() => setPreview(null)} />}
      {pendingConsentFile && (
        <CloudConsentModal
          onAccept={() => {
            acceptCloudConsent();
            const f = pendingConsentFile;
            setPendingConsentFile(null);
            if (f) processFile(f, true);
          }}
          onCancel={() => {
            setPendingConsentFile(null);
          }}
        />
      )}
    </>
  );
}

function DemoReportModal({
  imageUrl,
  loading,
  onConfirm,
  onClose,
}: {
  imageUrl: string;
  loading: boolean;
  onConfirm: () => void;
  onClose: () => void;
}) {
  return (
    <div
      className="fixed inset-0 z-[100] bg-black/50 backdrop-blur-sm flex items-center justify-center p-4 animate-in fade-in duration-200"
      onClick={onClose}
    >
      <div
        className="bg-white rounded-3xl max-w-lg w-full max-h-[90vh] overflow-auto shadow-2xl"
        onClick={(e) => e.stopPropagation()}
      >
        <header className="px-6 py-4 bg-primary-fixed/50 flex items-center justify-between sticky top-0 backdrop-blur z-10">
          <div>
            <h3 className="font-bold text-primary font-headline">上传测试样例图片</h3>
            <p className="text-xs text-secondary mt-0.5">网页内置 · 脱敏合成数据</p>
          </div>
          <button
            onClick={onClose}
            disabled={loading}
            className="p-1.5 hover:bg-white/60 rounded-full transition disabled:opacity-50"
            aria-label="关闭"
          >
            <X className="w-4 h-4 text-secondary" />
          </button>
        </header>
        <div className="p-6 space-y-4">
          <div className="rounded-2xl overflow-hidden border border-surface-container bg-surface-container-low">
            <img
              src={imageUrl}
              alt="脱敏合成综合检验报告单测试样例"
              className="w-full max-h-[48vh] object-contain"
            />
          </div>
          <div className="rounded-xl bg-primary-fixed/35 p-3 text-xs text-secondary leading-relaxed">
            这是一份专用于答辩的合成检验报告，不对应任何真实患者、医院或医疗结果。确认后会继续走真实 OCR 与人工核对流程。
          </div>
          <div className="flex gap-3">
            <button
              onClick={onClose}
              disabled={loading}
              className="flex-1 h-11 rounded-xl bg-surface-container text-secondary font-semibold hover:bg-surface-container-high transition disabled:opacity-50"
            >
              取消
            </button>
            <button
              onClick={onConfirm}
              disabled={loading}
              className="flex-[1.7] h-11 rounded-xl bg-gradient-medical text-white font-semibold active:scale-[0.98] transition disabled:opacity-60 flex items-center justify-center gap-2"
            >
              {loading ? (
                <>
                  <Loader2 className="w-4 h-4 animate-spin" />
                  正在载入样例
                </>
              ) : (
                <>
                  <Upload className="w-4 h-4" />
                  使用测试样例并识别
                </>
              )}
            </button>
          </div>
        </div>
      </div>
    </div>
  );
}

type PreparedImage = Awaited<ReturnType<typeof prepareReportImage>>;

/** 识别成功：本地规则复核后入库（直连与试用通道共用） */
async function createReportFromOcr(
  patientId: string,
  result: OCRResult,
  prepared: PreparedImage,
  durationMs: number,
  model: string,
): Promise<MedicalReport> {
  // 本地规则复核：能确认的直接导入，其余标 pending 待核对
  const items: ReportItem[] = result.items.map((it) => {
    const outcome = verifyItem(it);
    return {
      name: it.name,
      value: it.value,
      unit: it.unit,
      reference: it.reference,
      abnormal: it.abnormal,
      sourceText: it.sourceText,
      verificationStatus: outcome.status,
      verificationReason: outcome.status === 'pending' ? outcome.reason : undefined,
    };
  });
  const examinedAt = result.examinedAt ? new Date(result.examinedAt).getTime() : Date.now();
  const hasPending = items.some((i) => i.verificationStatus === 'pending');
  return getRepositories().reports.create({
    patientId,
    title: result.title || '检查报告',
    hospital: result.hospital,
    examinedAt: isNaN(examinedAt) ? Date.now() : examinedAt,
    imageDataUrl: prepared.dataUrl,
    rawText: result.rawText,
    items,
    documentType: result.documentType,
    importStatus: hasPending ? 'partial' : 'imported',
    ocrMeta: {
      model,
      durationMs,
      imageBytes: prepared.bytes,
      imageWidth: prepared.width,
      imageHeight: prepared.height,
      preparedAt: Date.now(),
    },
    schemaVersion: 2,
  });
}

/** 结构化识别失败（重试后仍失败）：保留原图入库，标记 failed */
async function createFailedReport(
  patientId: string,
  prepared: PreparedImage,
): Promise<MedicalReport> {
  return getRepositories().reports.create({
    patientId,
    title: '未能识别的报告',
    examinedAt: Date.now(),
    imageDataUrl: prepared.dataUrl,
    items: [],
    importStatus: 'failed',
    warnings: ['结构化识别失败，已保留原图，可稍后重试或手动录入'],
    schemaVersion: 2,
  });
}

/**
 * 首次使用平台试用（云端）识别前的显式同意弹窗。
 * 必须如实披露接收方与数据保存策略，不得出现「完全不留云端」之类宣传。
 */
function CloudConsentModal({
  onAccept,
  onCancel,
}: {
  onAccept: () => void;
  onCancel: () => void;
}) {
  return (
    <div
      className="fixed inset-0 z-[100] bg-black/50 backdrop-blur-sm flex items-center justify-center p-4 animate-in fade-in duration-200"
      onClick={onCancel}
    >
      <div
        className="bg-white rounded-3xl max-w-lg w-full max-h-[90vh] overflow-auto shadow-2xl"
        onClick={(e) => e.stopPropagation()}
      >
        <header className="px-6 py-4 bg-primary-fixed/40 flex items-center justify-between sticky top-0 backdrop-blur z-10">
          <h3 className="font-bold text-primary font-headline">云端处理同意</h3>
          <button
            onClick={onCancel}
            className="p-1.5 hover:bg-white/60 rounded-full transition"
            aria-label="关闭"
          >
            <X className="w-4 h-4 text-secondary" />
          </button>
        </header>
        <div className="p-6 space-y-4">
          <p className="text-sm text-on-surface leading-relaxed">
            你还没有配置自己的 API Key。使用免费试用识别报告前，请确认你了解并同意以下事项：
          </p>
          <ul className="space-y-3 text-sm text-on-surface-variant leading-relaxed">
            <li>
              <b className="text-on-surface">接收方：</b>
              本平台试用服务仅做转发，实际识别模型由阿里云百炼（DashScope）提供。
            </li>
            <li>
              <b className="text-on-surface">处理目的：</b>
              检验报告的文字识别与结构化整理，不做诊断或点评。
            </li>
            <li>
              <b className="text-on-surface">上传内容：</b>
              压缩后的报告图片（原图已压缩并移除 EXIF 信息）。
            </li>
            <li>
              <b className="text-on-surface">数据保存：</b>
              我们的服务器不保存你的图片和识别文本；但阿里云百炼可能按其规则依法保存模型调用数据。
            </li>
            <li>
              <b className="text-on-surface">撤回方式：</b>
              可随时在「设置 → 隐私与数据」撤回同意，撤回后不再使用云端识别。
            </li>
          </ul>
          <div className="flex gap-3 pt-2">
            <button
              onClick={onCancel}
              className="flex-1 h-11 rounded-xl bg-surface-container text-secondary font-semibold hover:bg-surface-container-high transition"
            >
              取消
            </button>
            <button
              onClick={onAccept}
              className="flex-1 h-11 rounded-xl bg-gradient-medical text-white font-semibold active:scale-[0.98] transition"
            >
              同意并继续
            </button>
          </div>
        </div>
      </div>
    </div>
  );
}

const DOCUMENT_TYPE_LABELS: Record<string, string> = {
  blood: '血常规',
  urine: '尿常规',
  biochemistry: '生化',
  'liver-kidney': '肝肾功能',
  'lipid-glucose': '血脂血糖',
  other: '其他',
};

function itemsEqual(a: ReportItem, b: ReportItem): boolean {
  return (
    a.name === b.name &&
    a.value === b.value &&
    (a.unit || '') === (b.unit || '') &&
    (a.reference || '') === (b.reference || '') &&
    (a.abnormal || 'normal') === (b.abnormal || 'normal')
  );
}

function ReportReviewModal({
  report,
  onClose,
}: {
  report: MedicalReport;
  onClose: () => void;
}) {
  // 编辑态副本：确认/编辑先改本地，点"完成"统一写回
  const [items, setItems] = useState<ReportItem[]>(report.items);
  const [editingIdx, setEditingIdx] = useState<number | null>(null);
  const [saving, setSaving] = useState(false);

  const pendingItems = items
    .map((item, idx) => ({ item, idx }))
    .filter(({ item }) => item.verificationStatus === 'pending');
  const importedItems = items
    .map((item, idx) => ({ item, idx }))
    .filter(({ item }) => item.verificationStatus !== 'pending');

  const updateItem = (idx: number, patch: Partial<ReportItem>) => {
    setItems((prev) => prev.map((it, i) => (i === idx ? { ...it, ...patch } : it)));
  };

  const confirmItem = (idx: number) => {
    const changed = !itemsEqual(items[idx], report.items[idx] ?? items[idx]);
    updateItem(idx, {
      verificationStatus: changed ? 'corrected' : 'confirmed',
      verificationReason: undefined,
    });
    if (editingIdx === idx) setEditingIdx(null);
  };

  const finish = async () => {
    setSaving(true);
    try {
      const stillPending = items.some((i) => i.verificationStatus === 'pending');
      await db.reports.update(report.id, {
        items,
        importStatus:
          report.importStatus === 'failed'
            ? 'failed'
            : stillPending
              ? 'partial'
              : 'imported',
        updatedAt: Date.now(),
      });
      onClose();
    } finally {
      setSaving(false);
    }
  };

  const renderEditor = (idx: number) => {
    const item = items[idx];
    return (
      <div className="grid grid-cols-2 gap-2 mt-2">
        <label className="text-xs text-secondary col-span-2">
          指标名称
          <input
            value={item.name}
            onChange={(e) => updateItem(idx, { name: e.target.value })}
            className="mt-0.5 w-full h-9 px-3 rounded-lg border border-outline-variant/50 bg-surface-container-lowest text-sm focus:outline-none focus:border-primary"
          />
        </label>
        <label className="text-xs text-secondary">
          结果值
          <input
            value={item.value}
            onChange={(e) => updateItem(idx, { value: e.target.value })}
            className="mt-0.5 w-full h-9 px-3 rounded-lg border border-outline-variant/50 bg-surface-container-lowest text-sm focus:outline-none focus:border-primary"
          />
        </label>
        <label className="text-xs text-secondary">
          单位
          <input
            value={item.unit || ''}
            onChange={(e) => updateItem(idx, { unit: e.target.value })}
            className="mt-0.5 w-full h-9 px-3 rounded-lg border border-outline-variant/50 bg-surface-container-lowest text-sm focus:outline-none focus:border-primary"
          />
        </label>
        <label className="text-xs text-secondary">
          参考范围
          <input
            value={item.reference || ''}
            onChange={(e) => updateItem(idx, { reference: e.target.value })}
            className="mt-0.5 w-full h-9 px-3 rounded-lg border border-outline-variant/50 bg-surface-container-lowest text-sm focus:outline-none focus:border-primary"
          />
        </label>
        <label className="text-xs text-secondary">
          异常标记
          <select
            value={item.abnormal || 'normal'}
            onChange={(e) =>
              updateItem(idx, { abnormal: e.target.value as ReportItem['abnormal'] })
            }
            className="mt-0.5 w-full h-9 px-2 rounded-lg border border-outline-variant/50 bg-surface-container-lowest text-sm focus:outline-none focus:border-primary"
          >
            <option value="normal">正常</option>
            <option value="high">偏高</option>
            <option value="low">偏低</option>
          </select>
        </label>
      </div>
    );
  };

  return (
    <div
      className="fixed inset-0 z-[100] bg-black/50 backdrop-blur-sm flex items-center justify-center p-4 animate-in fade-in duration-200"
      onClick={onClose}
    >
      <div
        className="bg-white rounded-3xl max-w-2xl w-full max-h-[90vh] overflow-auto shadow-2xl"
        onClick={(e) => e.stopPropagation()}
      >
        <header className="px-6 py-4 bg-primary-fixed/40 flex items-center justify-between sticky top-0 backdrop-blur z-10">
          <h3 className="font-bold text-primary font-headline">
            {report.importStatus === 'failed' ? '识别失败' : '报告核对'}
          </h3>
          <button
            onClick={onClose}
            className="p-1.5 hover:bg-white/60 rounded-full transition"
            aria-label="关闭"
          >
            <X className="w-4 h-4 text-secondary" />
          </button>
        </header>
        <div className="p-6 space-y-5">
          {report.imageDataUrl && (
            <img
              src={report.imageDataUrl}
              alt={report.title}
              className="w-full max-h-64 object-contain rounded-xl border border-surface-container"
            />
          )}
          <div>
            <div className="flex items-center gap-2 flex-wrap">
              <div className="text-lg font-bold text-on-surface font-headline">{report.title}</div>
              {report.documentType && (
                <span className="text-[10px] font-bold px-2 py-0.5 rounded-full bg-primary-container/20 text-primary">
                  {DOCUMENT_TYPE_LABELS[report.documentType] || report.documentType}
                </span>
              )}
            </div>
            <div className="text-sm text-secondary mt-1 flex items-center gap-3 flex-wrap">
              {report.hospital && (
                <span className="flex items-center gap-1">
                  <Building2 className="w-3.5 h-3.5" /> {report.hospital}
                </span>
              )}
              <span className="flex items-center gap-1">
                <Calendar className="w-3.5 h-3.5" />
                {formatFriendlyDate(report.examinedAt)}
              </span>
            </div>
            {report.ocrMeta && (
              <p className="text-[11px] text-outline mt-2">
                OCR：{report.ocrMeta.model || '未知模型'}
                {typeof report.ocrMeta.durationMs === 'number' &&
                  ` · ${(report.ocrMeta.durationMs / 1000).toFixed(1)}s`}
                {report.ocrMeta.imageBytes
                  ? ` · ${(report.ocrMeta.imageBytes / 1024 / 1024).toFixed(2)}MB`
                  : ''}
                {report.ocrMeta.imageWidth
                  ? ` · ${report.ocrMeta.imageWidth}×${report.ocrMeta.imageHeight}`
                  : ''}
              </p>
            )}
          </div>

          {report.warnings?.map((w, i) => (
            <div
              key={i}
              className="p-3 bg-error-container/40 rounded-xl text-sm text-on-error-container flex items-start gap-2"
            >
              <AlertTriangle className="w-4 h-4 mt-0.5 shrink-0" />
              {w}
            </div>
          ))}

          {pendingItems.length > 0 && (
            <div>
              <div className="text-xs font-bold text-error mb-2 uppercase tracking-wider">
                待核对 · {pendingItems.length}
              </div>
              <ul className="space-y-3">
                {pendingItems.map(({ item, idx }) => (
                  <li
                    key={idx}
                    className="p-3 bg-error-container/20 border border-error/20 rounded-xl"
                  >
                    {item.verificationReason && (
                      <p className="text-xs text-error font-semibold mb-1.5 flex items-center gap-1">
                        <AlertTriangle className="w-3 h-3" />
                        {item.verificationReason}
                      </p>
                    )}
                    {item.sourceText && (
                      <p className="text-xs text-outline italic border-l-2 border-outline-variant/50 pl-2 mb-2">
                        原文：{item.sourceText}
                      </p>
                    )}
                    <div className="font-semibold text-sm">
                      {item.name}：
                      <span
                        className={cn(
                          item.abnormal === 'high' && 'text-error',
                          item.abnormal === 'low' && 'text-tertiary',
                        )}
                      >
                        {item.value}
                        {item.unit}
                      </span>
                      {item.abnormal && item.abnormal !== 'normal' && (
                        <span className="text-outline ml-1">
                          {item.abnormal === 'high' ? '↑' : '↓'}
                        </span>
                      )}
                      {item.reference && (
                        <span className="text-xs text-outline ml-2">（参考 {item.reference}）</span>
                      )}
                    </div>
                    {renderEditor(idx)}
                    <div className="flex justify-end mt-2">
                      <button
                        onClick={() => confirmItem(idx)}
                        className="h-8 px-4 rounded-lg bg-gradient-medical text-white text-xs font-bold flex items-center gap-1 active:scale-95 transition"
                      >
                        <Check className="w-3.5 h-3.5" /> 确认
                      </button>
                    </div>
                  </li>
                ))}
              </ul>
            </div>
          )}

          {importedItems.length > 0 && (
            <div>
              <div className="text-xs font-bold text-secondary mb-2 uppercase tracking-wider">
                已导入指标 · {importedItems.length}
              </div>
              <ul className="divide-y divide-surface-container-high">
                {importedItems.map(({ item, idx }) => (
                  <li key={idx} className="py-2">
                    {editingIdx === idx ? (
                      <div>
                        {renderEditor(idx)}
                        <div className="flex justify-end gap-2 mt-2">
                          <button
                            onClick={() => {
                              updateItem(idx, report.items[idx] ?? {});
                              setEditingIdx(null);
                            }}
                            className="h-8 px-3 rounded-lg text-xs font-bold text-secondary hover:bg-surface-container transition"
                          >
                            取消
                          </button>
                          <button
                            onClick={() => {
                              const changed = !itemsEqual(
                                items[idx],
                                report.items[idx] ?? items[idx],
                              );
                              updateItem(idx, {
                                verificationStatus: changed
                                  ? 'corrected'
                                  : item.verificationStatus,
                              });
                              setEditingIdx(null);
                            }}
                            className="h-8 px-4 rounded-lg bg-gradient-medical text-white text-xs font-bold flex items-center gap-1 active:scale-95 transition"
                          >
                            <Check className="w-3.5 h-3.5" /> 保存
                          </button>
                        </div>
                      </div>
                    ) : (
                      <button
                        onClick={() => setEditingIdx(idx)}
                        className="w-full flex items-center justify-between text-sm text-left group"
                      >
                        <span className="flex items-center gap-2">
                          {item.name}
                          {(item.verificationStatus === 'confirmed' ||
                            item.verificationStatus === 'corrected') && (
                            <span className="text-[10px] font-bold px-1.5 py-0.5 rounded bg-primary-container/20 text-primary">
                              {item.verificationStatus === 'corrected' ? '已修正' : '已确认'}
                            </span>
                          )}
                        </span>
                        <span className="flex items-center gap-2">
                          <span
                            className={cn(
                              'font-semibold',
                              item.abnormal === 'high' && 'text-error',
                              item.abnormal === 'low' && 'text-tertiary',
                            )}
                          >
                            {item.value}
                            {item.unit}
                          </span>
                          {item.reference && (
                            <span className="text-xs text-outline">({item.reference})</span>
                          )}
                          <Pencil className="w-3.5 h-3.5 text-outline opacity-0 group-hover:opacity-100 transition" />
                        </span>
                      </button>
                    )}
                  </li>
                ))}
              </ul>
            </div>
          )}

          <div className="flex items-center justify-between pt-2 border-t border-surface-container">
            <button
              onClick={async () => {
                await getRepositories().reports.delete(report.id);
                onClose();
              }}
              className="text-sm text-error hover:bg-error-container/40 px-3 py-1.5 rounded-lg flex items-center gap-1 transition"
            >
              <Trash2 className="w-4 h-4" /> 删除此报告
            </button>
            <button
              onClick={finish}
              disabled={saving}
              className="h-10 px-6 rounded-xl bg-gradient-medical text-white font-semibold text-sm active:scale-95 transition disabled:opacity-60 flex items-center gap-1.5"
            >
              {saving && <Loader2 className="w-3.5 h-3.5 animate-spin" />}
              完成
            </button>
          </div>
        </div>
      </div>
    </div>
  );
}
