import React, { useEffect, useState } from 'react';
import { invoke } from '@forge/bridge';
import { useTranslation } from 'react-i18next';
import { dayStart, dayEnd } from './auditFormat.mjs';
import { downloadText } from './download.mjs';
import { reportToCsv, reportFileName, queueRemainder } from './reportFormat.mjs';
import { reportPrompt } from './rovoPrompt.mjs';
import AskRovo from './AskRovo';
import MultiReport from './MultiReport';
import {
  APP_ACTOR, FILE_STATUSES, TEXT_STATUSES, isoDay, formatTime, PeriodInputs, csvLabelFor, StatusTable, TypeTable, CoverageNotice, IncompleteBadge,
} from './reportParts';

// 준수 보고서 (결정 18) — 프로젝트·기간을 골라 한 장짜리 보고서를 만든다.
// 서버(getComplianceReport)가 건수·상태·예외만 돌려준다. 탐지 값은 서버에도 화면에도 CSV에도 없다.
// 내려받기: CSV(섹션별, Blob + <a download>, 감사 로그 CSV와 같은 방식) / 인쇄(window.print, 브라우저에서 PDF로 저장).
// Forge Custom UI iframe은 allow-downloads·allow-modals가 있고 새 창(popup)은 막혀 있어, 인쇄는 이 화면에서 print CSS로 한다.
// "여러 프로젝트" 모드(결정 33)는 MultiReport.jsx. 기본은 지금처럼 프로젝트 하나. 기간은 두 모드가 함께 쓴다.

const TARGETS = ['comments', 'summary', 'description', 'attachments'];
const COUNT_KEYS = ['scans', 'scansWithFindings', 'scanErrors', 'deletions', 'deleteFailures', 'exceptionsSet', 'exceptionsCleared', 'exceptionsReleased'];

export default function Report({ projectKey, onOpenIssue, onOpenProject }) {
  const { t } = useTranslation();
  const [mode, setMode] = useState('single'); // single | multi
  const [from, setFrom] = useState(() => isoDay(new Date(Date.now() - 30 * 24 * 3600 * 1000)));
  const [to, setTo] = useState(() => isoDay(new Date()));
  const [autoRun, setAutoRun] = useState(null); // 여러 프로젝트 표에서 고른 프로젝트 → 단일 보고서를 바로 만든다

  const openProject = (key) => {
    setAutoRun(key);
    setMode('single');
    onOpenProject?.(key);
  };

  return (
    <div className="report">
      <div className="report-mode no-print" role="radiogroup" aria-label={t('report.mode.label')}>
        {['single', 'multi'].map((m) => (
          <button
            key={m}
            type="button"
            role="radio"
            aria-checked={mode === m}
            className={`tbar-btn ${mode === m ? 'tbar-on' : ''}`}
            onClick={() => setMode(m)}
          >{t(`report.mode.${m}`)}</button>
        ))}
      </div>
      {mode === 'multi' ? (
        <MultiReport currentProjectKey={projectKey} from={from} to={to} onFrom={setFrom} onTo={setTo} onOpenProject={openProject} />
      ) : (
        <SingleReport
          projectKey={projectKey}
          onOpenIssue={onOpenIssue}
          from={from}
          to={to}
          onFrom={setFrom}
          onTo={setTo}
          autoRun={autoRun}
          onAutoRunDone={() => setAutoRun(null)}
        />
      )}
    </div>
  );
}

