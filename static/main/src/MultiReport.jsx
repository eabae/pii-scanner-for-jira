import React, { useEffect, useMemo, useState } from 'react';
import { invoke } from '@forge/bridge';
import { useTranslation } from 'react-i18next';
import { dayStart, dayEnd } from './auditFormat.mjs';
import { downloadText } from './download.mjs';
import { multiReportToCsv, multiReportFileName, toggleProject, selectAllProjects, formatPct, isLowCoverage } from './reportFormat.mjs';
import { multiReportPrompt } from './rovoPrompt.mjs';
import AskRovo from './AskRovo';
import {
  APP_ACTOR, FILE_STATUSES, TEXT_STATUSES, formatTime, PeriodInputs, csvLabelFor, StatusTable, TypeTable, CoverageNotice, IncompleteBadge,
} from './reportParts';

// 여러 프로젝트 준수 보고서 (결정 33).
// 목록은 서버(getReportProjects)가 보고서를 볼 수 있는 프로젝트만 준다. 보고서(getMultiProjectReport)도
// 프로젝트마다 권한을 다시 확인하고, 권한이 없으면 키 없이 "제외됨" 건수만 돌려준다.
// 합계·비교 표만 있다. 조치 목록·예외 사유·파일 이름·탐지 값은 없다.

const DEFAULT_MAX = 20;
const TOTAL_TILES = [
  ['high', (x) => x.severity.high],
  ['medium', (x) => x.severity.medium],
  ['low', (x) => x.severity.low],
  ['findingsTotal', (x) => x.findingsTotal],
  ['filesWithFindings', (x) => x.files.withFindings],
  ['textIssuesWithFindings', (x) => x.text.withFindings],
  ['unscanned', (x) => x.unscanned],
  ['stale', (x) => x.stale ?? 0], // 이전 기준으로 검사한 결과 (결정 36)
  ['exceptions', (x) => x.exceptions],
  ['deletions', (x) => x.actions.deletions],
];

