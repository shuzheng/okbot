import { useEffect, useRef, useState } from 'react';
import type { ContextUsageHistory } from '@okbot/shared';
import { CloseIcon } from '../../components/ui/icons';
import { t, type UiLang } from '../../i18n';
import { formatSystemError } from '../../utils/formatSystemError';
import { buildContextUsageChart, contextHistoryState } from './contextUsageChart';

function timeLabel(at: string, lang: UiLang) {
  return new Date(at).toLocaleString(lang === 'zh' ? 'zh-CN' : 'en-GB', {
    timeZone: 'Asia/Shanghai', month: '2-digit', day: '2-digit', hour: '2-digit', minute: '2-digit', second: '2-digit',
  });
}
const tokensLabel = (n: number) => Math.round(n).toLocaleString('en-US');

export function ContextUsagePlot({ history, lang }: { history: ContextUsageHistory; lang: UiLang }) {
  const chartHost = useRef<HTMLDivElement>(null);
  const [width, setWidth] = useState(900);
  const hasData = history.events.length > 0;
  useEffect(() => {
    const host = chartHost.current;
    if (!host) return;
    const update = () => setWidth(Math.max(280, host.clientWidth));
    update();
    const observer = new ResizeObserver(update);
    observer.observe(host);
    return () => observer.disconnect();
  }, [hasData]);
  const chart = buildContextUsageChart(history.events, width);
  if (!chart) return <p className="about-meta">{t(lang, 'contextCompressionEmpty')}</p>;
  const pointLabel = (p: typeof chart.points[number]) => `${timeLabel(p.at, lang)} UTC+8 · ${p.model} · ${tokensLabel(p.tokens)} tokens · ${t(lang, p.source === 'api' ? 'contextCompressionApi' : 'contextCompressionEstimate')} · ${t(lang, 'contextCompressionLimit')}: ${tokensLabel(p.limit)}${p.reason ? ` · ${t(lang, p.reason === 'ratio' ? 'contextCompressionRatio' : p.reason === 'newTopic' ? 'contextCompressionTopic' : 'contextCompressionForced')}` : ''}`;
  return <>
    <div className="context-compression-axis-title">{t(lang, 'contextCompressionTokens')} (tokens)</div>
    <div className="context-compression-limit-heading">{t(lang, 'contextCompressionMaxLimit')}: {tokensLabel(chart.maximumLimit)}</div>
    <div ref={chartHost}>
    <svg className="context-compression-chart" viewBox={`0 0 ${width} 350`} role="img" aria-label={t(lang, 'contextCompressionChart')}>
      <title>{t(lang, 'contextCompressionChart')}</title>
      {[0, 0.25, 0.5, 0.75, 1].map((ratio) => {
        const y = chart.bottom - ratio * (chart.bottom - chart.top);
        return <g key={ratio} className="context-compression-grid"><line x1={chart.left} x2={chart.right} y1={y} y2={y} /><text x={chart.left - 9} y={y + 4} textAnchor="end">{tokensLabel(chart.yMax * ratio)}</text></g>;
      })}
      <path className="context-compression-window" d={chart.limitPath} fill="none" />
      {chart.points.filter((p) => p.phase === 'before').map((p) => <line key={p.eventId} className="context-compression-marker" x1={p.x} x2={p.x} y1={chart.top} y2={chart.bottom}><title>{pointLabel(p)}</title></line>)}
      <path className="context-compression-line" d={chart.path} fill="none" />
      {chart.points.map((p) => <circle key={`${p.eventId}:${p.phase}`} className={`context-compression-point ${p.source}`} cx={p.x} cy={p.y} r={p.phase === 'request' ? 2.5 : 3.5}><title>{pointLabel(p)}</title></circle>)}
      {[chart.points[0], chart.points.at(-1)!].map((p, i) => <text key={i} className="context-compression-time" x={i ? chart.right : chart.left} y={323} textAnchor={i ? 'end' : 'start'}>{width < 600 ? timeLabel(p.at, lang).slice(-8) : timeLabel(p.at, lang)}</text>)}
      <text className="context-compression-time" x={(chart.left + chart.right) / 2} y={345} textAnchor="middle">{t(lang, 'contextCompressionTime')} (UTC+8)</text>
    </svg>
    </div>
    <div className="context-compression-legend">
      <span><i className="context-compression-key api" />{t(lang, 'contextCompressionApi')}</span>
      <span><i className="context-compression-key estimate" />{t(lang, 'contextCompressionEstimate')}</span>
      <span><i className="context-compression-key marker" />{t(lang, 'contextCompressionMarker')}</span>
      <span><i className="context-compression-key window" />{t(lang, 'contextCompressionLimit')}</span>
    </div>
    {history.truncated && <p className="about-meta">{t(lang, 'contextCompressionTruncated')}</p>}
    <details className="context-compression-details"><summary>{t(lang, 'contextCompressionDetails')}</summary>
      <ul>{chart.points.slice(-100).map((p) => <li key={`${p.eventId}:${p.phase}`}>{p.phase === 'before' ? `${t(lang, 'contextCompressionBefore')}: ` : p.phase === 'after' ? `${t(lang, 'contextCompressionAfter')}: ` : ''}{pointLabel(p)}</li>)}</ul>
    </details>
  </>;
}

