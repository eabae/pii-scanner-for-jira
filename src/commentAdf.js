/**
 * 이슈 본문 알림 댓글 — ADF(Atlassian Document Format) 생성, 순수 함수 (결정 29)
 *
 * 원칙 (결정 1): 탐지 값은 원문·마스킹 모두 넣지 않는다. 위치·유형·건수·위험도만.
 *
 * 모양 (ADF 규칙: table은 최상위 블록 노드라 panel 안에 넣을 수 없다. panel 안에는 paragraph·heading·목록만 된다)
 *   [warning panel] **[PII detected] PII Scanner: 2 possible personal data items found**
 *                   Detected values are not shown or stored.
 *   [table]         Location | Type | Count | Risk(status 노드)   ← 위험도 높은 순
 *   [paragraph]     할 일 + Jira 변경 이력 주의
 *   [paragraph]     이슈 패널에서 자세히 보기 · 오탐이면 예외 지정
 * 해결(다시 검사해 0건): 같은 댓글을 success panel로 고쳐 쓴다.
 * 첫 줄은 언제나 앱 표식([PII detected] / [개인정보 탐지])으로 시작한다 → adfToText 결과로 앱 댓글을 알아본다.
 */

const { strings, patternName, startsWithAppMarker, APP_COMMENT_MARKERS } = require('./commentText');
const { textGroups, textSummaryForAggregate, adfToText } = require('./issueText');
const { normalizeScanTargets } = require('./scanTargets');
const { listPatterns } = require('./patterns');

const COMMENT_PROP_KEY = 'pii-scan-comment';
const SEVERITY_RANK = { high: 0, medium: 1, low: 2 };
const SEVERITY_COLOR = { high: 'red', medium: 'yellow', low: 'neutral' };
const LOCATION_ORDER = { summary: 0, description: 1, comments: 2 };
const MAX_ROWS = 40;

let builtInSeverity = null;
/** 저장된 결과에 위험도가 없으면(이전 스캔) 기본 패턴 정의에서 찾는다. 커스텀 룰 기본값은 medium. */
function severityOf(patternId, stored) {
  if (Object.prototype.hasOwnProperty.call(SEVERITY_RANK, stored)) return stored;
  if (!builtInSeverity) builtInSeverity = Object.fromEntries(listPatterns().map((p) => [p.id, p.severity]));
  const s = builtInSeverity[patternId];
  return Object.prototype.hasOwnProperty.call(SEVERITY_RANK, s) ? s : 'medium';
}

function count(n) {
  const v = Number(n);
  return Number.isFinite(v) && v > 0 ? Math.floor(v) : 0;
}

/**
 * pii-scan-text → 댓글 상태.
 * 'warning'(켠 소스에 탐지) | 'resolved'(켠 소스 모두 깨끗) | null(오류·스캔 안 됨·대상 모두 꺼짐 → 댓글을 건드리지 않음)
 * 끈 소스의 이전 결과는 세지 않는다(집계·JQL과 같은 기준, 결정 15).
 */
function commentState(text, targets) {
  const agg = textSummaryForAggregate(text, targets);
  if (!agg) return null;
  if (agg.status === 'findings') return 'warning';
  if (agg.status === 'clean') return 'resolved';
  return null;
}

/**
 * 표의 행: [{ location, label, patternId, name, count, severity }] — 위험도 높은 순 → 건수 많은 순 → 위치 → 이름.
 * 켠 소스의 소계(groups)만 쓴다. 값은 들어갈 자리가 없다(소계에는 건수만 있다).
 */
function commentRows(text, targets, lang) {
  const s = strings(lang);
  const on = normalizeScanTargets(targets || {});
  const groups = textGroups(text);
  const rows = [];
  for (const loc of ['summary', 'description', 'comments']) {
    const g = groups[loc];
    if (!on[loc] || !g || !g.byPattern) continue;
    const n = count(g.withFindings);
    const label = loc === 'comments' ? (n > 1 ? s.comments(n) : s.source.comment) : s.source[loc];
    for (const [id, p] of Object.entries(g.byPattern)) {
      const c = count(p && p.count);
      if (!c) continue;
      rows.push({ location: loc, label, patternId: id, name: patternName(id, p.name, lang), count: c, severity: severityOf(id, p.severity) });
    }
  }
  return rows.sort((a, b) => SEVERITY_RANK[a.severity] - SEVERITY_RANK[b.severity]
    || b.count - a.count
    || LOCATION_ORDER[a.location] - LOCATION_ORDER[b.location]
    || a.name.localeCompare(b.name));
}

// ─── ADF 노드 ───

const text = (t, marks) => ({ type: 'text', text: String(t), ...(marks ? { marks } : {}) });
const para = (...content) => ({ type: 'paragraph', content });
const bold = (t) => text(t, [{ type: 'strong' }]);
const cell = (type, ...content) => ({ type, content: [para(...content)] });
const status = (sev, lang) => ({ type: 'status', attrs: { text: strings(lang).severity[sev], color: SEVERITY_COLOR[sev] } });

/** 탐지 상태 댓글 본문 (warning 패널 + 표 + 안내) */
function buildFindingsAdf(rows, lang) {
  const s = strings(lang);
  const total = rows.reduce((n, r) => n + r.count, 0);
  const shown = rows.slice(0, MAX_ROWS);
  const table = {
    type: 'table',
    attrs: { isNumberColumnEnabled: false },
    content: [
      { type: 'tableRow', content: ['location', 'type', 'count', 'severity'].map((k) => cell('tableHeader', bold(s.columns[k]))) },
      ...shown.map((r) => ({
        type: 'tableRow',
        content: [
          cell('tableCell', text(r.label)),
          cell('tableCell', text(r.name || r.patternId)),
          cell('tableCell', text(r.count)),
          cell('tableCell', status(r.severity, lang)),
        ],
      })),
    ],
  };
  const content = [
    { type: 'panel', attrs: { panelType: 'warning' }, content: [para(bold(`${s.marker} ${s.panelTitle(total)}`)), para(text(s.valuesNotStored))] },
    table,
  ];
  if (rows.length > shown.length) content.push(para(text(`+${rows.length - shown.length}`)));
  content.push(para(text(s.textAction)), para(text(s.panelHint)));
  return { type: 'doc', version: 1, content };
}

