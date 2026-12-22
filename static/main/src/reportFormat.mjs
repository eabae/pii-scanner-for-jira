// 준수 보고서 CSV — 순수 함수 (테스트: tests/report.test.js), 결정 18.
// 보고서에는 건수·상태·유형·사유·지정자만 있다. 탐지 값은 서버 응답에도 CSV에도 없다.
// 한 파일 안에 섹션을 차례로 둔다: "# 섹션 이름" 줄, 머리글 줄, 데이터 줄, 빈 줄.
import { csvCell } from './auditFormat.mjs';

const APP_ACTOR = 'app/auto';
const FILE_STATUSES = ['findings', 'clean', 'unscanned', 'unscannable', 'error', 'unsupported', 'excepted', 'off'];
const TEXT_STATUSES = ['findings', 'clean', 'unscanned', 'error', 'excepted', 'off'];
const TARGETS = ['comments', 'summary', 'description', 'attachments'];

const line = (cells) => cells.map(csvCell).join(',');

// ─── 검사 비율·미검사 안내 (결정 34) ───

/** 82.4 → "82.4%", null → "-" */
export function formatPct(pct) {
  return pct === null || pct === undefined || !Number.isFinite(Number(pct)) ? '-' : `${pct}%`;
}

/**
 * 보고서 머리 경고 줄: 미검사 또는 이전 기준(결정 36) 첨부·본문이 있을 때만
 * { pct, files, text, staleFiles, staleText, unscanned, stale }, 없으면 null
 */
export function coverageNotice(coverage) {
  const c = coverage || {};
  const files = Number(c.unscannedFiles) || 0;
  const text = Number(c.unscannedText) || 0;
  const staleFiles = Number(c.staleFiles) || 0;
  const staleText = Number(c.staleText) || 0;
  if (files + text + staleFiles + staleText <= 0) return null;
  return { pct: formatPct(c.pct), files, text, staleFiles, staleText, unscanned: files + text, stale: staleFiles + staleText };
}

/** 여러 프로젝트 비교 표 강조 여부 (서버가 정한 low, 없으면 100% 미만) */
export function isLowCoverage(coverage) {
  if (!coverage) return false;
  if (typeof coverage.low === 'boolean') return coverage.low;
  return coverage.pct !== null && coverage.pct !== undefined && Number(coverage.pct) < 100;
}

/** CSV 값: 미완료면 "미완료(검사 비율 82.4%)", 아니면 "완료" */
function completenessCell(coverage, label) {
  return coverageNotice(coverage) ? label('coverage', 'incomplete', formatPct(coverage.pct)) : label('coverage', 'complete');
}

const pctCell = (coverage) => (coverage && coverage.pct !== null && coverage.pct !== undefined ? coverage.pct : '');

/** "미검사 항목 먼저 검사" 결과 → 남은 건수 (상한·잘림 안내용) */
export function queueRemainder(res) {
  const q = res?.queued || {};
  const f = res?.found || {};
  return {
    files: Math.max(0, (Number(f.files) || 0) - (Number(q.files) || 0)),
    text: Math.max(0, (Number(f.text) || 0) - (Number(q.text) || 0)),
  };
}

/**
 * label(kind, key): 화면 언어로 바꾼 이름. kind: section | col | status | target | trigger | result | exceptionType | pattern | pack | source | policy | count
 * 기본값은 key 그대로 (테스트·기계 처리용).
 */
