/**
 * Rovo 액션 응답 모양 — 순수 함수 (Forge API 없음, node:test로 테스트). 결정 25.
 *
 * - 유형 이름: 패턴 ID와 영어 표시 이름(화면 en.json patterns와 같은 이름)을 함께 돌려준다.
 *   저장된 이름(byPattern.name)은 한국어라 영어 답변에 섞인다 → ID로 영어 이름을 찾는다.
 *   예전 결과의 키가 ID가 아니고 한국어 이름만 있어도 이름으로 ID를 거꾸로 찾는다.
 *   커스텀 룰은 관리자가 지은 이름 그대로(custom: true).
 * - 탐지 값은 원문이든 마스킹이든, 위치(offset)도 넣지 않는다. 건수·유형·심각도만 (결정 1·11).
 */
const { PATTERN_NAMES } = require('./commentText');
const { listPatterns } = require('./patterns');
const { actionSummary } = require('./report');

const SEVERITIES = ['high', 'medium', 'low'];
const MAX_CHECK_TEXT = 50_000;      // check-text-for-pii 한 번에 받는 글자 수
const MAX_EXCEPTIONS = 100;         // get-exceptions 응답 최대 건수

function count(n) {
  const v = Number(n);
  return Number.isFinite(v) && v > 0 ? Math.floor(v) : 0;
}

const own = (o, k) => Object.prototype.hasOwnProperty.call(o, k);

// 패턴 정의(이름·심각도)와 예전 한국어 이름 → ID
const PATTERN_INFO = Object.fromEntries(listPatterns().map((p) => [p.id, p]));
const NAME_TO_ID = (() => {
  const m = {};
  for (const p of listPatterns()) if (p.name) m[p.name] = p.id;
  for (const [id, name] of Object.entries(PATTERN_NAMES.ko)) m[name] = id;
  for (const [id, name] of Object.entries(PATTERN_NAMES.en)) m[name] = id;
  return m;
})();

/** 저장된 키·이름 → 기본 패턴 ID (모르면 null = 커스텀 룰 등) */
function builtInId(key, storedName) {
  if (key && own(PATTERN_NAMES.en, key)) return key;
  if (storedName && own(NAME_TO_ID, storedName)) return NAME_TO_ID[storedName];
  if (key && own(NAME_TO_ID, key)) return NAME_TO_ID[key];
  return null;
}

/**
 * 유형 하나 → { patternId, type, custom? }. type은 영어 표시 이름(기본 패턴) 또는 룰 이름(커스텀).
 */
function typeLabel(key, storedName) {
  const id = builtInId(key, storedName);
  if (id) return { patternId: id, type: PATTERN_NAMES.en[id] };
  const name = String(storedName || key || '').slice(0, 80);
  return { patternId: String(key || name), type: name, custom: true };
}

/** 패턴 ID → 심각도 (기본 패턴만, 모르면 null) */
function severityOf(id) {
  return PATTERN_INFO[id]?.severity || null;
}

/** byPattern { key: { name, count } } → [{ patternId, type, count }] (건수 많은 순, 같은 ID는 합침) */
function typeCounts(byPattern) {
  const acc = {};
  for (const [key, p] of Object.entries(byPattern || {})) {
    const c = count(p && p.count);
    if (!c) continue;
    const label = typeLabel(key, p && p.name);
    if (!acc[label.patternId]) acc[label.patternId] = { ...label, count: 0 };
    acc[label.patternId].count += c;
  }
  return Object.values(acc).sort((a, b) => b.count - a.count || a.patternId.localeCompare(b.patternId));
}

/**
 * 여러 결과의 byPattern을 더한다. unitKey('files' | 'issues')는 그 유형이 나온 단위 수.
 * acc: { [patternId]: { patternId, type, count, [unitKey] } }
 */
function addTypeCounts(acc, byPattern, unitKey) {
  for (const t of typeCounts(byPattern)) {
    if (!acc[t.patternId]) acc[t.patternId] = { ...t, count: 0, [unitKey]: 0 };
    acc[t.patternId].count += t.count;
    acc[t.patternId][unitKey] += 1;
  }
  return acc;
}

function sortedTypes(acc) {
  return Object.values(acc).sort((a, b) => b.count - a.count || a.patternId.localeCompare(b.patternId));
}

