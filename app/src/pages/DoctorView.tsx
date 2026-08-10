import { useEffect, useMemo, useState } from 'react';
import { useParams, Link } from 'react-router-dom';
import { QRCodeSVG } from 'qrcode.react';
import { Stethoscope, ChevronLeft, AlertCircle, Info, Copy, Check, Share2, Loader2, Ban } from 'lucide-react';
import { db } from '@/services/storage';
import { fetchDoctorShare, publishDoctorShare, revokeDoctorShare, hasShareApiBackend, type PublishedDoctorShare } from '@/services/doctor-share';
import {
  createOfflineDoctorShareUrl,
  getUtf8ByteLength,
  OFFLINE_QR_MAX_BYTES,
  readOfflineDoctorShareFromUrl,
} from '@/services/offline-doctor-share';
import type { ConsultationSummary, Patient, SummaryClaimSection } from '@/types';
import { ClaimsSection, hasTraceableClaims } from '@/components/SummaryClaims';
import { formatFriendlyDate } from '@/lib/utils';

/**
 * 医生端查看页。有两种访问方式：
 * 1. 患者自己打开（显示二维码供医生扫）
 * 2. 医生扫码打开（看到完整摘要）
 *
 * 判断方式：URL 参数 ?view=doctor 表示医生视角
 */