export function reportToCsv(report, { actorNames = {}, label = (kind, key) => key } = {}) {
  const r = report || {};
  const name = (id) => (id === APP_ACTOR ? label('actor', APP_ACTOR) : (actorNames[id] || ''));
  const out = [];
  const section = (key, header, rows) => {
    out.push(line([`# ${label('section', key)}`]));
    out.push(line(header.map((h) => label('col', h))));
    for (const row of rows) out.push(line(row));
    out.push('');
  };

  section('report', ['field', 'value'], [
    [label('col', 'projectKey'), r.projectKey],
    [label('col', 'periodFrom'), r.period?.from],
    [label('col', 'periodTo'), r.period?.to],
    [label('col', 'generatedAt'), r.generatedAt],
    [label('col', 'generatedBy'), `${name(r.generatedBy) || ''}${r.generatedBy ? ` (${r.generatedBy})` : ''}`.trim()],
    [label('col', 'scanCoverage'), pctCell(r.coverage)],
    [label('col', 'incomplete'), completenessCell(r.coverage, label)],
  ]);

  const p = r.policy || {};
  section('policy', ['field', 'value'], [
    ...TARGETS.map((k) => [`${label('policy', 'scanTarget')}: ${label('target', k)}`, label('policy', p.scanTargets?.[k] === false ? 'off' : 'on')]),
    [label('policy', 'activePacks'), (p.activePacks || []).map((x) => label('pack', x)).join('; ')],
    [label('policy', 'disabledPatterns'), (p.disabledPatterns || []).map((x) => label('pattern', x)).join('; ')],
    [label('policy', 'disabledPatternCount'), (p.disabledPatterns || []).length],
    [label('policy', 'customRules'), p.customRules?.total ?? 0],
    [label('policy', 'customRulesEnabled'), p.customRules?.enabled ?? 0],
    [label('policy', 'commentOnFindings'), label('policy', p.commentOnFindings === false ? 'off' : 'on')],
    [label('policy', 'fingerprint'), p.fingerprint || ''],
  ]);

  const st = r.status || {};
  section('filesByStatus', ['status', 'count'], [
    ...FILE_STATUSES.map((s) => [label('status', s), st.files?.byStatus?.[s] ?? 0]),
    [label('col', 'total'), st.files?.total ?? 0],
    [label('col', 'findingsTotal'), st.files?.findingsTotal ?? 0],
  ]);
  section('filesByType', ['type', 'patternId', 'count', 'files'],
    (st.files?.byType || []).map((x) => [label('pattern', x.id, x.name), x.id, x.count, x.files]));
  section('textByStatus', ['status', 'count'], [
    ...TEXT_STATUSES.map((s) => [label('status', s), st.text?.byStatus?.[s] ?? 0]),
    [label('col', 'issues'), st.text?.issues ?? 0],
    [label('col', 'findingsTotal'), st.text?.findingsTotal ?? 0],
  ]);
  section('textByType', ['type', 'patternId', 'count', 'issues'],
    (st.text?.byType || []).map((x) => [label('pattern', x.id, x.name), x.id, x.count, x.issues]));
  section('unscanned', ['field', 'value'], [
    [label('col', 'unscannedFiles'), st.files?.byStatus?.unscanned ?? 0],
    [label('col', 'unscannedText'), st.text?.byStatus?.unscanned ?? 0],
    [label('col', 'total'), st.unscanned ?? 0],
    // 이전 기준으로 검사한 결과 (결정 36). 미검사와 따로 센다
    [label('col', 'staleFiles'), st.files?.stale ?? 0],
    [label('col', 'staleText'), st.text?.stale ?? 0],
    [label('col', 'staleTotal'), st.stale ?? 0],
  ]);

  const a = r.actions || {};
  section('actionCounts', ['field', 'value'],
    Object.entries(a.counts || {}).map(([k, v]) => [label('count', k), v]));
  section('actions', ['time', 'actorName', 'actorId', 'issueKey', 'source', 'fileName', 'trigger', 'result', 'total', 'exceptionType', 'errorCode'],
    (a.rows || []).map((e) => [
      e.at, name(e.actor), e.actor, e.issueKey, e.source ? label('source', e.source) : '', e.fileName,
      label('trigger', e.trigger), label('result', e.result), e.total ?? 0, e.exceptionType ? label('exceptionType', e.exceptionType) : '', e.errorCode || '',
    ]));

  section('exceptions', ['issueKey', 'target', 'fileName', 'exceptionType', 'reason', 'byName', 'byId', 'at', 'total'],
    (r.exceptions || []).map((x) => [
      x.issueKey, label('source', x.target === 'text' ? 'text' : 'attachment'), x.fileName || '', label('exceptionType', x.type),
      x.reason, name(x.by), x.by || '', x.at, x.total ?? 0,
    ]));

  const notes = [];
  if (st.truncated) notes.push([label('col', 'note'), label('policy', 'issuesTruncated')]);
  if (a.truncated) notes.push([label('col', 'note'), label('policy', 'actionsTruncated')]);
  if (coverageNotice(r.coverage)) notes.push([label('col', 'note'), label('coverage', 'reflectsScanned')]);
  if (notes.length) section('notes', ['field', 'value'], notes);

  return '﻿' + out.join('\r\n') + '\r\n';
}