export function ContextUsageBody({ history, loading, error, lang }: {
  history: ContextUsageHistory; loading: boolean; error: string | null; lang: UiLang;
}) {
  const state = contextHistoryState(loading, error, history.events.length);
  return state === 'loading' ? <p className="about-meta">{t(lang, 'contextCompressionLoading')}</p>
    : state === 'error' ? <p className="context-compression-error" role="alert">{error}</p>
      : <ContextUsagePlot history={history} lang={lang} />;
}

export function ContextCompressionModal({ ownerId, lang, onClose }: { ownerId: string; lang: UiLang; onClose: () => void }) {
  const [history, setHistory] = useState<ContextUsageHistory>({ events: [], truncated: false });
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const [revision, setRevision] = useState(0);
  const dialog = useRef<HTMLDivElement>(null);
  useEffect(() => {
    let active = true;
    setLoading(true); setError(null);
    void Promise.resolve().then(() => window.okbot.getContextUsage(ownerId)).then((next) => { if (active) setHistory(next); })
      .catch((err) => { if (active) setError(formatSystemError(err)); })
      .finally(() => { if (active) setLoading(false); });
    return () => { active = false; };
  }, [ownerId, revision]);
  useEffect(() => {
    const previous = document.activeElement as HTMLElement | null;
    dialog.current?.querySelector<HTMLButtonElement>('button')?.focus();
    return () => previous?.focus();
  }, []);
  return <div className="modal-backdrop" role="presentation" onClick={onClose}>
    <div ref={dialog} className="modal about-modal turn-trace-modal context-compression-modal" role="dialog" aria-modal="true" aria-label={t(lang, 'contextCompressionTitle')}
      onClick={(e) => e.stopPropagation()} onKeyDown={(e) => {
        if (e.key === 'Escape') { e.stopPropagation(); onClose(); }
        if (e.key === 'Tab') {
          const nodes = Array.from(dialog.current?.querySelectorAll<HTMLElement>('button:not(:disabled), summary, [tabindex="0"]') ?? []);
          const first = nodes[0], last = nodes.at(-1);
          if (e.shiftKey && document.activeElement === first) { e.preventDefault(); last?.focus(); }
          else if (!e.shiftKey && document.activeElement === last) { e.preventDefault(); first?.focus(); }
        }
      }}>
      <button type="button" className="modal-close" onClick={onClose} aria-label={t(lang, 'close')}><CloseIcon /></button>
      <h2 className="about-name">{t(lang, 'contextCompressionTitle')}</h2>
      <div className="context-compression-scroll">
      <p className="about-meta">{t(lang, 'contextCompressionHint')}</p>
      <div aria-live="polite" aria-busy={loading}>
        <ContextUsageBody history={history} loading={loading} error={error} lang={lang} />
      </div>
      <div className="turn-trace-actions"><button className="btn ghost" type="button" disabled={loading} onClick={() => setRevision((n) => n + 1)}>{t(lang, 'contextCompressionRefresh')}</button></div>
      </div>
    </div>
  </div>;
}
