/**
 * 준수 보고서 — 순수 함수 (Forge API 없음, node:test로 테스트). 결정 18.
 *
 * 한 프로젝트의 (a) 현재 정책 설정, (b) 현황(파일·이슈 본문 상태별·유형별 건수, 미검사 수),
 * (c) 기간 내 조치(스캔·삭제·예외) 건수와 목록, (d) 예외 목록, (e) 생성 시각·생성자를 한 장으로 만든다.
 *
 * 원칙 (결정 1): 탐지 값은 원문이든 마스킹이든 넣지 않는다. 입력도 이미 건수만 담긴 집계(pii-scan)와 감사 이벤트다.
 * - 이슈 요약(제목)은 넣지 않는다. 본문 스캔 대상이라 개인정보가 들어 있을 수 있다. 이슈 키만 쓴다.
 * - 파일명은 감사 로그와 같은 수준으로 넣는다.
 * - 커스텀 룰은 개수만(이름·패턴은 넣지 않음).
 */
const { normalizeScanTargets, TEXT_TARGETS } = require('./scanTargets');
const { isStale, normalizePolicyState } = require('./policyFingerprint');

const REPORT_VERSION = 1;
const MAX_ACTION_ROWS = 1000;
const FILE_STATUSES = ['findings', 'clean', 'unscanned', 'unscannable', 'error', 'unsupported', 'excepted', 'off'];
const TEXT_STATUSES = ['findings', 'clean', 'unscanned', 'error', 'excepted', 'off'];
const SEVERITIES = ['high', 'medium', 'low'];

function count(n) {
  const v = Number(n);
  return Number.isFinite(v) && v > 0 ? Math.floor(v) : 0;
}

function zeros(keys) {
  return Object.fromEntries(keys.map((k) => [k, 0]));
}

function extOf(name) {
  const n = String(name || '');
  const i = n.lastIndexOf('.');
  return i >= 0 ? n.slice(i).toLowerCase() : '';
}

/** byPattern { id: { name, count } } → byType 누적 */
function addTypes(byType, byPattern, unitKey) {
  for (const [id, p] of Object.entries(byPattern || {})) {
    const c = count(p && p.count);
    if (!c) continue;
    if (!byType[id]) byType[id] = { id, name: String((p && p.name) || id).slice(0, 80), count: 0, [unitKey]: 0 };
    byType[id].count += c;
    byType[id][unitKey] += 1;
  }
}

function addSeverity(acc, bySeverity) {
  for (const s of SEVERITIES) acc[s] += count(bySeverity && bySeverity[s]);
}

const sortTypes = (byType) => Object.values(byType).sort((a, b) => b.count - a.count || a.id.localeCompare(b.id));

/** (a) 정책 설정 요약 */
function policySummary(settings, rules) {
  const s = settings || {};
  const list = Array.isArray(rules) ? rules : [];
  return {
    scanTargets: normalizeScanTargets(s.scanTargets || {}),
    activePacks: Array.isArray(s.activePacks) ? s.activePacks.map(String) : [],
    disabledPatterns: Array.isArray(s.disabledPatterns) ? s.disabledPatterns.map(String) : [],
    commentOnFindings: s.commentOnFindings !== false,
    customRules: { total: list.length, enabled: list.filter((r) => r && r.enabled !== false).length },
  };
}

/**
 * (b) 현황 + (d) 예외 목록.
 * issues: [{ id, key, attachments: [{ id, filename }], scan: pii-scan 집계 값 또는 null }]
 * supportedExtensions: ['.pdf', …] — 미검사 파일 중 지원하지 않는 형식은 'unsupported'로 센다.
 * policy: { current, baseline } 검사 기준 지문(결정 36). 탐지·깨끗 결과 중 이전 기준으로 검사한 것을 stale로 따로 센다
 *   (상태별 건수는 그대로 두고 덧붙여 센다). 없으면 stale은 0.
 */
