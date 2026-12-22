/**
 * 여러 프로젝트 준수 보고서 — 순수 함수 (Forge API 없음, node:test로 테스트). 결정 33.
 *
 * 프로젝트마다 기존 단일 보고서(report.js buildReport)를 그대로 만든 뒤, 그 결과에서 지표만 뽑아(projectMetrics)
 * 전체 합계와 프로젝트별 비교 표로 합친다(buildMultiReport). 지표 정의는 단일 보고서와 같다.
 *
 * 원칙 (결정 1): 탐지 값은 원문이든 마스킹이든 넣지 않는다. 여러 프로젝트 보고서에는
 * 조치 목록·예외 사유·파일 이름도 넣지 않는다(건수·유형·프로젝트 키만).
 * 권한이 없는 프로젝트는 키도 돌려주지 않고 "제외됨" 건수만 센다.
 */
const { REPORT_VERSION, FILE_STATUSES, TEXT_STATUSES, coverageSummary, addCoverage } = require('./report');

const MAX_MULTI_PROJECTS = 20;
const MULTI_BUDGET_MS = 15_000;      // Forge 함수 기본 시간 제한 25초 안쪽 (권한 확인·응답 여유 포함)
const MULTI_CONCURRENCY = 3;
const PROJECT_KEY_RE = /^[A-Z][A-Z0-9_]{0,99}$/;
const SEVERITIES = ['high', 'medium', 'low'];
const ACTION_KEYS = ['scans', 'scansWithFindings', 'scanErrors', 'deletions', 'deleteFailures', 'exceptionsSet', 'exceptionsCleared', 'exceptionsReleased'];

function count(n) {
  const v = Number(n);
  return Number.isFinite(v) && v > 0 ? Math.floor(v) : 0;
}
const zeros = (keys) => Object.fromEntries(keys.map((k) => [k, 0]));

/**
 * 요청된 프로젝트 키 목록 검증. 하나라도 형식이 틀리면 invalid_project, 상한을 넘으면 too_many_projects.
 * 대문자로 바꾸고 중복을 뺀다. reserved(예: 설정 파티션 키)는 형식이 맞아도 거절한다.
 */
function normalizeProjectKeys(input, { max = MAX_MULTI_PROJECTS, reserved = [] } = {}) {
  if (!Array.isArray(input) || input.length === 0) return { ok: false, code: 'invalid_project' };
  const keys = [];
  for (const raw of input) {
    const key = typeof raw === 'string' ? raw.trim().toUpperCase() : '';
    if (!PROJECT_KEY_RE.test(key) || reserved.includes(key)) return { ok: false, code: 'invalid_project' };
    if (!keys.includes(key)) keys.push(key);
  }
  if (keys.length > max) return { ok: false, code: 'too_many_projects', max };
  return { ok: true, keys };
}

/** 검사 비율(%) — 소수 첫째 자리. 분모가 0이면 null */
function percent(part, whole) {
  return whole > 0 ? Math.round((part / whole) * 1000) / 10 : null;
}

/**
 * 단일 보고서(buildReport 결과) → 비교 표 한 줄 지표.
 * - 검사 대상 파일 = 전체 − 대상 꺼짐(off) − 지원하지 않는 형식(unsupported)
 * - 검사한 파일 = 탐지(findings) + 깨끗(clean) + 예외(excepted). 검사 불가·오류·미검사는 넣지 않는다.
 * - 위험도별 탐지 = 첨부파일 + 이슈 본문 (단일 보고서의 bySeverity 합)
 */