export default function DoctorView() {
  const { summaryId, shareToken } = useParams();
  const params = new URLSearchParams(window.location.search);
  const isDoctorView =
    params.get('view') === 'doctor' || Boolean(shareToken) || window.location.pathname === '/d';

  const [summary, setSummary] = useState<ConsultationSummary | null | undefined>(undefined);
  const [patient, setPatient] = useState<Patient | undefined>();
  const [sharedPatientName, setSharedPatientName] = useState<string | undefined>();
  const [publishedShare, setPublishedShare] = useState<PublishedDoctorShare | null>(null);
  const shareApiAvailable = hasShareApiBackend();
  const [includeName, setIncludeName] = useState(false);
  const [revoked, setRevoked] = useState(false);
  const [revoking, setRevoking] = useState(false);
  const [publishing, setPublishing] = useState(false);
  const [loadError, setLoadError] = useState<string | null>(null);
  const [shareCopied, setShareCopied] = useState(false);
  const [shareError, setShareError] = useState<string | null>(null);
  const canUseSystemShare = typeof navigator.share === 'function';

  useEffect(() => {
    let cancelled = false;
    setLoadError(null);
    setPublishedShare(null);
    setRevoked(false);
    (async () => {
      if (shareToken) {
        try {
          const shared = await fetchDoctorShare(shareToken);
          if (cancelled) return;
          setSummary(shared.summary);
          setPatient(undefined);
          setSharedPatientName(shared.patientName);
        } catch (e) {
          if (cancelled) return;
          setLoadError(e instanceof Error ? e.message : '分享读取失败');
          setSummary(null);
        }
        return;
      }
      if (!summaryId) {
        const shared = readOfflineDoctorShareFromUrl();
        if (shared) {
          if (cancelled) return;
          setSummary(shared.summary);
          setPatient(undefined);
          setSharedPatientName(shared.patientName);
          return;
        }
        if (cancelled) return;
        setSummary(null);
        return;
      }
      const s = await db.summaries.get(summaryId);
      if (!s) {
        const shared = readOfflineDoctorShareFromUrl();
        if (shared && (shared.summary.id === summaryId || summaryId === 'share')) {
          if (cancelled) return;
          setSummary(shared.summary);
          setPatient(undefined);
          setSharedPatientName(shared.patientName);
          return;
        }
        if (cancelled) return;
        setSummary(null);
        return;
      }
      if (cancelled) return;
      setSummary(s);
      const p = await db.patients.get(s.patientId);
      if (cancelled) return;
      setPatient(p);
      setSharedPatientName(undefined);
    })();
    return () => {
      cancelled = true;
    };
  }, [summaryId, shareToken]);

  const availableName = patient?.name ?? sharedPatientName;
  const shareName = includeName ? availableName : undefined;
  const offlineShareUrl = useMemo(() => {
    if (!summary) return '';
    return createOfflineDoctorShareUrl(summary, shareName);
  }, [summary, shareName]);
  const offlineQrUrl = useMemo(() => {
    if (!summary) return '';
    return createOfflineDoctorShareUrl(summary, shareName, OFFLINE_QR_MAX_BYTES);
  }, [summary, shareName]);
  const offlineShareBytes = useMemo(
    () => (offlineShareUrl ? getUtf8ByteLength(offlineShareUrl) : 0),
    [offlineShareUrl],
  );
  const offlineQrBytes = useMemo(
    () => (offlineQrUrl ? getUtf8ByteLength(offlineQrUrl) : 0),
    [offlineQrUrl],
  );
  const canShowOfflineQr = Boolean(offlineQrUrl) && offlineQrBytes <= OFFLINE_QR_MAX_BYTES;
  const activeQrUrl = !revoked && publishedShare ? publishedShare.url : '';
  const shareUrl = activeQrUrl;

  useEffect(() => {
    if (!shareApiAvailable || !summary || isDoctorView || publishedShare || publishing) return;
    let cancelled = false;
    (async () => {
      setShareError(null);
      setPublishing(true);
      try {
        // 默认匿名分享，不附姓名
        const published = await publishDoctorShare(summary, { includeName: false });
        if (cancelled) return;
        setPublishedShare(published);
      } catch (e) {
        if (cancelled) return;
        const message = e instanceof Error ? e.message : '短链生成失败';
        setShareError(`${message}。可展开下方「离线二维码（备用）」手动分享。`);
      } finally {
        if (!cancelled) setPublishing(false);
      }
    })();
    return () => { cancelled = true; };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [summary, isDoctorView, shareApiAvailable]);

  const publishShare = async (withName: boolean) => {
    if (!summary || publishing) return;
    setShareError(null);
    setPublishing(true);
    try {
      const published = await publishDoctorShare(summary, {
        includeName: withName,
        patientName: availableName,
      });
      setPublishedShare(published);
      setRevoked(false);
    } catch (e) {
      const message = e instanceof Error ? e.message : '短链生成失败，请稍后重试';
      setShareError(`${message}。可展开下方「离线二维码（备用）」手动分享。`);
    } finally {
      setPublishing(false);
    }
  };

  const handleToggleIncludeName = (checked: boolean) => {
    setIncludeName(checked);
    if (!publishedShare || revoked || publishing) return;
    // 已有短链：撤销旧的匿名/具名分享，按新设置重新生成
    const oldToken = publishedShare.token;
    setPublishedShare(null);
    revokeDoctorShare(oldToken).catch(() => {});
    void publishShare(checked);
  };

  const handleRevokeShare = async () => {
    if (!publishedShare || revoking) return;
    setShareError(null);
    setRevoking(true);
    try {
      await revokeDoctorShare(publishedShare.token);
      setRevoked(true);
    } catch (e) {
      setShareError(e instanceof Error ? e.message : '撤销失败，请稍后重试');
    } finally {
      setRevoking(false);
    }
  };

  const handleCopyShareUrl = async () => {
    if (!shareUrl) return;
    setShareError(null);
    try {
      await navigator.clipboard.writeText(shareUrl);
      setShareCopied(true);
      window.setTimeout(() => setShareCopied(false), 1600);
    } catch {
      setShareError('复制失败，请手动长按链接复制');
    }
  };

  const handleSystemShare = async () => {
    if (!shareUrl || !canUseSystemShare) return;
    setShareError(null);
    try {
      await navigator.share({
        title: '医前记 · 就诊前摘要',
        text: '这是一份由医前记整理的就诊前摘要，仅作信息归纳，不替代医生诊断。',
        url: shareUrl,
      });
    } catch {
      setShareError(null);
    }
  };

  if (summary === undefined) {
    return <div className="min-h-screen flex items-center justify-center text-outline">加载中…</div>;
  }

  if (summary === null) {
    return (
      <div className="min-h-screen flex flex-col items-center justify-center gap-4 p-6 text-center">
        <AlertCircle className="w-12 h-12 text-error" />
        <h2 className="text-xl font-bold text-on-surface">{loadError || '摘要不存在或已被删除'}</h2>
        <Link to="/" className="text-primary underline">回到首页</Link>
      </div>
    );
  }

  return (
    <div className="min-h-screen bg-surface">
      <header className="bg-white shadow-sm sticky top-0 z-50">
        <div className="max-w-3xl mx-auto px-5 py-4 flex items-center justify-between">
          <Link
            to="/summary"
            className="flex items-center gap-1 text-secondary hover:text-primary transition text-sm"
          >
            <ChevronLeft className="w-4 h-4" />
            返回
          </Link>
          <div className="flex items-center gap-2">
            <Stethoscope className="w-6 h-6 text-primary" />
            <span className="font-bold text-primary font-headline">医前记 · 医生视图</span>
          </div>
          <span className="w-14" />
        </div>
      </header>

      <main className="max-w-3xl mx-auto px-5 py-6 space-y-6">
        {!isDoctorView && (
          <section className="bg-white rounded-xl p-6 shadow-sm border border-primary/20">
            <h3 className="font-bold text-on-surface mb-4 flex items-center gap-2">
              <Info className="w-4 h-4 text-primary" />
              分享给医生
            </h3>
            {availableName && (
              <label className="mb-4 flex items-center gap-2 text-sm text-on-surface cursor-pointer select-none">
                <input
                  type="checkbox"
                  checked={includeName}
                  disabled={publishing}
                  onChange={(e) => handleToggleIncludeName(e.target.checked)}
                  className="w-4 h-4 accent-primary"
                />
                在分享中附上我的姓名（默认匿名）
              </label>
            )}
            <div className="flex flex-col sm:flex-row items-center gap-6">
              {activeQrUrl ? (
                <div className="p-2.5 bg-white border-2 border-primary-fixed rounded-xl">
                  <QRCodeSVG
                    value={activeQrUrl}
                    size={148}
                    level="M"
                    boostLevel={false}
                  />
                  <p className="mt-1.5 text-center text-[11px] font-semibold text-primary">
                    短链二维码
                  </p>
                </div>
              ) : (
                <div className="w-[188px] min-h-[188px] p-5 bg-primary-fixed/40 border-4 border-primary-fixed rounded-xl flex flex-col items-center justify-center text-center gap-2">
                  {revoked ? (
                    <>
                      <Ban className="w-9 h-9 text-error" />
                      <p className="text-sm font-bold text-on-surface">已撤销</p>
                      <p className="text-xs text-secondary leading-relaxed">医生打开原链接将无法查看。</p>
                    </>
                  ) : (
                    <>
                      <Share2 className="w-9 h-9 text-primary" />
                      <p className="text-sm font-bold text-on-surface">{publishing ? '生成中…' : '短链二维码'}</p>
                      <p className="text-xs text-secondary leading-relaxed">
                        {shareApiAvailable ? '生成后医生扫码即可查看。' : '短链服务不可用，请使用下方离线备用方式。'}
                      </p>
                    </>
                  )}
                </div>
              )}
              <div className="flex-1 space-y-2 text-sm text-secondary">
                <p className="text-on-surface font-semibold">
                  {revoked
                    ? '分享已撤销'
                    : publishedShare
                      ? '短链已生成'
                      : shareApiAvailable
                        ? publishing ? '正在生成短链…' : '生成短链二维码'
                        : '短链服务不可用'}
                </p>
                <ul className="list-disc pl-5 space-y-1">
                  <li>二维码只包含短链接，信息密度低，更容易扫码。</li>
                  <li>短链有效期 24 小时，到期自动失效，也可随时手动撤销。</li>
                  <li>分享内容仅包含摘要字段，不包含报告图片、OCR 原文或完整健康档案。</li>
                  <li>请仅分享给接诊医生或授权评审人员。</li>
                </ul>
                {publishedShare && !revoked && (
                  <div className="mt-3 rounded-lg bg-primary-fixed/45 border border-primary/10 px-3 py-2 text-xs text-primary">
                    <div className="flex items-center justify-between gap-3">
                      <span className="truncate font-semibold">{publishedShare.url}</span>
                      <span className="shrink-0 text-secondary">
                        {new TextEncoder().encode(publishedShare.url).length} bytes
                      </span>
                    </div>
                    <p className="mt-1 text-secondary">
                      有效期 24 小时 · 有效至 {formatFriendlyDate(publishedShare.expiresAt)}
                    </p>
                  </div>
                )}
                <div className="flex flex-wrap gap-2 mt-3">
                  {publishedShare && !revoked ? (
                    <>
                      <button
                        onClick={handleCopyShareUrl}
                        className="inline-flex items-center gap-1.5 rounded-lg bg-primary text-white px-3 py-2 font-semibold active:scale-95 transition"
                      >
                        {shareCopied ? <Check className="w-3.5 h-3.5" /> : <Copy className="w-3.5 h-3.5" />}
                        {shareCopied ? '已复制' : '复制短链接'}
                      </button>
                      {canUseSystemShare && (
                        <button
                          onClick={handleSystemShare}
                          className="inline-flex items-center gap-1.5 rounded-lg bg-primary-fixed text-primary px-3 py-2 font-semibold active:scale-95 transition"
                        >
                          <Share2 className="w-3.5 h-3.5" />
                          系统分享
                        </button>
                      )}
                      <button
                        onClick={handleRevokeShare}
                        disabled={revoking}
                        className="inline-flex items-center gap-1.5 rounded-lg bg-error/10 text-error px-3 py-2 font-semibold active:scale-95 transition disabled:opacity-60"
                      >
                        {revoking ? <Loader2 className="w-3.5 h-3.5 animate-spin" /> : <Ban className="w-3.5 h-3.5" />}
                        {revoking ? '撤销中…' : '立即撤销'}
                      </button>
                    </>
                  ) : (
                    shareApiAvailable && (
                      <button
                        onClick={() => void publishShare(includeName)}
                        disabled={publishing}
                        className="inline-flex items-center gap-1.5 rounded-lg bg-primary text-white px-3 py-2 font-semibold active:scale-95 transition disabled:opacity-60"
                      >
                        {publishing ? <Loader2 className="w-3.5 h-3.5 animate-spin" /> : <Share2 className="w-3.5 h-3.5" />}
                        {publishing ? '生成中…' : revoked ? '重新生成短链' : '生成短链二维码'}
                      </button>
                    )
                  )}
                </div>
                {shareError && <p className="text-xs text-error">{shareError}</p>}
                <details className="pt-2 text-xs text-on-surface-variant">
                  <summary className="cursor-pointer text-outline font-semibold">
                    短链不可用？使用离线二维码（备用）
                  </summary>
                  <p className="mt-2 rounded-lg border border-error/30 bg-error/5 px-3 py-2 text-error leading-relaxed">
                    二维码本身包含完整摘要内容，任何获得该图片的人都可以直接读取，请谨慎分享。
                  </p>
                  {canShowOfflineQr ? (
                    <div className="mt-3 flex justify-center">
                      <div className="p-2.5 bg-white border-2 border-primary-fixed rounded-xl">
                        <QRCodeSVG
                          value={offlineQrUrl}
                          size={148}
                          level="L"
                          boostLevel={false}
                        />
                        <p className="mt-1.5 text-center text-[11px] font-semibold text-primary">
                          精简二维码 · {offlineQrBytes} B
                        </p>
                      </div>
                    </div>
                  ) : (
                    <p className="mt-2 text-outline">摘要较长，无法压缩进二维码，请手动复制下方备用链接。</p>
                  )}
                  <div className="mt-2 rounded-lg bg-surface-container-low border border-surface-container-high px-3 py-2">
                    <div className="flex items-center justify-between gap-3">
                      <span className="truncate text-on-surface font-medium">
                        {offlineShareUrl ? new URL(offlineShareUrl).origin : ''}
                      </span>
                      <span className="shrink-0 text-outline">
                        {offlineShareUrl ? `${offlineShareBytes} bytes` : ''}
                      </span>
                    </div>
                    <p className="mt-2 break-all leading-relaxed">{offlineShareUrl}</p>
                  </div>
                </details>
              </div>
            </div>
          </section>
        )}

        <SummaryCard summary={summary} patientName={patient?.name ?? sharedPatientName} />

        <div className="text-center text-xs text-outline py-4">
          本摘要由「医前记」自动整理，仅供参考，不作诊断结论。
        </div>
      </main>
    </div>
  );
}

function SummaryCard({
  summary,
  patientName,
}: {
  summary: ConsultationSummary;
  patientName?: string;
}) {
  const isV2 = hasTraceableClaims(summary);
  const claimsOf = (section: SummaryClaimSection) =>
    summary.claims?.filter((c) => c.section === section) ?? [];
  return (
    <article className="bg-white rounded-xl p-6 md:p-8 shadow-sm border border-surface-container space-y-6">
      <header className="pb-4 border-b border-dashed border-surface-container-high">
        <div className="text-xs font-bold text-primary-container uppercase tracking-widest mb-1">
          Consultation Summary
        </div>
        <h1 className="text-2xl font-bold text-on-surface">
          {patientName || '匿名患者'} 就诊前摘要
        </h1>
        <div className="text-xs text-outline mt-2">
          覆盖 {formatFriendlyDate(summary.from)} – {formatFriendlyDate(summary.to)}
          {' · '}ID: {summary.id.slice(-8)}
        </div>
      </header>

      {isV2 ? (
        <>
          <ClaimsSection
            title="核心主诉"
            claims={claimsOf('chiefComplaint')}
            factSnapshot={summary.factSnapshot}
            variant="accent"
          />
          <ClaimsSection
            title="供医生核对的信息"
            claims={claimsOf('focusPoints')}
            factSnapshot={summary.factSnapshot}
            variant="focus"
          />
          <div className="grid grid-cols-1 md:grid-cols-2 gap-4">
            <ClaimsSection title="症状详情" claims={claimsOf('symptoms')} factSnapshot={summary.factSnapshot} />
            <ClaimsSection title="体征趋势" claims={claimsOf('vitalsTrend')} factSnapshot={summary.factSnapshot} />
            <ClaimsSection title="用药情况" claims={claimsOf('medications')} factSnapshot={summary.factSnapshot} />
            <ClaimsSection title="生活习惯" claims={claimsOf('lifestyle')} factSnapshot={summary.factSnapshot} />
            <div className="md:col-span-2">
              <ClaimsSection title="报告异常点" claims={claimsOf('reportHighlights')} factSnapshot={summary.factSnapshot} />
            </div>
          </div>
          <p className="text-center text-xs text-outline pt-2">
            检验异常以原报告参考范围为准；指南仅作一般背景
          </p>
        </>
      ) : (
        <>
          {summary.chiefComplaint && (
            <section>
              <h2 className="text-xs font-bold text-primary-container mb-2 uppercase tracking-widest">
                核心主诉
              </h2>
              <p className="text-lg font-medium text-on-surface bg-primary-fixed/30 rounded-lg p-4 leading-relaxed">
                {summary.chiefComplaint}
              </p>
            </section>
          )}

          {summary.focusPoints?.length > 0 && (
            <section>
              <h2 className="text-xs font-bold text-primary-container mb-2 uppercase tracking-widest">
                供医生核对的信息
              </h2>
              <ol className="space-y-2 list-decimal list-inside">
                {summary.focusPoints.map((p, i) => (
                  <li key={i} className="text-sm text-on-surface">
                    {p}
                  </li>
                ))}
              </ol>
            </section>
          )}

          <div className="grid grid-cols-1 md:grid-cols-2 gap-4">
            {summary.symptoms && <Field title="症状详情">{summary.symptoms}</Field>}
            {summary.vitalsTrend && <Field title="体征趋势">{summary.vitalsTrend}</Field>}
            {summary.medications && <Field title="用药情况">{summary.medications}</Field>}
            {summary.lifestyle && <Field title="生活习惯">{summary.lifestyle}</Field>}
            {summary.reportHighlights && (
              <div className="md:col-span-2">
                <Field title="报告异常点">{summary.reportHighlights}</Field>
              </div>
            )}
          </div>
        </>
      )}
    </article>
  );
}

function Field({ title, children }: { title: string; children: React.ReactNode }) {
  return (
    <section>
      <h3 className="text-xs font-bold text-primary-container mb-1.5 uppercase tracking-wider">
        {title}
      </h3>
      <p className="text-sm text-on-surface leading-relaxed">{children}</p>
    </section>
  );
}