// ─── get-project-attachments ───

/**
 * 첨부파일 한 개 → 목록 행 (건수만). 이슈 요약·설명·댓글은 스캔 대상 본문이라 넣지 않는다(이슈 키만, 결정 37).
 * @param {object} issue  검색 결과 이슈 ({ key, ... }) — key 말고는 읽지 않는다
 * @param {object} att    Jira 첨부 메타데이터 { id, filename, mimeType, size, created }
 * @param {object|null} summary  파일 결과(pii-scan 집계의 files[id])
 * @param {boolean} attachmentsOn  첨부파일 검사 대상이 켜져 있는지 (결정 15)
 */
function attachmentListItem(issue, att, summary, attachmentsOn) {
  return {
    attachmentId: String(att.id),
    fileName: att.filename,
    mimeType: att.mimeType,
    size: att.size,
    issueKey: issue && issue.key,
    // 기간 질문(예: "이번 달 고위험이 늘어난 이슈")에 쓰는 시각. 이슈별 이력은 없다 (결정 28)
    uploadedAt: att.created || null,
    scannedAt: (summary && summary.scannedAt) || null,
    // 끈 대상: 상태는 target_off, 마지막 결과는 lastScanStatus로 (건수는 세지 않는다)
    scanStatus: !attachmentsOn ? 'target_off' : summary && summary.exception ? 'excepted' : ((summary && summary.status) || 'unscanned'),
    ...(attachmentsOn && !(summary && summary.exception) ? {} : { lastScanStatus: (summary && summary.status) || 'unscanned' }),
    // 예외(오탐·허용): 유형만. 사유는 자유 텍스트라 에이전트에 넘기지 않는다
    ...(summary && summary.exception ? { exceptionType: summary.exception.type } : {}),
    totalFindings: (summary && summary.totalFindings) || 0,
    findingsBySeverity: (summary && summary.bySeverity) || null,
    findingsByType: summary && summary.byPattern ? typeCounts(summary.byPattern) : null,
  };
}

// ─── check-text-for-pii ───

/** 입력 텍스트 검사. 반환: { ok:true, text } | { ok:false, error, message } */
function normalizeCheckText(value) {
  if (typeof value !== 'string' || !value.trim()) {
    return { ok: false, error: 'invalid_text', message: 'Provide the text to check (a non-empty string).' };
  }
  if (value.length > MAX_CHECK_TEXT) {
    return { ok: false, error: 'text_too_long', message: `Text is longer than ${MAX_CHECK_TEXT} characters. Split it and check each part.` };
  }
  return { ok: true, text: value };
}

/**
 * scanText() 결과 → 에이전트 응답 (건수·유형·심각도만). findings 배열(마스킹 값·위치)은 버린다.
 * 유형별 심각도는 패턴 정의(기본) 또는 탐지 항목의 severity(커스텀 룰)에서.
 */
function checkTextResult(scanResult) {
  const r = scanResult || {};
  const sevById = {};
  for (const f of r.findings || []) if (f && f.patternId && !sevById[f.patternId]) sevById[f.patternId] = f.severity;
  const total = count(r.totalFindings);
  const bySeverity = {};
  for (const s of SEVERITIES) bySeverity[s] = count(r.bySeverity && r.bySeverity[s]);
  const types = typeCounts(r.byPattern).map((t) => {
    const sev = severityOf(t.patternId) || sevById[t.patternId] || null;
    return { ...t, severity: SEVERITIES.includes(sev) ? sev : null };
  });
  return {
    status: total > 0 ? 'findings' : 'clean',
    containsPersonalData: total > 0,
    totalFindings: total,
    findingsBySeverity: bySeverity,
    findingsByType: types,
  };
}

/** 감사 로그 입력(buildScanEvent가 읽는 모양) — 건수만 */
function checkTextAuditSummary(scanResult) {
  const r = scanResult || {};
  const total = count(r.totalFindings);
  const byPattern = {};
  for (const [id, p] of Object.entries(r.byPattern || {})) byPattern[id] = { name: p && p.name, count: count(p && p.count) };
  return { status: total > 0 ? 'findings' : 'clean', totalFindings: total, bySeverity: r.bySeverity || {}, byPattern };
}

