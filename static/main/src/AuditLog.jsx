import React, { useState, useEffect, useRef, useCallback } from 'react';
import { invoke } from '@forge/bridge';
import { useTranslation } from 'react-i18next';
import i18n from './i18n';
import { findingsSummary, severitySummary, toCsv, dayStart, dayEnd } from './auditFormat.mjs';
import { downloadText as downloadCsv } from './download.mjs';
import { diffView } from './reuploadView.mjs';
import { auditPrompt } from './rovoPrompt.mjs';
import AskRovo from './AskRovo';

// 감사 로그 보기 — 선택한 프로젝트의 스캔 이벤트(건수만). 탐지 값은 서버에도 화면에도 없다.
// 접근 권한은 서버(getAuditAccess/getAuditLog)에서 확인한다. 화면은 결과만 따른다.

const APP_ACTOR = 'app/auto';
const TRIGGERS = ['manual', 'bulk', 'retry', 'detail', 'auto', 'backfill', 'agent', 'delete', 'download', 'exception', 'demo'];
const RESULTS = ['findings', 'clean', 'error', 'unscannable', 'partial', 'deleted', 'downloaded', 'exception_set', 'exception_cleared', 'exception_released', 'demo_created', 'demo_removed'];
const RESULT_TONE = { findings: 'red', clean: 'green', error: 'yellow', unscannable: 'yellow', deleted: 'grey', downloaded: 'blue', changed: 'blue', exception_set: 'off', exception_cleared: 'grey', exception_released: 'yellow', demo_created: 'blue', demo_removed: 'grey' };
const EXPORT_MAX_PAGES = 100; // CSV 내보내기: 최대 100페이지(약 5,000건)

const patternLabel = (id, fallback) => i18n.t(`patterns.${id}`, { defaultValue: fallback || id });

function formatTime(iso) {
  const d = new Date(iso);
  if (Number.isNaN(d.getTime())) return '';
  const p = (x) => String(x).padStart(2, '0');
  return `${d.getFullYear()}-${p(d.getMonth() + 1)}-${p(d.getDate())} ${p(d.getHours())}:${p(d.getMinutes())}:${p(d.getSeconds())}`;
}

function describeErrorCode(code) {
  const key = String(code || '').split(':')[0];
  return i18n.exists(`errors.${key}`) ? i18n.t(`errors.${key}`) : String(code || '');
}