/** 해결 상태 댓글 본문 (success 패널) */
function buildResolvedAdf(lang) {
  const s = strings(lang);
  return {
    type: 'doc',
    version: 1,
    content: [
      { type: 'panel', attrs: { panelType: 'success' }, content: [para(bold(`${s.marker} ${s.resolvedTitle}`)), para(text(s.resolvedBody))] },
    ],
  };
}

/**
 * 같은 내용으로 다시 고쳐 쓰지 않기 위한 서명 (상태·언어·위치·유형·건수·위험도의 해시, 값 없음).
 */
function commentSignature(state, rows, lang) {
  const raw = [state, lang, ...(rows || []).map((r) => `${r.location}|${r.patternId}|${r.count}|${r.severity}|${r.label}`)].join('\n');
  let h = 0x811c9dc5;
  for (let i = 0; i < raw.length; i++) {
    h ^= raw.charCodeAt(i);
    h = Math.imul(h, 0x01000193) >>> 0;
  }
  return `${state}:${h.toString(16)}`;
}

/** 이슈 본문 스캔 + 설정 → 써야 할 댓글 { state, adf, sig } 또는 null(건드리지 않음) */
function planTextComment(text, targets, lang) {
  const state = commentState(text, targets);
  if (!state) return null;
  if (state === 'resolved') return { state, adf: buildResolvedAdf(lang), sig: commentSignature(state, [], lang) };
  const rows = commentRows(text, targets, lang);
  if (!rows.length) return null;
  return { state, adf: buildFindingsAdf(rows, lang), sig: commentSignature(state, rows, lang) };
}

/**
 * 이 앱의 "이슈 본문" 알림 댓글인지 (첨부파일 댓글은 아님). 댓글 텍스트(adfToText)로 판단한다.
 * - 새 모양: "<표식> PII Scanner: …" 또는 "<표식> ✅ PII Scanner: …"
 * - 이전 평문: "<표식> Possible personal data was found in the issue text." / "<표식> 이슈 본문에서 …"
 */
function isTextAlertText(body) {
  const t = String(body || '').trimStart();
  if (!startsWithAppMarker(t)) return false;
  const marker = APP_COMMENT_MARKERS.find((m) => t.startsWith(m));
  const rest = t.slice(marker.length).trimStart();
  if (/^(✅\s*)?PII Scanner:/.test(rest)) return true;
  return ['en', 'ko'].some((l) => rest.startsWith(strings(l).textHead));
}

/** 저장된 댓글 상태(pii-scan-comment) 정리: { id, state, sig } 또는 null */
function normalizeCommentRecord(v) {
  if (!v || typeof v !== 'object') return null;
  const id = String(v.id || '');
  if (!/^[0-9]{1,19}$/.test(id)) return null;
  return {
    id,
    state: ['warning', 'resolved'].includes(v.state) ? v.state : 'warning',
    sig: typeof v.sig === 'string' ? v.sig.slice(0, 40) : '',
  };
}

/**
 * 할 일 결정 (순수):
 * - plan 없음 → none
 * - warning: 저장된 댓글이 같은 서명이면 none, 있으면 update, 없으면 create(allowCreate일 때만)
 * - resolved: 경고 댓글이 있으면 update, 없거나 이미 해결이면 none (처음부터 깨끗한 이슈에는 댓글을 달지 않는다)
 */
function decideCommentAction(plan, record, { allowCreate = true } = {}) {
  if (!plan) return { action: 'none' };
  if (plan.state === 'resolved') {
    if (!record || record.state === 'resolved') return { action: 'none' };
    return { action: 'update', id: record.id };
  }
  if (record) {
    if (record.state === 'warning' && record.sig === plan.sig) return { action: 'none' };
    return { action: 'update', id: record.id };
  }
  return allowCreate ? { action: 'create' } : { action: 'none' };
}

/**
 * 저장된 댓글 기록이 없을 때(이 기능 전의 설치) 이 앱이 쓴 마지막 이슈 본문 알림 댓글을 이어받는다.
 * comments: Jira 댓글 목록(작성 순). 이 앱 계정(appAccountId)이 쓴 것만, 모르면 계정 유형 app인 것만.
 * 이어받은 댓글은 서명이 없어 다음 쓰기에서 새 모양(패널)으로 고쳐 쓴다.
 */
function adoptExistingComment(comments, appAccountId) {
  const list = Array.isArray(comments) ? comments : [];
  for (let i = list.length - 1; i >= 0; i--) {
    const c = list[i];
    if (!c || !/^[0-9]{1,19}$/.test(String(c.id || ''))) continue;
    const a = c.author || {};
    const ours = appAccountId ? a.accountId === appAccountId : a.accountType === 'app';
    if (ours && isTextAlertText(adfToText(c.body))) return { id: String(c.id), state: 'warning', sig: '' };
  }
  return null;
}

module.exports = {
  COMMENT_PROP_KEY,
  adoptExistingComment,
  SEVERITY_COLOR,
  MAX_ROWS,
  severityOf,
  commentState,
  commentRows,
  buildFindingsAdf,
  buildResolvedAdf,
  commentSignature,
  planTextComment,
  isTextAlertText,
  normalizeCommentRecord,
  decideCommentAction,
};