export default function MultiReport({ currentProjectKey, from, to, onFrom, onTo, onOpenProject }) {
  const { t } = useTranslation();
  const [projects, setProjects] = useState({ loading: true, list: [], truncated: false, max: DEFAULT_MAX, error: null });
  const [filter, setFilter] = useState('');
  const [selected, setSelected] = useState([]);
  const [tooMany, setTooMany] = useState(false);
  const [state, setState] = useState({ loading: false, report: null, actorNames: {}, error: null });

  useEffect(() => {
    let alive = true;
    invoke('getReportProjects')
      .then((r) => {
        if (!alive) return;
        if (!r?.ok) { setProjects((p) => ({ ...p, loading: false, error: t('report.multi.projectsFailed') })); return; }
        const list = Array.isArray(r.projects) ? r.projects : [];
        setProjects({ loading: false, list, truncated: Boolean(r.truncated), max: r.max || DEFAULT_MAX, error: null });
        // 지금 고른 프로젝트가 목록에 있으면 미리 고른다
        if (currentProjectKey && list.some((p) => p.key === currentProjectKey)) setSelected((cur) => (cur.length ? cur : [currentProjectKey]));
      })
      .catch((e) => { if (alive) setProjects((p) => ({ ...p, loading: false, error: e?.message || String(e) })); });
    return () => { alive = false; };
  }, []);

  const max = projects.max;
  const shown = useMemo(() => {
    const q = filter.trim().toLowerCase();
    if (!q) return projects.list;
    return projects.list.filter((p) => p.key.toLowerCase().includes(q) || String(p.name).toLowerCase().includes(q));
  }, [filter, projects.list]);

  const onSelectAll = () => {
    const next = selectAllProjects(shown.map((p) => p.key), max);
    if (!next) { setTooMany(true); return; }
    setTooMany(false);
    setSelected(next);
  };

  const generate = async () => {
    if (!selected.length) { setState((s) => ({ ...s, error: t('report.multi.pickFirst') })); return; }
    setState((s) => ({ ...s, loading: true, error: null }));
    try {
      const res = await invoke('getMultiProjectReport', { projectKeys: selected, from: dayStart(from), to: dayEnd(to) });
      if (!res?.ok) {
        setState((s) => ({ ...s, loading: false, error: t(`report.errors.${res?.code}`, { defaultValue: t('report.errors.report_failed') }) }));
        return;
      }
      setState({ loading: false, report: res.report, actorNames: res.actorNames || {}, error: null });
    } catch (e) {
      setState((s) => ({ ...s, loading: false, error: e?.message || String(e) }));
    }
  };

  const { report, actorNames } = state;
  const actorLabel = (id) => (!id ? '-' : id === APP_ACTOR ? t('audit.actorApp') : (actorNames[id] || id));
  const patternName = (id, fallback) => t(`patterns.${id}`, { defaultValue: fallback || id });
  const exportCsv = () => {
    if (!report) return;
    downloadText(multiReportToCsv(report, { actorNames, label: csvLabelFor(t) }), multiReportFileName(report));
  };
  const coverageText = (f) => (f.coverage === null || f.coverage === undefined
    ? t('report.multi.coverageNone', { scanned: f.scanned, scannable: f.scannable })
    : t('report.multi.coverageValue', { scanned: f.scanned, scannable: f.scannable, pct: `${f.coverage}%` }));
  const atLimit = selected.length >= max;
  const tot = report?.totals;
  // Ask Rovo는 만든 보고서의 프로젝트(권한 확인 뒤)를, 아직 없으면 고른 프로젝트를 쓴다
  const rovoKeys = report ? report.projects.map((x) => x.projectKey) : selected;

  return (
    <>
      <div className="tbar audit-filters no-print">
        <PeriodInputs from={from} to={to} onFrom={onFrom} onTo={onTo} t={t} />
        <button type="button" className="tbar-btn tbar-primary" onClick={generate} disabled={state.loading || !from || !to || !selected.length}>
          {state.loading ? t('report.generating') : t('report.generate')}
        </button>
        <button type="button" className="tbar-btn" onClick={exportCsv} disabled={!report || state.loading} title={t('report.csvTitle')}>{t('report.csv')}</button>
        <button type="button" className="tbar-btn" onClick={() => window.print()} disabled={!report || state.loading} title={t('report.printTitle')}>{t('report.print')}</button>
        <AskRovo prompt={multiReportPrompt(t, { projectKeys: rovoKeys, from, to })} />
      </div>
      <p className="audit-note no-print">{t('report.multi.note')}</p>

      <fieldset className="multi-pick no-print">
        <legend>
          {t('report.multi.pickTitle')}
          <span className="multi-pick-count">{t('report.multi.selected', { count: selected.length, max })}</span>
        </legend>
        <p className="multi-pick-hint">{t('report.multi.pickHint')}</p>
        {projects.loading ? <div className="loading">{t('report.multi.loadingProjects')}</div>
          : projects.error ? <div className="error-msg" role="alert">{projects.error}</div>
          : projects.list.length === 0 ? <div className="empty">{t('report.multi.noProjects')}</div>
          : (
            <>
              <div className="multi-pick-bar">
                <input type="search" className="multi-pick-search" value={filter} placeholder={t('report.multi.search')} aria-label={t('report.multi.search')} onChange={(e) => { setFilter(e.target.value); setTooMany(false); }} />
                <button type="button" className="tbar-btn" onClick={onSelectAll} disabled={shown.length === 0}>{t('report.multi.selectAll')}</button>
                <button type="button" className="tbar-btn" onClick={() => { setSelected([]); setTooMany(false); }} disabled={!selected.length}>{t('report.multi.clear')}</button>
              </div>
              <ul className="multi-pick-list">
                {shown.map((p) => {
                  const on = selected.includes(p.key);
                  return (
                    <li key={p.key}>
                      <label className={!on && atLimit ? 'is-disabled' : ''}>
                        <input type="checkbox" checked={on} disabled={!on && atLimit} onChange={() => setSelected((cur) => toggleProject(cur, p.key, max))} />
                        <span className="multi-pick-key">{p.key}</span>
                        <span className="multi-pick-name">{p.name}</span>
                      </label>
                    </li>
                  );
                })}
              </ul>
              {atLimit && <p className="report-warn" role="status">{t('report.multi.limitReached', { max })}</p>}
              {tooMany && <p className="report-warn" role="status">{t('report.multi.selectAllTooMany', { max, count: shown.length })}</p>}
              {projects.truncated && <p className="report-warn">{t('report.multi.projectsTruncated')}</p>}
            </>
          )}
      </fieldset>

      {state.error && <div className="error-msg no-print" role="alert">{state.error}</div>}

      {!report ? (
        !state.loading && <div className="empty no-print">{t('report.empty')}</div>
      ) : (
        <article className="report-sheet" aria-label={t('report.multi.title')}>
          <header className="report-head">
            <h2>{t('report.multi.title')} <IncompleteBadge coverage={report.totals?.coverage} t={t} /></h2>
            <dl className="report-meta">
              <div><dt>{t('report.col.projects')}</dt><dd>{t('report.multi.projectCount', { count: report.projects.length })}</dd></div>
              <div><dt>{t('report.period')}</dt><dd>{formatTime(report.period.from)} – {formatTime(report.period.to)}</dd></div>
              <div><dt>{t('report.col.generatedAt')}</dt><dd>{formatTime(report.generatedAt)}</dd></div>
              <div><dt>{t('report.col.generatedBy')}</dt><dd>{actorLabel(report.generatedBy)}</dd></div>
            </dl>
            <p className="report-privacy">{t('report.privacy')}</p>
            {report.excluded > 0 && <p className="report-warn">{t('report.multi.excluded', { count: report.excluded })}</p>}
            {report.missing.length > 0 && <p className="report-warn">{t('report.multi.missing')}: {report.missing.join(', ')} — {t('report.multi.truncatedHint')}</p>}
            {report.failed.length > 0 && <p className="report-warn">{t('report.multi.failed')}: {report.failed.join(', ')}</p>}
          </header>

          {report.projects.length === 0 ? <p className="report-line">{t('report.multi.empty')}</p> : (
            <>
              <section className="report-section">
                <h3>{t('report.multi.totals')}</h3>
                {/* 전체 기준 경고. 검사 버튼은 프로젝트별 단일 보고서에서 (결정 34) */}
                <CoverageNotice coverage={tot.coverage} t={t}>
                  <span className="report-coverage-msg no-print">{t('report.coverage.multiHint')}</span>
                </CoverageNotice>
                <div className="report-counts">
                  <div className="report-count"><span className="num">{tot.projects}</span><span className="label">{t('report.col.projectCount')}</span></div>
                  <div className="report-count"><span className="num">{tot.files.coverage === null ? '-' : `${tot.files.coverage}%`}</span><span className="label">{t('report.col.coverage')} · {coverageText(tot.files)}</span></div>
                  {TOTAL_TILES.map(([k, get]) => (
                    <div key={k} className={`report-count ${k === 'high' && get(tot) > 0 ? 'report-count-high' : ''}`}><span className="num">{get(tot)}</span><span className="label">{t(`report.col.${k}`)}</span></div>
                  ))}
                </div>
                <div className="report-grid">
                  <StatusTable title={t('report.filesTitle', { count: tot.files.total })} statuses={FILE_STATUSES} byStatus={tot.files.byStatus} t={t} />
                  <StatusTable title={t('report.textTitle', { count: tot.text.issues })} statuses={TEXT_STATUSES} byStatus={tot.text.byStatus} t={t} />
                </div>
                <div className="report-grid">
                  <TypeTable title={t('report.section.filesByType')} rows={tot.filesByType} unit="files" extraCol="projects" t={t} patternName={patternName} total={tot.files.findingsTotal} />
                  <TypeTable title={t('report.section.textByType')} rows={tot.textByType} unit="issues" extraCol="projects" t={t} patternName={patternName} total={tot.text.findingsTotal} />
                </div>
                <div className="report-counts">
                  {Object.entries(tot.actions).map(([k, v]) => (
                    <div key={k} className="report-count"><span className="num">{v}</span><span className="label">{t(`report.count.${k}`)}</span></div>
                  ))}
                </div>
              </section>

              <section className="report-section">
                <h3>{t('report.multi.compare')}</h3>
                <p className="report-line no-print">{t('report.multi.compareHint')}</p>
                <div className="multi-table-wrap">
                  <table className="report-table multi-table">
                    <thead><tr>
                      <th>{t('report.col.projectKey')}</th>
                      <th>{t('report.col.coverage')}</th>
                      <th>{t('report.col.scanCoverage')}</th>
                      <th>{t('report.col.high')}</th><th>{t('report.col.medium')}</th><th>{t('report.col.low')}</th>
                      <th>{t('report.col.findingsTotal')}</th>
                      <th>{t('report.col.filesWithFindings')}</th><th>{t('report.col.textIssuesWithFindings')}</th>
                      <th>{t('report.col.unscanned')}</th><th>{t('report.col.stale')}</th><th>{t('report.col.exceptions')}</th><th>{t('report.col.deletions')}</th>
                    </tr></thead>
                    <tbody>
                      {report.projects.map((row) => (
                        <tr key={row.projectKey} className={isLowCoverage(row.coverage) ? 'row-low-coverage' : ''}>
                          <td className="nowrap">
                            <a href="#" className="issue-key" title={t('report.multi.openProject', { projectKey: row.projectKey })} onClick={(ev) => { ev.preventDefault(); onOpenProject?.(row.projectKey); }}>{row.projectKey}</a>
                            {row.partial ? ' *' : ''}
                          </td>
                          <td className="num-cell nowrap" title={coverageText(row.files)}>{row.files.coverage === null ? '-' : `${row.files.coverage}%`}</td>
                          <td className="num-cell nowrap" title={t('report.coverage.cellTitle', { files: row.coverage?.unscannedFiles ?? 0, text: row.coverage?.unscannedText ?? 0 })}>
                            {formatPct(row.coverage?.pct)}
                            {isLowCoverage(row.coverage) && <span className="badge badge-warn report-low-badge">{t('report.coverage.low')}</span>}
                          </td>
                          <td className={`num-cell ${row.severity.high > 0 ? 'cell-high' : ''}`}>{row.severity.high}</td>
                          <td className="num-cell">{row.severity.medium}</td>
                          <td className="num-cell">{row.severity.low}</td>
                          <td className="num-cell">{row.findingsTotal}</td>
                          <td className="num-cell">{row.files.withFindings}</td>
                          <td className="num-cell">{row.text.withFindings}</td>
                          <td className="num-cell">{row.unscanned}</td>
                          <td className={`num-cell ${row.stale > 0 ? 'cell-stale' : ''}`}>{row.stale ?? 0}</td>
                          <td className="num-cell">{row.exceptions}</td>
                          <td className="num-cell">{row.actions.deletions}</td>
                        </tr>
                      ))}
                    </tbody>
                  </table>
                </div>
                {report.projects.some((x) => x.partial) && <p className="report-warn">{t('report.multi.partial')}</p>}
              </section>
            </>
          )}
          <footer className="report-foot">{t('report.footer', { at: formatTime(report.generatedAt), by: actorLabel(report.generatedBy) })}</footer>
        </article>
      )}
    </>
  );
}