/** 파일 이름: pii-report-HR-20261101-20261130.csv */
export function reportFileName(report) {
  const d = (iso) => String(iso || '').slice(0, 10).replace(/-/g, '');
  const key = /^[A-Z][A-Z0-9_]*$/.test(report?.projectKey || '') ? report.projectKey : 'project';
  return `pii-report-${key}-${d(report?.period?.from)}-${d(report?.period?.to)}.csv`;
}

// ─── 여러 프로젝트 보고서 CSV (결정 33) ───
// 섹션: 보고서 정보 / 전체 합계 / 프로젝트별 비교(프로젝트 열 포함, 화면과 같은 순서) / 유형별 합계 / 참고.
// 프로젝트별 지표만 있다. 조치 목록·예외 사유·파일 이름·탐지 값은 없다.
const SEVERITIES = ['high', 'medium', 'low'];
const ACTION_KEYS = ['scans', 'scansWithFindings', 'scanErrors', 'deletions', 'deleteFailures', 'exceptionsSet', 'exceptionsCleared', 'exceptionsReleased'];
export const MULTI_PROJECT_COLUMNS = [
  'projectKey', 'filesTotal', 'filesScannable', 'filesScanned', 'coverage', 'scanCoverage', 'lowCoverage', 'high', 'medium', 'low', 'findingsTotal',
  'filesWithFindings', 'textIssuesWithFindings', 'textFindings', 'unscanned', 'stale', 'exceptions', 'deletions', 'partial',
];

/** 비교 표 한 줄 값 (MULTI_PROJECT_COLUMNS 순서). 화면 표·CSV 공용 */
export function multiProjectCells(row) {
  const r = row || {};
  return [
    r.projectKey, r.files?.total ?? 0, r.files?.scannable ?? 0, r.files?.scanned ?? 0,
    r.files?.coverage === null || r.files?.coverage === undefined ? '' : r.files.coverage,
    pctCell(r.coverage), isLowCoverage(r.coverage) ? 'low' : '',
    r.severity?.high ?? 0, r.severity?.medium ?? 0, r.severity?.low ?? 0, r.findingsTotal ?? 0,
    r.files?.withFindings ?? 0, r.text?.withFindings ?? 0, r.text?.findingsTotal ?? 0,
    r.unscanned ?? 0, r.stale ?? 0, r.exceptions ?? 0, r.actions?.deletions ?? 0, r.partial ? 'partial' : '',
  ];
}