function statusSummary(issues, { scanTargets, supportedExtensions = [], policy = null } = {}) {
  const t = normalizeScanTargets(scanTargets || {});
  const ps = policy ? normalizePolicyState(policy) : null;
  const textOn = TEXT_TARGETS.some((k) => t[k]);
  const supported = new Set((supportedExtensions || []).map((e) => String(e).toLowerCase()));
  const files = { total: 0, byStatus: zeros(FILE_STATUSES), stale: 0, findingsTotal: 0, bySeverity: zeros(SEVERITIES), byType: {} };
  const text = { issues: 0, byStatus: zeros(TEXT_STATUSES), stale: 0, findingsTotal: 0, bySeverity: zeros(SEVERITIES), byType: {} };
  const exceptions = [];

  for (const issue of issues || []) {
    const scan = issue && issue.scan && typeof issue.scan === 'object' ? issue.scan : {};
    const summaries = scan.files || {};
    for (const att of issue.attachments || []) {
      files.total++;
      const f = summaries[String(att.id)] || null;
      if (f && f.exception) {
        exceptions.push({
          issueKey: issue.key, target: 'attachment', attachmentId: String(att.id), fileName: att.filename || f.fileName || null,
          type: f.exception.type, reason: f.exception.reason, by: f.exception.by || null, at: f.exception.at || null, total: count(f.exception.total),
        });
      }
      let st;
      if (!t.attachments) st = 'off';
      else if (f && f.exception) st = 'excepted';
      else if (!f || !f.status || f.status === 'unscanned') st = supported.size && !supported.has(extOf(att.filename)) ? 'unsupported' : 'unscanned';
      else st = FILE_STATUSES.includes(f.status) ? f.status : 'error';
      files.byStatus[st]++;
      if (ps && (st === 'findings' || st === 'clean') && isStale(f, ps)) files.stale++;
      if (st === 'findings') {
        files.findingsTotal += count(f.totalFindings);
        addSeverity(files.bySeverity, f.bySeverity);
        addTypes(files.byType, f.byPattern, 'files');
      }
    }

    const tx = scan.text && typeof scan.text === 'object' ? scan.text : null;
    if (tx && tx.exception) {
      exceptions.push({
        issueKey: issue.key, target: 'text', attachmentId: null, fileName: null,
        type: tx.exception.type, reason: tx.exception.reason, by: tx.exception.by || null, at: tx.exception.at || null, total: count(tx.exception.total),
      });
    }
    text.issues++;
    let ts;
    if (!textOn || (tx && tx.status === 'off')) ts = 'off';
    else if (tx && tx.exception) ts = 'excepted';
    else if (!tx || !tx.status) ts = 'unscanned';
    else ts = TEXT_STATUSES.includes(tx.status) ? tx.status : 'error';
    text.byStatus[ts]++;
    if (ps && (ts === 'findings' || ts === 'clean') && isStale(tx, ps)) text.stale++;
    if (ts === 'findings') {
      text.findingsTotal += count(tx.total);
      addSeverity(text.bySeverity, tx.bySeverity);
      addTypes(text.byType, tx.byPattern, 'issues');
    }
  }

  exceptions.sort((a, b) => String(b.at || '').localeCompare(String(a.at || '')) || String(a.issueKey).localeCompare(String(b.issueKey)));
  return {
    status: {
      issueCount: (issues || []).length,
      files: { ...files, byType: sortTypes(files.byType) },
      text: { ...text, byType: sortTypes(text.byType) },
      unscanned: files.byStatus.unscanned + text.byStatus.unscanned,
      stale: files.stale + text.stale,
    },
    exceptions,
  };
}

/**
 * (c) 기간 내 조치. events: 감사 이벤트(최신순), 탐지 값 없음.
 * 목록에는 스캔·삭제·예외만(설정 변경은 전역이라 프로젝트 보고서에 넣지 않는다).
 */
function actionSummary(events) {
  const counts = {
    scans: 0, scansWithFindings: 0, scanErrors: 0, deletions: 0, deleteFailures: 0,
    exceptionsSet: 0, exceptionsCleared: 0, exceptionsReleased: 0,
  };
  const byTrigger = {};
  const rows = [];
  for (const e of events || []) {
    if (!e || !['scan', 'attachment', 'exception'].includes(e.kind)) continue;
    // 일괄 다운로드(결정 35)는 조치(remediation)가 아니므로 보고서 조치 집계·목록에서 뺀다. 감사 로그에는 남는다.
    if (e.kind === 'attachment' && e.result === 'downloaded') continue;
    if (e.kind === 'scan') {
      counts.scans++;
      if (e.result === 'findings') counts.scansWithFindings++;
      if (e.result === 'error' || e.result === 'unscannable') counts.scanErrors++;
    } else if (e.kind === 'attachment') {
      if (e.result === 'deleted') counts.deletions++; else counts.deleteFailures++;
    } else if (e.result === 'exception_set') counts.exceptionsSet++;
    else if (e.result === 'exception_cleared') counts.exceptionsCleared++;
    else if (e.result === 'exception_released') counts.exceptionsReleased++;
    byTrigger[e.trigger] = (byTrigger[e.trigger] || 0) + 1;
    if (rows.length < MAX_ACTION_ROWS) {
      rows.push({
        at: e.at || null,
        actor: e.actor || null,
        issueKey: e.issueKey || null,
        source: e.source || (e.kind === 'attachment' ? 'attachment' : null),
        fileName: e.fileName || null,
        trigger: e.trigger || null,
        result: e.result || null,
        total: count(e.total),
        exceptionType: e.exceptionType || null,
        errorCode: e.errorCode || null,
      });
    }
  }
  return { counts, byTrigger, rows, truncated: rows.length >= MAX_ACTION_ROWS };
}