export default function AuditLog({ projectKey, refreshToken, onOpenIssue }) {
  const { t } = useTranslation();
  const [access, setAccess] = useState(null); // { canView, canViewSettings, retentionDays } | { error }
  const [scope, setScope] = useState('project'); // project | settings
  const [from, setFrom] = useState('');
  const [to, setTo] = useState('');
  const [result, setResult] = useState('');
  const [trigger, setTrigger] = useState('');
  const [actor, setActor] = useState('');
  const [events, setEvents] = useState([]);
  const [actorNames, setActorNames] = useState({});
  const [nextCursor, setNextCursor] = useState(null);
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState(null);
  const [exporting, setExporting] = useState(false);
  const seqRef = useRef(0);

  const filters = useCallback(() => ({
    from: dayStart(from),
    to: dayEnd(to),
    result: scope === 'project' ? (result || null) : null,
    trigger: scope === 'project' ? (trigger || null) : null,
    actor: actor || null,
  }), [from, to, result, trigger, actor, scope]);

  // 권한 확인 (프로젝트가 바뀔 때)
  useEffect(() => {
    setAccess(null);
    setEvents([]);
    setNextCursor(null);
    setScope('project');
    if (!projectKey) return;
    let alive = true;
    invoke('getAuditAccess', { projectKey })
      .then((r) => {
        if (!alive) return;
        setAccess(r?.ok ? r : { error: r?.code || r?.error || 'error' });
        // 프로젝트 기록은 볼 수 없지만 Jira 관리자라면 설정 변경 기록으로 시작
        if (r?.ok && !r.canView && r.canViewSettings) setScope('settings');
      })
      .catch((e) => { if (alive) setAccess({ error: e?.message || String(e) }); });
    return () => { alive = false; };
  }, [projectKey]);

  const fetchPage = useCallback((cursor) => invoke('getAuditLog', {
    projectKey,
    scope,
    filters: { ...filters(), cursor: cursor || null },
  }), [projectKey, scope, filters]);

  const load = useCallback(async ({ append = false } = {}) => {
    const seq = ++seqRef.current;
    setLoading(true);
    setError(null);
    try {
      const r = await fetchPage(append ? nextCursor : null);
      if (seq !== seqRef.current) return;
      if (!r?.ok) { setError(r?.code ? t(`audit.errors.${r.code}`, { defaultValue: r.error }) : (r?.error || 'error')); return; }
      setEvents((prev) => (append ? [...prev, ...r.events] : r.events));
      setActorNames((prev) => ({ ...prev, ...(r.actorNames || {}) }));
      setNextCursor(r.nextCursor || null);
    } catch (e) {
      if (seq === seqRef.current) setError(e?.message || String(e));
    } finally {
      if (seq === seqRef.current) setLoading(false);
    }
  }, [fetchPage, nextCursor, t]);

  // 권한이 있으면 필터·범위가 바뀔 때마다 처음부터 다시 읽는다
  const canLoad = access?.canView || (scope === 'settings' && access?.canViewSettings);
  useEffect(() => {
    if (!projectKey || !canLoad) return;
    load();
  }, [projectKey, canLoad, scope, from, to, result, trigger, actor, refreshToken]);

  // 현재 필터 전체를 CSV로 (건수만)
  const exportCsv = async () => {
    setExporting(true);
    setError(null);
    try {
      const all = [];
      const names = { ...actorNames };
      let cursor = null;
      for (let i = 0; i < EXPORT_MAX_PAGES; i++) {
        const r = await fetchPage(cursor);
        if (!r?.ok) throw new Error(r?.error || 'export_failed');
        all.push(...r.events);
        Object.assign(names, r.actorNames || {});
        cursor = r.nextCursor;
        if (!cursor) break;
      }
      const stamp = new Date().toISOString().slice(0, 10);
      const name = scope === 'settings' ? `pii-audit-settings-${stamp}.csv` : `pii-audit-${projectKey}-${stamp}.csv`;
      downloadCsv(toCsv(all, { actorNames: names }), name);
    } catch (e) {
      setError(t('audit.exportFailed', { message: e?.message || String(e) }));
    } finally {
      setExporting(false);
    }
  };

  const actorLabel = (id) => (id === APP_ACTOR ? t('audit.actorApp') : (actorNames[id] || id));
  const knownActors = [...new Set([APP_ACTOR, ...events.map((e) => e.actor).filter(Boolean), ...(actor ? [actor] : [])])];
  const resetFilters = () => { setFrom(''); setTo(''); setResult(''); setTrigger(''); setActor(''); };
  const hasFilter = from || to || result || trigger || actor;

  if (!projectKey) return <div className="empty">{t('main.pickProject')}</div>;
  if (!access) return <div className="loading">{t('common.loading')}</div>;
  if (access.error) return <div className="error-msg" role="alert">{t('audit.errors.access_check_failed', { message: access.error })}</div>;
  if (!access.canView && !access.canViewSettings) {
    return <div className="empty audit-denied">{t('audit.errors.audit_forbidden')}</div>;
  }

  const showProject = scope === 'project' && access.canView;

  return (
    <div className="audit">
      <div className="tbar audit-filters">
        {access.canViewSettings && (
          <label className="tbar-btn">
            {t('audit.scope')}
            <select value={scope} onChange={(e) => { setScope(e.target.value); resetFilters(); }}>
              {access.canView && <option value="project">{t('audit.scopeProject', { key: projectKey })}</option>}
              <option value="settings">{t('audit.scopeSettings')}</option>
            </select>
          </label>
        )}
        <label className="audit-date">
          <span>{t('audit.from')}</span>
          <input type="date" value={from} max={to || undefined} onChange={(e) => setFrom(e.target.value)} />
        </label>
        <label className="audit-date">
          <span>{t('audit.to')}</span>
          <input type="date" value={to} min={from || undefined} onChange={(e) => setTo(e.target.value)} />
        </label>
        {showProject && (
          <>
            <label className={`tbar-btn ${result ? 'tbar-on' : ''}`}>
              {t('audit.col.result')}
              <select value={result} onChange={(e) => setResult(e.target.value)}>
                <option value="">{t('audit.all')}</option>
                {RESULTS.map((r) => <option key={r} value={r}>{t(`audit.result.${r}`)}</option>)}
              </select>
            </label>
            <label className={`tbar-btn ${trigger ? 'tbar-on' : ''}`}>
              {t('audit.col.trigger')}
              <select value={trigger} onChange={(e) => setTrigger(e.target.value)}>
                <option value="">{t('audit.all')}</option>
                {TRIGGERS.map((x) => <option key={x} value={x}>{t(`audit.trigger.${x}`)}</option>)}
              </select>
            </label>
          </>
        )}
        <label className={`tbar-btn ${actor ? 'tbar-on' : ''}`}>
          {t('audit.col.actor')}
          <select value={actor} onChange={(e) => setActor(e.target.value)}>
            <option value="">{t('audit.all')}</option>
            {knownActors.map((a) => <option key={a} value={a}>{actorLabel(a)}</option>)}
          </select>
        </label>
        {hasFilter && <button type="button" className="tbar-btn" onClick={resetFilters}>{t('audit.clearFilters')}</button>}
        <button type="button" className="tbar-btn audit-export" onClick={exportCsv} disabled={exporting || loading || events.length === 0} title={t('audit.exportTitle')}>
          {exporting ? t('audit.exporting') : t('audit.export')}
        </button>
        {showProject && <AskRovo prompt={auditPrompt(t, { projectKey, from, to })} />}
      </div>

      <p className="audit-note">{t('audit.note', { days: access.retentionDays })}</p>

      {error && <div className="error-msg" role="alert">{error}</div>}

      {events.length === 0 && (loading || error) ? null : events.length === 0 ? (
        <div className="empty">{hasFilter ? t('audit.noMatch') : t('audit.empty')}</div>
      ) : (
        <div className="audit-table-wrap">
          <table className="audit-table">
            <thead>
              {scope === 'settings' ? (
                <tr>
                  <th>{t('audit.col.time')}</th>
                  <th>{t('audit.col.actor')}</th>
                  <th>{t('audit.col.action')}</th>
                  <th>{t('audit.col.details')}</th>
                </tr>
              ) : (
                <tr>
                  <th>{t('audit.col.time')}</th>
                  <th>{t('audit.col.actor')}</th>
                  <th>{t('audit.col.issue')}</th>
                  <th>{t('audit.col.file')}</th>
                  <th>{t('audit.col.trigger')}</th>
                  <th>{t('audit.col.result')}</th>
                  <th>{t('audit.col.findings')}</th>
                  <th>{t('audit.col.severity')}</th>
                </tr>
              )}
            </thead>
            <tbody>
              {events.map((e, i) => (scope === 'settings' ? (
                <tr key={`${e.timestamp}-${i}`}>
                  <td className="audit-time">{formatTime(e.at)}</td>
                  <td>{actorLabel(e.actor)}</td>
                  <td>{t(`audit.action.${e.action}`, { defaultValue: e.action })}</td>
                  <td className="audit-details">{settingsDetails(e, t)}</td>
                </tr>
              ) : (
                <tr key={`${e.timestamp}-${i}`}>
                  <td className="audit-time">{formatTime(e.at)}</td>
                  <td>{actorLabel(e.actor)}</td>
                  <td>
                    {e.issueKey
                      ? <a href="#" className="issue-key" onClick={(ev) => { ev.preventDefault(); onOpenIssue?.(e.issueKey); }}>{e.issueKey}</a>
                      : '-'}
                  </td>
                  <td className="audit-file" title={e.fileName || ''}>
                    {e.source && e.source !== 'attachment'
                      ? <span className="lozenge lz-blue">{t(`audit.source.${e.source}`, { defaultValue: e.source })}</span>
                      : (e.fileName || '-')}
                  </td>
                  <td>{t(`audit.trigger.${e.trigger}`, { defaultValue: e.trigger })}</td>
                  <td>
                    <span className={`lozenge lz-${RESULT_TONE[e.result] || 'grey'}`} title={e.errorCode ? describeErrorCode(e.errorCode) : ''}>
                      {t(`audit.result.${e.result}`, { defaultValue: e.result })}
                    </span>
                    {e.partial && <span className="lozenge lz-yellow audit-partial">{t('audit.result.partial')}</span>}
                    {e.errorCode && <span className="audit-code">{e.errorCode}</span>}
                  </td>
                  <td>
                    {e.kind === 'exception' ? exceptionSummary(e, t) : e.kind === 'demo' ? (e.result === 'demo_created' ? t('audit.demoFiles', { count: e.total ?? 0 }) : '') : (findingsSummary(e.patterns, patternLabel) || (e.result === 'findings' ? e.total : ''))}
                    {diffLine(e, t) && <div className="audit-diff">{diffLine(e, t)}</div>}
                  </td>
                  <td>{severitySummary(e, (s) => t(`severity.${s}`))}</td>
                </tr>
              )))}
            </tbody>
          </table>
        </div>
      )}

      <div className="audit-footer">
        {loading && <span className="loading-inline">{t('common.loading')}</span>}
        {!loading && nextCursor && (
          <button type="button" className="tbar-btn" onClick={() => load({ append: true })}>{t('audit.loadMore')}</button>
        )}
        {events.length > 0 && <span className="tbar-count">{t('audit.count', { count: events.length })}</span>}
      </div>
    </div>
  );
}