export function multiReportToCsv(report, { actorNames = {}, label = (kind, key) => key } = {}) {
  const r = report || {};
  const tot = r.totals || {};
  const name = (id) => (id === APP_ACTOR ? label('actor', APP_ACTOR) : (actorNames[id] || ''));
  const out = [];
  const section = (key, header, rows) => {
    out.push(line([`# ${label('section', key)}`]));
    out.push(line(header.map((h) => label('col', h))));
    for (const row of rows) out.push(line(row));
    out.push('');
  };

  section('report', ['field', 'value'], [
    [label('col', 'mode'), label('col', 'multiProject')],
    [label('col', 'projects'), (r.projects || []).map((x) => x.projectKey).join('; ')],
    [label('col', 'periodFrom'), r.period?.from],
    [label('col', 'periodTo'), r.period?.to],
    [label('col', 'generatedAt'), r.generatedAt],
    [label('col', 'generatedBy'), `${name(r.generatedBy) || ''}${r.generatedBy ? ` (${r.generatedBy})` : ''}`.trim()],
    [label('col', 'requested'), r.requested ?? 0],
    [label('col', 'included'), (r.projects || []).length],
    [label('col', 'excluded'), r.excluded ?? 0],
    [label('col', 'scanCoverage'), pctCell(tot.coverage)],
    [label('col', 'incomplete'), completenessCell(tot.coverage, label)],
  ]);

  section('totals', ['field', 'value'], [
    [label('col', 'filesTotal'), tot.files?.total ?? 0],
    [label('col', 'filesScannable'), tot.files?.scannable ?? 0],
    [label('col', 'filesScanned'), tot.files?.scanned ?? 0],
    [label('col', 'coverage'), tot.files?.coverage ?? ''],
    ...SEVERITIES.map((s) => [label('col', s), tot.severity?.[s] ?? 0]),
    [label('col', 'findingsTotal'), tot.findingsTotal ?? 0],
    [label('col', 'filesWithFindings'), tot.files?.withFindings ?? 0],
    [label('col', 'textIssuesWithFindings'), tot.text?.withFindings ?? 0],
    [label('col', 'textFindings'), tot.text?.findingsTotal ?? 0],
    [label('col', 'unscanned'), tot.unscanned ?? 0],
    [label('col', 'stale'), tot.stale ?? 0],
    [label('col', 'exceptions'), tot.exceptions ?? 0],
    ...ACTION_KEYS.map((k) => [label('count', k), tot.actions?.[k] ?? 0]),
  ]);

  section('projects', MULTI_PROJECT_COLUMNS, (r.projects || []).map((row) => {
    const cells = multiProjectCells(row);
    cells[MULTI_PROJECT_COLUMNS.indexOf('lowCoverage')] = isLowCoverage(row.coverage) ? label('coverage', 'low') : '';
    cells[cells.length - 1] = row.partial ? label('col', 'partial') : '';
    return cells;
  }));

  section('filesByType', ['type', 'patternId', 'count', 'files', 'projectCount'],
    (tot.filesByType || []).map((x) => [label('pattern', x.id, x.name), x.id, x.count, x.files, x.projects]));
  section('textByType', ['type', 'patternId', 'count', 'issues', 'projectCount'],
    (tot.textByType || []).map((x) => [label('pattern', x.id, x.name), x.id, x.count, x.issues, x.projects]));

  const notes = [];
  if (r.excluded) notes.push([label('col', 'note'), label('multi', 'excluded', r.excluded)]);
  if ((r.missing || []).length) notes.push([label('col', 'note'), `${label('multi', 'missing')}: ${r.missing.join('; ')}`]);
  if ((r.failed || []).length) notes.push([label('col', 'note'), `${label('multi', 'failed')}: ${r.failed.join('; ')}`]);
  if ((r.projects || []).some((x) => x.partial)) notes.push([label('col', 'note'), label('multi', 'partial')]);
  if (coverageNotice(tot.coverage)) notes.push([label('col', 'note'), label('coverage', 'reflectsScanned')]);
  if (notes.length) section('notes', ['field', 'value'], notes);

  return '﻿' + out.join('\r\n') + '\r\n';
}

/** 파일 이름: pii-report-3-projects-20261101-20261130.csv */
export function multiReportFileName(report) {
  const d = (iso) => String(iso || '').slice(0, 10).replace(/-/g, '');
  const n = Array.isArray(report?.projects) ? report.projects.length : 0;
  return `pii-report-${n}-projects-${d(report?.period?.from)}-${d(report?.period?.to)}.csv`;
}

// ─── 프로젝트 선택 (상한) ───

/** 하나 켜고 끄기. 상한에 닿으면 더 켜지 않는다. */
export function toggleProject(selected, key, max) {
  const cur = Array.isArray(selected) ? selected : [];
  if (cur.includes(key)) return cur.filter((k) => k !== key);
  if (cur.length >= max) return cur;
  return [...cur, key];
}

/** 전체 선택: 목록이 상한 이하일 때만 모두 고른다. 넘으면 그대로(화면이 안내한다). */
export function selectAllProjects(keys, max) {
  const list = [...new Set(Array.isArray(keys) ? keys : [])];
  return list.length <= max ? list : null;
}