// ─── 검사 비율·미검사 범위 (결정 34) ───
// 검사 대상 = 첨부(전체 − 대상 꺼짐 − 지원하지 않는 형식) + 이슈 본문(전체 − 대상 꺼짐).
// 검사함 = 탐지 + 깨끗 + 예외. 검사 불가·오류·미검사는 검사함에 넣지 않는다(결정 33의 파일 검사 비율과 같은 정의, 본문까지 넓힘).
// 비율은 소수 첫째 자리에서 내림 — 미검사가 하나라도 있으면 100%로 보이지 않게.
const LOW_COVERAGE_PCT = 100; // 이 값 미만이면 "검사 비율 낮음"(여러 프로젝트 비교 표 강조)

function floorPercent(part, whole) {
  return whole > 0 ? Math.floor((part / whole) * 1000) / 10 : null;
}

/**
 * status(statusSummary 결과) → { pct, scanned, scannable, unscannedFiles, unscannedText, staleFiles, staleText, incomplete, low }
 * 이전 기준(stale, 결정 36)은 검사함에 그대로 넣되(pct는 그대로) 미완료(incomplete)에는 넣는다.
 */
function coverageSummary(status) {
  const st = status || {};
  const fs = (st.files && st.files.byStatus) || {};
  const ts = (st.text && st.text.byStatus) || {};
  const fileScannable = Math.max(0, count(st.files && st.files.total) - count(fs.off) - count(fs.unsupported));
  const textScannable = Math.max(0, count(st.text && st.text.issues) - count(ts.off));
  const scanned = count(fs.findings) + count(fs.clean) + count(fs.excepted) + count(ts.findings) + count(ts.clean) + count(ts.excepted);
  const scannable = fileScannable + textScannable;
  const pct = floorPercent(scanned, scannable);
  const unscannedFiles = count(fs.unscanned);
  const unscannedText = count(ts.unscanned);
  const staleFiles = count(st.files && st.files.stale);
  const staleText = count(st.text && st.text.stale);
  return {
    pct,
    scanned,
    scannable,
    unscannedFiles,
    unscannedText,
    staleFiles,
    staleText,
    incomplete: unscannedFiles + unscannedText + staleFiles + staleText > 0,
    low: pct !== null && pct < LOW_COVERAGE_PCT,
  };
}

/** 두 coverageSummary 합치기 (여러 프로젝트 합계) */
function addCoverage(a, b) {
  const scanned = count(a && a.scanned) + count(b && b.scanned);
  const scannable = count(a && a.scannable) + count(b && b.scannable);
  const unscannedFiles = count(a && a.unscannedFiles) + count(b && b.unscannedFiles);
  const unscannedText = count(a && a.unscannedText) + count(b && b.unscannedText);
  const staleFiles = count(a && a.staleFiles) + count(b && b.staleFiles);
  const staleText = count(a && a.staleText) + count(b && b.staleText);
  const pct = floorPercent(scanned, scannable);
  return {
    pct, scanned, scannable, unscannedFiles, unscannedText, staleFiles, staleText,
    incomplete: unscannedFiles + unscannedText + staleFiles + staleText > 0,
    low: pct !== null && pct < LOW_COVERAGE_PCT,
  };
}

/**
 * "미검사·이전 기준 항목 다시 검사" 대상 고르기 (결정 34·36). statusSummary와 같은 기준으로
 * 'unscanned'인 것과, policy를 주면 이전 기준(stale)으로 검사한 탐지·깨끗 결과를 고른다. 미검사가 먼저, 이전 기준은 그 뒤.
 * 대상이 꺼진 쪽, 예외, 지원하지 않는 형식, 오류·검사 불가는 넣지 않는다. 값은 ID·파일 이름뿐.
 * 반환: { files: [{ issueId, attachmentId, fileName }], textIssueIds: [], found: { files, text }, stale: { files, text }, truncated: { files, text } }
 *   found는 고른 전체(미검사 + 이전 기준), stale은 그중 이전 기준 건수.
 */