// 같은 이름 재업로드: '직전 파일 대비: 주민등록번호 +2, 이메일 −1' / '직전 파일 대비 변화 없음' (결정 19)
function diffLine(e, t) {
  const v = diffView(e.diff, patternLabel);
  if (!v) return '';
  return v.unchanged ? t('diff.auditUnchanged') : t('diff.audit', { list: v.parts.join(', ') });
}

// 예외 이벤트: '오탐 · 3건', 자동 해제는 '오탐 · 3 → 5건' (사유는 기록하지 않는다)
function exceptionSummary(e, t) {
  const type = e.exceptionType ? t(`exception.type.${e.exceptionType}`, { defaultValue: e.exceptionType }) : '-';
  return e.result === 'exception_released'
    ? t('audit.exceptionReleased', { type, from: e.previousTotal ?? 0, to: e.total ?? 0 })
    : t('audit.exceptionCount', { type, count: e.total ?? 0 });
}

// 스캔 대상 4가지 중 켠 것 (이전 기록에는 scanTargets가 없다)
function scanTargetsDetail(targets, t) {
  const on = ['comments', 'summary', 'description', 'attachments'].filter((k) => targets[k] !== false);
  return on.length ? t('audit.detail.targets', { list: on.map((k) => t(`settings.targets.target.${k}`)).join(', ') }) : t('audit.detail.targetsNone');
}

