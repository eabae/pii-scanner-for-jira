import React from 'react';
import i18n from './i18n';
import { coverageNotice, formatPct } from './reportFormat.mjs';

// 준수 보고서 화면 조각 — 단일 보고서(Report.jsx)와 여러 프로젝트 보고서(MultiReport.jsx)가 함께 쓴다 (결정 18·33).

export const APP_ACTOR = 'app/auto';
export const FILE_STATUSES = ['findings', 'clean', 'unscanned', 'unscannable', 'error', 'unsupported', 'excepted', 'off'];
export const TEXT_STATUSES = ['findings', 'clean', 'unscanned', 'error', 'excepted', 'off'];

const pad = (x) => String(x).padStart(2, '0');
export const isoDay = (d) => `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}`;
export function formatTime(iso) {
  const d = new Date(iso);
  if (Number.isNaN(d.getTime())) return '';
  return `${isoDay(d)} ${pad(d.getHours())}:${pad(d.getMinutes())}`;
}

/** 기간 입력 두 칸 (기존 보고서와 같은 모양) */
export function PeriodInputs({ from, to, onFrom, onTo, t }) {
  return (
    <>
      <label className="audit-date">
        <span>{t('audit.from')}</span>
        <input type="date" value={from} max={to || undefined} onChange={(e) => onFrom(e.target.value)} />
      </label>
      <label className="audit-date">
        <span>{t('audit.to')}</span>
        <input type="date" value={to} min={from || undefined} onChange={(e) => onTo(e.target.value)} />
      </label>
    </>
  );
}

/** CSV 열·값 이름을 화면 언어로 (reportToCsv·multiReportToCsv의 label) */
export function csvLabelFor(t) {
  const patternName = (id, fallback) => t(`patterns.${id}`, { defaultValue: fallback || id });
  return (kind, key, fallback) => {
    switch (kind) {
      case 'section': return t(`report.section.${key}`);
      case 'col': return t(`report.col.${key}`, { defaultValue: key });
      case 'status': return t(`status.${key}`, { defaultValue: key });
      case 'target': return t(`settings.targets.target.${key}`, { defaultValue: key });
      case 'trigger': return t(`audit.trigger.${key}`, { defaultValue: key || '' });
      case 'result': return t(`audit.result.${key}`, { defaultValue: key || '' });
      case 'exceptionType': return t(`exception.type.${key}`, { defaultValue: key });
      case 'pattern': return patternName(key, fallback);
      case 'pack': return t(`packs.${key}`, { defaultValue: key });
      case 'source': return t(`audit.source.${key}`, { defaultValue: key });
      case 'policy': return t(`report.policy.${key}`, { defaultValue: key });
      case 'count': return t(`report.count.${key}`, { defaultValue: key });
      case 'multi': return t(`report.multi.${key}`, { count: fallback, defaultValue: key });
      case 'coverage': return t(`report.coverage.${key}`, { pct: fallback, defaultValue: key });
      case 'actor': return t('audit.actorApp');
      default: return key;
    }
  };
}

export function StatusTable({ title, statuses, byStatus, t }) {
  return (
    <table className="report-table report-kv">
      <caption>{title}</caption>
      <tbody>
        {statuses.map((s) => <tr key={s}><th>{t(`status.${s}`)}</th><td className="num-cell">{byStatus[s] ?? 0}</td></tr>)}
      </tbody>
    </table>
  );
}

export function TypeTable({ title, rows, unit, t, patternName, total, extraCol }) {
  return (
    <table className="report-table">
      <caption>{title} · {i18n.t('report.findingsTotal', { count: total })}</caption>
      <thead><tr>
        <th>{t('report.col.type')}</th><th>{t('report.col.count')}</th><th>{t(`report.col.${unit}`)}</th>
        {extraCol && <th>{t(`report.col.${extraCol}`)}</th>}
      </tr></thead>
      <tbody>
        {rows.length === 0
          ? <tr><td colSpan={extraCol ? 4 : 3} className="cell-muted">-</td></tr>
          : rows.map((r) => (
            <tr key={r.id}>
              <td>{patternName(r.id, r.name)}</td><td className="num-cell">{r.count}</td><td className="num-cell">{r[unit]}</td>
              {extraCol && <td className="num-cell">{r[extraCol]}</td>}
            </tr>
          ))}
      </tbody>
    </table>
  );
}

/**
 * 미검사·이전 기준 범위 경고 줄 (결정 34·36). 둘 다 없으면 그리지 않는다. 미검사와 이전 기준은 건수를 따로 보여준다.
 * children: 버튼·결과 안내(화면에서만)
 */
export function CoverageNotice({ coverage, t, children }) {
  const n = coverageNotice(coverage);
  if (!n) return null;
  return (
    <div className="warn-msg report-coverage-warn" role="status">
      {n.unscanned > 0 && <span>{t('report.coverage.warn', n)}</span>}
      {n.stale > 0 && <span>{t('report.coverage.staleWarn', { files: n.staleFiles, text: n.staleText })}</span>}
      {children}
    </div>
  );
}

/** 제목 옆 "미완료(검사 비율 82%)" 배지 — 화면·인쇄 모두 */
export function IncompleteBadge({ coverage, t }) {
  if (!coverageNotice(coverage)) return null;
  return <span className="badge badge-warn report-incomplete">{t('report.coverage.incomplete', { pct: formatPct(coverage.pct) })}</span>;
}