function projectMetrics(report) {
  const st = (report && report.status) || {};
  const files = st.files || {};
  const text = st.text || {};
  const fileSt = files.byStatus || {};
  const textSt = text.byStatus || {};
  const total = count(files.total);
  const scannable = Math.max(0, total - count(fileSt.off) - count(fileSt.unsupported));
  const scanned = count(fileSt.findings) + count(fileSt.clean) + count(fileSt.excepted);
  const severity = zeros(SEVERITIES);
  for (const s of SEVERITIES) severity[s] = count(files.bySeverity && files.bySeverity[s]) + count(text.bySeverity && text.bySeverity[s]);
  const actions = (report && report.actions && report.actions.counts) || {};
  return {
    projectKey: report.projectKey,
    files: {
      total,
      scannable,
      scanned,
      coverage: percent(scanned, scannable),
      withFindings: count(fileSt.findings),
      findingsTotal: count(files.findingsTotal),
      byStatus: Object.fromEntries(FILE_STATUSES.map((k) => [k, count(fileSt[k])])),
    },
    text: {
      issues: count(text.issues),
      withFindings: count(textSt.findings),
      findingsTotal: count(text.findingsTotal),
      byStatus: Object.fromEntries(TEXT_STATUSES.map((k) => [k, count(textSt[k])])),
    },
    severity,
    findingsTotal: count(files.findingsTotal) + count(text.findingsTotal),
    unscanned: count(st.unscanned),
    // 이전 기준으로 검사한 결과 수(결정 36). 미검사와 따로 센다
    stale: count(st.stale),
    exceptions: Array.isArray(report.exceptions) ? report.exceptions.length : 0,
    actions: Object.fromEntries(ACTION_KEYS.map((k) => [k, count(actions[k])])),
    partial: Boolean(st.truncated || (report.actions && report.actions.truncated)),
    // 첨부 + 본문 검사 비율(결정 34). low면 비교 표에서 강조
    coverage: coverageSummary(st),
  };
}

/** 유형별 건수 합치기 (단일 보고서 byType 목록들 → 하나, 건수 많은 순) */
function mergeTypes(lists, unitKey) {
  const acc = {};
  for (const list of lists) {
    for (const x of list || []) {
      if (!x || !x.id) continue;
      if (!acc[x.id]) acc[x.id] = { id: String(x.id), name: String(x.name || x.id).slice(0, 80), count: 0, [unitKey]: 0, projects: 0 };
      acc[x.id].count += count(x.count);
      acc[x.id][unitKey] += count(x[unitKey]);
      acc[x.id].projects += 1;
    }
  }
  return Object.values(acc).sort((a, b) => b.count - a.count || a.id.localeCompare(b.id));
}

/** 비교 표 정렬: 고위험 많은 순 → 전체 탐지 많은 순 → 미검사 많은 순 → 이전 기준 많은 순 → 키 */
function compareRows(a, b) {
  return b.severity.high - a.severity.high
    || b.findingsTotal - a.findingsTotal
    || b.unscanned - a.unscanned
    || b.stale - a.stale
    || a.projectKey.localeCompare(b.projectKey);
}

/**
 * 여러 프로젝트 보고서.
 * @param {object} p
 * @param {Array}  p.reports    프로젝트별 buildReport 결과 (권한 확인을 통과한 것만)
 * @param {{from:number,to:number}} p.period
 * @param {number} p.requested  요청한 프로젝트 수
 * @param {number} p.excluded   권한이 없어 뺀 프로젝트 수 (키는 돌려주지 않는다)
 * @param {string[]} p.missing  시간 예산 안에 다 모으지 못한 프로젝트 키 (권한은 확인됨)
 * @param {string[]} p.failed   조회 오류로 빠진 프로젝트 키 (권한은 확인됨)
 */