function settingsDetails(e, t) {
  const d = e.details || {};
  if (e.action === 'settings.update') {
    const packs = (d.activePacks || []).map((p) => t(`packs.${p}`, { defaultValue: p })).join(', ');
    const off = (d.disabledPatterns || []).map((p) => patternLabel(p)).join(', ');
    return [
      t('audit.detail.packs', { list: packs || '-' }),
      t('audit.detail.disabled', { list: off || '-' }),
      t(d.commentOnFindings ? 'audit.detail.commentOn' : 'audit.detail.commentOff'),
      ...(d.commentLanguage ? [t('audit.detail.commentLanguage', { lang: t(d.commentLanguage === 'ko' ? 'settings.notify.languageKo' : 'settings.notify.languageEn') })] : []),
      ...(d.scanTargets ? [scanTargetsDetail(d.scanTargets, t)] : []),
      // 다운로드·삭제 허용 그룹 (결정 43). 이전 기록에는 없다
      ...(Array.isArray(d.fileActionGroups) ? [t('audit.detail.fileActionGroups', { list: d.fileActionGroups.map((g) => g.name || g.groupId).join(', ') || '-' })] : []),
    ].join(' · ');
  }
  const parts = [d.ruleName || d.ruleId || '-'];
  if (d.ruleType) parts.push(t(`audit.detail.ruleType.${d.ruleType}`, { defaultValue: d.ruleType }));
  if (d.severity) parts.push(t(`severity.${d.severity}`));
  if (e.action === 'rule.toggle') parts.push(t(d.enabled ? 'audit.detail.enabled' : 'audit.detail.disabledRule'));
  return parts.join(' · ');
}