function SingleReport({ projectKey, onOpenIssue, from, to, onFrom, onTo, autoRun, onAutoRunDone }) {
  const { t } = useTranslation();
  const [access, setAccess] = useState(null);
  const [state, setState] = useState({ loading: false, report: null, actorNames: {}, error: null });
  // "미검사 항목 먼저 검사" (결정 34): idle | running | done | error. 보고서를 다시 만들기 전까지 다시 누를 수 없다(중복 방지).
  const [queue, setQueue] = useState({ status: 'idle', message: null });

  useEffect(() => {
    setAccess(null);
    setState({ loading: false, report: null, actorNames: {}, error: null });
    setQueue({ status: 'idle', message: null });
    if (!projectKey) return undefined;
    let alive = true;
    invoke('getAuditAccess', { projectKey })
      .then((r) => { if (alive) setAccess(r?.ok ? { ...r, projectKey } : { error: r?.code || 'error', projectKey }); })
      .catch((e) => { if (alive) setAccess({ error: e?.message || String(e), projectKey }); });
    return () => { alive = false; };
  }, [projectKey]);

  const generate = async () => {
    setState((s) => ({ ...s, loading: true, error: null }));
    try {
      const res = await invoke('getComplianceReport', { projectKey, from: dayStart(from), to: dayEnd(to) });
      if (!res?.ok) {
        setState((s) => ({ ...s, loading: false, error: t(`report.errors.${res?.code}`, { defaultValue: t('report.errors.report_failed') }) }));
        return;
      }
      setState({ loading: false, report: res.report, actorNames: res.actorNames || {}, error: null });
      setQueue({ status: 'idle', message: null });
    } catch (e) {
      setState((s) => ({ ...s, loading: false, error: e?.message || String(e) }));
    }
  };

  // 미검사 첨부·본문을 기존 스캔 대기열에 넣는다. 검사는 백그라운드에서 하고, 끝나면 보고서를 다시 만든다.
  const queueUnscanned = async () => {
    if (queue.status === 'running' || queue.status === 'done') return;
    setQueue({ status: 'running', message: null });
    try {
      const res = await invoke('queueUnscannedScan', { projectKey });
      if (!res?.ok) {
        const reason = t(`report.errors.${res?.code}`, { defaultValue: res?.code || '' });
        setQueue({ status: 'error', message: t('report.coverage.queueFailed', { reason }) });
        return;
      }
      const rest = queueRemainder(res);
      const parts = [
        res.queued.files + res.queued.text > 0
          ? t('report.coverage.queued', { files: res.queued.files, text: res.queued.text })
          : t('report.coverage.queuedNone'),
      ];
      // 고른 것 중 이전 기준(결정 36) 건수 — 미검사와 구분해 알려 준다
      if ((res.stale?.files || 0) + (res.stale?.text || 0) > 0) parts.push(t('report.coverage.queuedStale', { files: res.stale.files, text: res.stale.text }));
      if (rest.files + rest.text > 0) parts.push(t('report.coverage.queueCapped', { maxFiles: res.max.files, maxText: res.max.text, files: rest.files, text: rest.text }));
      if (res.truncated?.issues) parts.push(t('report.coverage.issuesTruncated'));
      setQueue({ status: 'done', message: parts.join(' ') });
    } catch (e) {
      setQueue({ status: 'error', message: t('report.coverage.queueFailed', { reason: e?.message || String(e) }) });
    }
  };

  // 여러 프로젝트 표에서 이 프로젝트를 골랐으면 권한 확인 뒤 같은 기간으로 바로 만든다
  useEffect(() => {
    if (!autoRun || autoRun !== projectKey || !access || access.projectKey !== projectKey) return;
    onAutoRunDone?.();
    if (access.canView) generate();
  }, [autoRun, projectKey, access]);

  const { report, actorNames } = state;
  const actorLabel = (id) => (!id ? '-' : id === APP_ACTOR ? t('audit.actorApp') : (actorNames[id] || id));
  const patternName = (id, fallback) => t(`patterns.${id}`, { defaultValue: fallback || id });

  const csvLabel = csvLabelFor(t);

  const exportCsv = () => {
    if (!report) return;
    downloadText(reportToCsv(report, { actorNames, label: csvLabel }), reportFileName(report));
  };

  if (!projectKey) return <div className="empty">{t('main.pickProject')}</div>;
  if (!access) return <div className="loading">{t('common.loading')}</div>;
  if (access.error) return <div className="error-msg" role="alert">{t('audit.errors.access_check_failed', { message: access.error })}</div>;
  if (!access.canView) return <div className="empty audit-denied">{t('report.forbidden')}</div>;

  const p = report?.policy;
  const st = report?.status;
  const a = report?.actions;

  return (
    <>
      <div className="tbar audit-filters no-print">
        <PeriodInputs from={from} to={to} onFrom={onFrom} onTo={onTo} t={t} />
        <button type="button" className="tbar-btn tbar-primary" onClick={generate} disabled={state.loading || !from || !to}>
          {state.loading ? t('report.generating') : t('report.generate')}
        </button>
        <button type="button" className="tbar-btn" onClick={exportCsv} disabled={!report || state.loading} title={t('report.csvTitle')}>{t('report.csv')}</button>
        <button type="button" className="tbar-btn" onClick={() => window.print()} disabled={!report || state.loading} title={t('report.printTitle')}>{t('report.print')}</button>
        <AskRovo prompt={reportPrompt(t, { projectKey, from, to })} />
      </div>
      <p className="audit-note no-print">{t('report.note')}</p>
      {state.error && <div className="error-msg no-print" role="alert">{state.error}</div>}

      {!report ? (
        !state.loading && <div className="empty no-print">{t('report.empty')}</div>
      ) : (
        <article className="report-sheet" aria-label={t('report.title')}>
          <header className="report-head">
            <h2>{t('report.title')} <IncompleteBadge coverage={report.coverage} t={t} /></h2>
            <dl className="report-meta">
              <div><dt>{t('report.col.projectKey')}</dt><dd>{report.projectKey}</dd></div>
              <div><dt>{t('report.period')}</dt><dd>{formatTime(report.period.from)} – {formatTime(report.period.to)}</dd></div>
              <div><dt>{t('report.col.generatedAt')}</dt><dd>{formatTime(report.generatedAt)}</dd></div>
              <div><dt>{t('report.col.generatedBy')}</dt><dd>{actorLabel(report.generatedBy)}</dd></div>
            </dl>
            <p className="report-privacy">{t('report.privacy')}</p>
            <CoverageNotice coverage={report.coverage} t={t}>
              <span className="report-coverage-actions no-print">
                <button
                  type="button"
                  className="tbar-btn"
                  onClick={queueUnscanned}
                  disabled={queue.status === 'running' || queue.status === 'done' || state.loading}
                  title={t('report.coverage.queueTitle')}
                >{queue.status === 'running' ? t('report.coverage.queueing') : t('report.coverage.queueButton')}</button>
                {queue.message && <span className={queue.status === 'error' ? 'report-coverage-error' : 'report-coverage-msg'} role="status">{queue.message}</span>}
              </span>
            </CoverageNotice>
          </header>

          <section className="report-section">
            <h3>{t('report.section.policy')}</h3>
            <table className="report-table report-kv">
              <tbody>
                <tr><th>{t('report.policy.scanTarget')}</th><td>{TARGETS.map((k) => `${t(`settings.targets.target.${k}`)} ${t(p.scanTargets[k] ? 'report.policy.on' : 'report.policy.off')}`).join(' · ')}</td></tr>
                <tr><th>{t('report.policy.activePacks')}</th><td>{p.activePacks.map((x) => t(`packs.${x}`, { defaultValue: x })).join(', ') || '-'}</td></tr>
                <tr><th>{t('report.policy.disabledPatterns')}</th><td>{p.disabledPatterns.length ? `${p.disabledPatterns.length} — ${p.disabledPatterns.map((x) => patternName(x)).join(', ')}` : '0'}</td></tr>
                <tr><th>{t('report.policy.customRules')}</th><td>{t('report.policy.customRulesValue', { total: p.customRules.total, enabled: p.customRules.enabled })}</td></tr>
                <tr><th>{t('report.policy.commentOnFindings')}</th><td>{t(p.commentOnFindings ? 'report.policy.on' : 'report.policy.off')}</td></tr>
                {p.fingerprint && <tr><th>{t('report.policy.fingerprint')}</th><td title={t('report.policy.fingerprintTitle')}><code>{p.fingerprint}</code></td></tr>}
              </tbody>
            </table>
          </section>

          <section className="report-section">
            <h3>{t('report.section.status')}</h3>
            <div className="report-grid">
              <StatusTable title={t('report.filesTitle', { count: st.files.total })} statuses={FILE_STATUSES} byStatus={st.files.byStatus} t={t} />
              <StatusTable title={t('report.textTitle', { count: st.text.issues })} statuses={TEXT_STATUSES} byStatus={st.text.byStatus} t={t} />
            </div>
            <p className="report-line">{t('report.unscannedLine', { total: st.unscanned, files: st.files.byStatus.unscanned, text: st.text.byStatus.unscanned })}</p>
            <p className="report-line">{t('report.staleLine', { total: st.stale ?? 0, files: st.files.stale ?? 0, text: st.text.stale ?? 0 })}</p>
            <div className="report-grid">
              <TypeTable title={t('report.section.filesByType')} rows={st.files.byType} unit="files" t={t} patternName={patternName} total={st.files.findingsTotal} />
              <TypeTable title={t('report.section.textByType')} rows={st.text.byType} unit="issues" t={t} patternName={patternName} total={st.text.findingsTotal} />
            </div>
            {st.truncated && <p className="report-warn">{t('report.policy.issuesTruncated')}</p>}
          </section>

          <section className="report-section">
            <h3>{t('report.section.actions')}</h3>
            <div className="report-counts">
              {COUNT_KEYS.map((k) => (
                <div key={k} className="report-count"><span className="num">{a.counts[k] ?? 0}</span><span className="label">{t(`report.count.${k}`)}</span></div>
              ))}
            </div>
            {a.rows.length === 0 ? <p className="report-line">{t('report.noActions')}</p> : (
              <table className="report-table">
                <thead><tr>
                  <th>{t('audit.col.time')}</th><th>{t('audit.col.actor')}</th><th>{t('audit.col.issue')}</th><th>{t('audit.col.file')}</th>
                  <th>{t('audit.col.trigger')}</th><th>{t('audit.col.result')}</th><th>{t('report.col.total')}</th>
                </tr></thead>
                <tbody>
                  {a.rows.map((e, i) => (
                    <tr key={`${e.at}-${i}`}>
                      <td className="nowrap">{formatTime(e.at)}</td>
                      <td>{actorLabel(e.actor)}</td>
                      <td>{e.issueKey ? <a href="#" className="issue-key" onClick={(ev) => { ev.preventDefault(); onOpenIssue?.(e.issueKey); }}>{e.issueKey}</a> : '-'}</td>
                      <td className="report-file">{e.source && e.source !== 'attachment' ? t(`audit.source.${e.source}`, { defaultValue: e.source }) : (e.fileName || '-')}</td>
                      <td>{t(`audit.trigger.${e.trigger}`, { defaultValue: e.trigger || '' })}</td>
                      <td>{t(`audit.result.${e.result}`, { defaultValue: e.result || '' })}{e.exceptionType ? ` · ${t(`exception.type.${e.exceptionType}`)}` : ''}{e.errorCode ? ` · ${e.errorCode}` : ''}</td>
                      <td className="num-cell">{e.total || ''}</td>
                    </tr>
                  ))}
                </tbody>
              </table>
            )}
            {a.truncated && <p className="report-warn">{t('report.policy.actionsTruncated')}</p>}
          </section>

          <section className="report-section">
            <h3>{t('report.section.exceptions')}</h3>
            {report.exceptions.length === 0 ? <p className="report-line">{t('report.noExceptions')}</p> : (
              <table className="report-table">
                <thead><tr>
                  <th>{t('audit.col.issue')}</th><th>{t('report.col.target')}</th><th>{t('report.col.exceptionType')}</th>
                  <th>{t('report.col.reason')}</th><th>{t('report.col.byName')}</th><th>{t('report.col.at')}</th><th>{t('report.col.total')}</th>
                </tr></thead>
                <tbody>
                  {report.exceptions.map((x, i) => (
                    <tr key={`${x.issueKey}-${x.attachmentId || 'text'}-${i}`}>
                      <td>{x.issueKey}</td>
                      <td className="report-file">{x.target === 'text' ? t('audit.source.text') : (x.fileName || x.attachmentId)}</td>
                      <td>{t(`exception.type.${x.type}`, { defaultValue: x.type })}</td>
                      <td className="report-reason">{x.reason}</td>
                      <td>{actorLabel(x.by)}</td>
                      <td className="nowrap">{formatTime(x.at)}</td>
                      <td className="num-cell">{x.total}</td>
                    </tr>
                  ))}
                </tbody>
              </table>
            )}
          </section>
          <footer className="report-foot">{t('report.footer', { at: formatTime(report.generatedAt), by: actorLabel(report.generatedBy) })}</footer>
        </article>
      )}
    </>
  );
}