function buildMultiReport({ reports, period, requested, excluded = 0, missing = [], failed = [], generatedBy, now = Date.now() }) {
  const list = (reports || []).filter((r) => r && r.projectKey);
  const rows = list.map(projectMetrics).sort(compareRows);

  const totals = {
    projects: rows.length,
    files: { total: 0, scannable: 0, scanned: 0, coverage: null, withFindings: 0, findingsTotal: 0, byStatus: zeros(FILE_STATUSES) },
    text: { issues: 0, withFindings: 0, findingsTotal: 0, byStatus: zeros(TEXT_STATUSES) },
    severity: zeros(SEVERITIES),
    findingsTotal: 0,
    unscanned: 0,
    stale: 0,
    exceptions: 0,
    actions: zeros(ACTION_KEYS),
    coverage: addCoverage(null, null),
    filesByType: mergeTypes(list.map((r) => r.status && r.status.files && r.status.files.byType), 'files'),
    textByType: mergeTypes(list.map((r) => r.status && r.status.text && r.status.text.byType), 'issues'),
  };
  for (const r of rows) {
    for (const k of ['total', 'scannable', 'scanned', 'withFindings', 'findingsTotal']) totals.files[k] += r.files[k];
    for (const k of FILE_STATUSES) totals.files.byStatus[k] += r.files.byStatus[k];
    for (const k of ['issues', 'withFindings', 'findingsTotal']) totals.text[k] += r.text[k];
    for (const k of TEXT_STATUSES) totals.text.byStatus[k] += r.text.byStatus[k];
    for (const s of SEVERITIES) totals.severity[s] += r.severity[s];
    for (const k of ACTION_KEYS) totals.actions[k] += r.actions[k];
    totals.findingsTotal += r.findingsTotal;
    totals.unscanned += r.unscanned;
    totals.stale += r.stale;
    totals.exceptions += r.exceptions;
    totals.coverage = addCoverage(totals.coverage, r.coverage);
  }
  totals.files.coverage = percent(totals.files.scanned, totals.files.scannable);

  const missingKeys = [...new Set((missing || []).map(String))];
  const failedKeys = [...new Set((failed || []).map(String))];
  return {
    v: REPORT_VERSION,
    mode: 'multi',
    period: { from: new Date(Number(period.from)).toISOString(), to: new Date(Number(period.to)).toISOString() },
    generatedAt: new Date(now).toISOString(),
    generatedBy: generatedBy || null,
    requested: count(requested),
    excluded: count(excluded),
    missing: missingKeys,
    failed: failedKeys,
    truncated: missingKeys.length > 0 || rows.some((r) => r.partial),
    totals,
    projects: rows,
  };
}

/**
 * 프로젝트별 조회를 시간 예산 안에서 돈다 (부수 효과는 deps로 받는다 → 테스트 가능).
 * deps.canView(key) → boolean, deps.collect(key, { deadline }) → buildReport 결과 (deadline이 지나면 스스로 잘라 truncated 표시)
 * 동시에 concurrency개. 예산이 지난 뒤에는 새 프로젝트를 시작하지 않고 missing에 넣는다.
 */
async function collectProjects(keys, deps, { budgetMs = MULTI_BUDGET_MS, concurrency = MULTI_CONCURRENCY, now = Date.now } = {}) {
  const deadline = now() + budgetMs;
  const reports = new Array(keys.length).fill(null);
  const missing = [];
  const failed = [];
  let excluded = 0;
  let next = 0;
  const worker = async () => {
    while (next < keys.length) {
      const i = next++;
      const key = keys[i];
      if (now() >= deadline) { missing.push(key); continue; }
      let allowed = false;
      try { allowed = await deps.canView(key); } catch { allowed = false; }
      if (!allowed) { excluded++; continue; }
      if (now() >= deadline) { missing.push(key); continue; }
      try {
        reports[i] = await deps.collect(key, { deadline });
        if (!reports[i]) failed.push(key);
      } catch {
        failed.push(key);
      }
    }
  };
  await Promise.all(Array.from({ length: Math.max(1, Math.min(concurrency, keys.length)) }, worker));
  const order = (list) => keys.filter((k) => list.includes(k));
  return { reports: reports.filter(Boolean), excluded, missing: order(missing), failed: order(failed) };
}

module.exports = {
  MAX_MULTI_PROJECTS,
  MULTI_BUDGET_MS,
  MULTI_CONCURRENCY,
  normalizeProjectKeys,
  projectMetrics,
  buildMultiReport,
  collectProjects,
  compareRows,
};