// ─── get-exceptions ───

/**
 * 예외 목록(report.statusSummary().exceptions) → 에이전트 응답.
 * @param {Array} list   [{ issueKey, target, attachmentId, fileName, type, reason, by, at, total }]
 * @param {object} o
 * @param {boolean} o.includeReason   사유를 넣을지(감사 로그를 볼 수 있는 사람만 — 준수 보고서와 같은 권한)
 * @param {(reason:string)=>boolean} [o.reasonHasPii]  사유에 개인정보가 보이면 사유를 빼고 reasonWithheld를 단다
 * @param {object} [o.names]  accountId → 표시 이름
 * @param {number} [o.from] @param {number} [o.to]  지정 시각(ms) 범위
 * @param {string} [o.exceptionType]  'false_positive' | 'accepted_risk'
 */
function exceptionsView(list, { includeReason = false, reasonHasPii = () => false, names = {}, from = null, to = null, exceptionType = null } = {}) {
  const inRange = (at) => {
    if (from === null && to === null) return true;
    const t = Date.parse(at || '');
    if (!Number.isFinite(t)) return false;
    return (from === null || t >= from) && (to === null || t <= to);
  };
  const matched = (list || []).filter((x) => x && inRange(x.at) && (!exceptionType || x.type === exceptionType));
  const rows = matched.slice(0, MAX_EXCEPTIONS).map((x) => {
    const row = {
      issueKey: x.issueKey,
      target: x.target === 'text' ? 'issue_text' : 'attachment',
      ...(x.target === 'text' ? {} : { attachmentId: x.attachmentId || null, fileName: x.fileName || null }),
      exceptionType: x.type,
      designatedBy: x.by ? { accountId: x.by, displayName: names[x.by] || null } : null,
      designatedAt: x.at || null,
      findingsWhenDesignated: count(x.total),
    };
    if (includeReason) {
      if (x.reason && reasonHasPii(x.reason)) row.reasonWithheld = 'contains_personal_data';
      else row.reason = x.reason || null;
    }
    return row;
  });
  const byType = { false_positive: 0, accepted_risk: 0 };
  for (const x of matched) if (own(byType, x.type)) byType[x.type]++;
  return { total: matched.length, returned: rows.length, byType, exceptions: rows };
}

// ─── get-audit-summary ───

/**
 * 감사 이벤트(기간 내) → 건수 요약. 목록(행)은 돌려주지 않는다.
 * 스캔 수, 발견(탐지가 있던 스캔·탐지 건수·심각도), 삭제 수, 예외 지정·해제·자동 해제 수, 실행 방식별 수.
 */
function auditSummaryView(events) {
  const base = actionSummary(events);
  const findings = { total: 0, bySeverity: { high: 0, medium: 0, low: 0 } };
  const scansBySource = {};
  let rovoTextChecks = 0;
  for (const e of events || []) {
    if (!e || e.kind !== 'scan') continue;
    const src = e.source || 'attachment';
    scansBySource[src] = (scansBySource[src] || 0) + 1;
    if (src === 'agent_text') rovoTextChecks++;
    if (e.result !== 'findings') continue;
    findings.total += count(e.total);
    for (const s of SEVERITIES) findings.bySeverity[s] += count(e[s]);
  }
  const c = base.counts;
  return {
    scans: c.scans,
    scansWithFindings: c.scansWithFindings,
    scanErrors: c.scanErrors,
    findingsDetected: findings.total,
    findingsBySeverity: findings.bySeverity,
    scansBySource,
    rovoTextChecks,
    attachmentsDeleted: c.deletions,
    deleteFailures: c.deleteFailures,
    exceptionsSet: c.exceptionsSet,
    exceptionsCleared: c.exceptionsCleared,
    exceptionsAutoReleased: c.exceptionsReleased,
    eventsByTrigger: base.byTrigger,
  };
}

module.exports = {
  MAX_CHECK_TEXT,
  MAX_EXCEPTIONS,
  typeLabel,
  typeCounts,
  addTypeCounts,
  sortedTypes,
  severityOf,
  normalizeCheckText,
  checkTextResult,
  checkTextAuditSummary,
  exceptionsView,
  auditSummaryView,
  attachmentListItem,
};