function pickUnscanned(issues, { scanTargets, supportedExtensions = [], maxFiles = Infinity, maxText = Infinity, policy = null } = {}) {
  const t = normalizeScanTargets(scanTargets || {});
  const ps = policy ? normalizePolicyState(policy) : null;
  const textOn = TEXT_TARGETS.some((k) => t[k]);
  const supported = new Set((supportedExtensions || []).map((e) => String(e).toLowerCase()));
  const unscanned = { files: [], text: [] };
  const stale = { files: [], text: [] };
  for (const issue of issues || []) {
    if (!issue || !/^[0-9]{1,19}$/.test(String(issue.id || ''))) continue;
    const scan = issue.scan && typeof issue.scan === 'object' ? issue.scan : {};
    const summaries = scan.files || {};
    if (t.attachments) {
      for (const att of issue.attachments || []) {
        const f = summaries[String(att.id)] || null;
        if (f && f.exception) continue;
        const item = { issueId: String(issue.id), attachmentId: String(att.id), fileName: String(att.filename || '') };
        // Jira 메타데이터 크기를 큐 작업에 싣는다 → 큐가 5MB를 넘는 파일을 받지 않고 size_exceeded로 끝낸다 (결정 38)
        const size = Number(att.size);
        if (Number.isFinite(size) && size >= 0) item.size = size;
        if (!f || !f.status || f.status === 'unscanned') {
          if (supported.size && !supported.has(extOf(att.filename))) continue;
          unscanned.files.push(item);
        } else if (ps && isStale(f, ps)) {
          stale.files.push(item);
        }
      }
    }
    const tx = scan.text && typeof scan.text === 'object' ? scan.text : null;
    if (!textOn || (tx && (tx.status === 'off' || tx.exception))) continue;
    if (!tx || !tx.status) unscanned.text.push(String(issue.id));
    else if (ps && isStale(tx, ps)) stale.text.push(String(issue.id));
  }
  const allFiles = [...unscanned.files, ...stale.files];
  const allText = [...unscanned.text, ...stale.text];
  const files = allFiles.slice(0, maxFiles);
  const textIssueIds = allText.slice(0, maxText);
  return {
    files,
    textIssueIds,
    found: { files: allFiles.length, text: allText.length },
    stale: { files: stale.files.length, text: stale.text.length },
    truncated: { files: allFiles.length > files.length, text: allText.length > textIssueIds.length },
  };
}

/**
 * 보고서 전체.
 * @param {object} p
 * @param {string} p.projectKey
 * @param {{from:number,to:number}} p.period  ms
 * @param {object} p.settings  getSettings() 값
 * @param {Array}  p.rules     커스텀 룰 목록 (개수만 씀)
 * @param {Array}  p.issues    statusSummary 입력
 * @param {boolean} p.issuesTruncated
 * @param {Array}  p.events    기간 내 감사 이벤트
 * @param {boolean} p.eventsTruncated
 * @param {string} p.generatedBy accountId
 * @param {{current, baseline}} [p.policyState] 검사 기준 지문(결정 36) — 이전 기준 건수를 센다
 */
function buildReport({ projectKey, period, settings, rules, issues, issuesTruncated = false, events, eventsTruncated = false, supportedExtensions, generatedBy, policyState = null, now = Date.now() }) {
  const policy = policySummary(settings, rules);
  const { status, exceptions } = statusSummary(issues, { scanTargets: policy.scanTargets, supportedExtensions, policy: policyState });
  const actions = actionSummary(events);
  const ps = policyState ? normalizePolicyState(policyState) : null;
  if (ps && ps.current) policy.fingerprint = ps.current; // 해시뿐 (룰 내용 없음)
  return {
    v: REPORT_VERSION,
    projectKey,
    period: { from: new Date(Number(period.from)).toISOString(), to: new Date(Number(period.to)).toISOString() },
    generatedAt: new Date(now).toISOString(),
    generatedBy: generatedBy || null,
    policy,
    status: { ...status, truncated: Boolean(issuesTruncated) },
    actions: { ...actions, truncated: actions.truncated || Boolean(eventsTruncated) },
    exceptions,
    coverage: coverageSummary(status),
  };
}

/** 화면 입력(ms 또는 날짜 문자열) → 기간. 없으면 최근 30일. 최대 400일. */
function normalizePeriod(input = {}, now = Date.now()) {
  const DAY = 24 * 60 * 60 * 1000;
  const toMs = (v) => {
    if (v === undefined || v === null || v === '') return null;
    const n = typeof v === 'number' ? v : Date.parse(v);
    return Number.isFinite(n) ? n : null;
  };
  let to = toMs(input.to);
  let from = toMs(input.from);
  if (to === null) to = Number(now);
  if (from === null) from = to - 30 * DAY;
  if (from > to) [from, to] = [to, from];
  if (to - from > 400 * DAY) from = to - 400 * DAY;
  return { from, to };
}

module.exports = {
  REPORT_VERSION,
  MAX_ACTION_ROWS,
  FILE_STATUSES,
  TEXT_STATUSES,
  policySummary,
  statusSummary,
  actionSummary,
  buildReport,
  normalizePeriod,
  LOW_COVERAGE_PCT,
  coverageSummary,
  addCoverage,
  pickUnscanned,
};
