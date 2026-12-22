/**
 * 감사 로그 이벤트 — 순수 함수 (Forge API 없음, node:test로 테스트)
 *
 * 원칙 (결정 1): 탐지된 값은 원문이든 마스킹이든 넣지 않는다.
 * - 이벤트는 허용 목록(whitelist)에 있는 필드만 골라 새 객체로 만든다. 입력 객체를 펼쳐(...) 복사하지 않는다.
 * - 건수는 숫자로 바꾸고, 오류는 코드(영문 식별자 + HTTP 상태)만 남긴다. 예외 메시지 원문은 남기지 않는다.
 * - 커스텀 룰 이벤트에는 룰 이름·종류·위험도만 남기고 패턴(키워드·정규식)은 남기지 않는다.
 *   키워드 룰에는 사람 이름 같은 값이 들어갈 수 있기 때문이다.
 */

const { diffForAudit } = require('./reuploadDiff');

const EVENT_VERSION = 1;
const DAY_MS = 24 * 60 * 60 * 1000;
const DEFAULT_RETENTION_DAYS = 180;
/** 설정 변경 이벤트의 파티션. 프로젝트 키는 대문자로 시작하므로 겹치지 않는다. */
const SETTINGS_PARTITION = '_settings';
const APP_ACTOR = 'app/auto';

const TRIGGERS = ['manual', 'bulk', 'retry', 'detail', 'auto', 'agent', 'settings', 'delete', 'backfill', 'exception', 'demo', 'download'];
/** 스캔 대상: 첨부파일 또는 이슈 본문(요약·설명·댓글, text = 본문 전체), agent_text = Rovo 액션 check-text-for-pii로 검사한 텍스트(결정 25) */
const SOURCES = ['attachment', 'summary', 'description', 'comment', 'text', 'agent_text'];
/** 화면(리졸버 payload)에서 받을 수 있는 수동 스캔 트리거 */
const CLIENT_SCAN_TRIGGERS = ['manual', 'bulk', 'retry'];
const RESULTS = ['clean', 'findings', 'error', 'unscannable', 'unsupported', 'deleted', 'downloaded', 'changed', 'exception_set', 'exception_cleared', 'exception_released', 'demo_created', 'demo_removed'];
const SEVERITIES = ['high', 'medium', 'low'];
const SETTINGS_ACTIONS = ['settings.update', 'rule.add', 'rule.delete', 'rule.toggle'];
/** 첨부파일 작업: 삭제(결정 12·13), 일괄 다운로드(결정 35) */
const ATTACHMENT_ACTIONS = ['deleted', 'delete_failed', 'downloaded', 'download_denied'];
/** 예외(결정 17): set 지정, cleared 사용자가 해제, released 건수가 늘어 자동 해제 */
const EXCEPTION_ACTIONS = { set: 'exception_set', cleared: 'exception_cleared', released: 'exception_released' };
const EXCEPTION_TYPES = ['false_positive', 'accepted_risk'];
/** 데모 데이터(결정 27): created 데모 이슈 하나를 만듦, removed 데모 이슈 하나를 지움, remove_failed 지우지 못함 */
const DEMO_ACTIONS = { created: 'demo_created', removed: 'demo_removed', remove_failed: 'error' };

const MAX_FILE_NAME = 255;
const MAX_PATTERNS = 60;

const ACCOUNT_ID_RE = /^[A-Za-z0-9:_-]{1,128}$/;
const NUMERIC_ID_RE = /^[0-9]{1,19}$/;
const ISSUE_KEY_RE = /^[A-Z][A-Z0-9_]{0,254}-[1-9][0-9]*$/;
const PROJECT_KEY_RE = /^[A-Z][A-Z0-9_]{0,254}$/;
const PATTERN_ID_RE = /^[A-Za-z0-9:._-]{1,80}$/;

function count(n) {
  const v = Number(n);
  return Number.isFinite(v) && v > 0 ? Math.floor(v) : 0;
}

function str(value, max) {
  if (value === undefined || value === null) return null;
  const s = String(value).replace(/[\u0000-\u001f\u007f]/g, ' ').trim();
  return s ? s.slice(0, max) : null;
}

function oneOf(value, allowed, fallback) {
  return allowed.includes(value) ? value : fallback;
}

/** 계정 ID처럼 생긴 값만 사용자로 인정. 없으면 앱(자동). */
function normalizeActor(accountId) {
  return typeof accountId === 'string' && ACCOUNT_ID_RE.test(accountId) && accountId !== APP_ACTOR ? accountId : APP_ACTOR;
}

/**
 * 오류 문자열 → 코드만. 'download_failed (403)' → 'download_failed:403'.
 * 영문 식별자로 시작하지 않는 메시지(예외 원문)는 'exception'으로 바꾼다.
 */
function toErrorCode(error) {
  if (!error) return null;
  const s = String(error);
  // 소문자 식별자(snake_case)로 시작해야 코드로 본다. 'Cannot read …' 같은 예외 원문은 버린다.
  const code = /^[a-z][a-z0-9_]{0,59}(?=$|[\s:(])/.exec(s)?.[0] || 'exception';
  const http = /\((\d{3})\)/.exec(s)?.[1];
  return http ? `${code}:${http}` : code;
}

/** byPattern { id: { name, count } } → [{ id, name, count }] (건수 큰 순). 그 밖의 필드는 버린다. */
function toPatternCounts(byPattern) {
  if (!byPattern || typeof byPattern !== 'object') return [];
  return Object.entries(byPattern)
    .filter(([id]) => PATTERN_ID_RE.test(id))
    .map(([id, p]) => ({ id, name: str(p && p.name, 80) || id, count: count(p && p.count) }))
    .filter((p) => p.count > 0)
    .sort((a, b) => b.count - a.count || a.id.localeCompare(b.id))
    .slice(0, MAX_PATTERNS);
}

function toSeverityCounts(bySeverity) {
  const out = {};
  for (const s of SEVERITIES) out[s] = count(bySeverity && bySeverity[s]);
  return out;
}

function baseEvent(now, fields) {
  const ts = now instanceof Date ? now.getTime() : Number(now) || Date.now();
  return {
    v: EVENT_VERSION,
    timestamp: ts,
    at: new Date(ts).toISOString(),
    ...fields,
  };
}

/**
 * 스캔 결과 이벤트.
 * @param {object} p
 * @param {object} p.summary  toFileSummary() 결과 (status, totalFindings, bySeverity, byPattern, error, warning)
 * @param {string} p.projectKey
 * @param {string} [p.issueKey] @param {string} [p.issueId] @param {string} p.attachmentId @param {string} [p.fileName]
 * @param {string} [p.actor] accountId, 없으면 'app/auto'
 * @param {string} p.trigger TRIGGERS 중 하나
 */
function buildScanEvent({ summary, projectKey, issueKey, issueId, attachmentId, fileName, actor, trigger, source, commentId, now = Date.now() }) {
  const s = summary || {};
  const result = oneOf(s.status, RESULTS, 'error');
  const sev = toSeverityCounts(s.bySeverity);
  const patterns = result === 'findings' ? toPatternCounts(s.byPattern) : [];
  const src = oneOf(source, SOURCES, 'attachment');
  return baseEvent(now, {
    kind: 'scan',
    source: src,
    commentId: src === 'comment' && NUMERIC_ID_RE.test(String(commentId || '')) ? String(commentId) : null,
    projectKey: PROJECT_KEY_RE.test(projectKey || '') ? projectKey : null,
    issueKey: ISSUE_KEY_RE.test(issueKey || '') ? issueKey : null,
    issueId: NUMERIC_ID_RE.test(String(issueId || '')) ? String(issueId) : null,
    attachmentId: src === 'attachment' && NUMERIC_ID_RE.test(String(attachmentId || '')) ? String(attachmentId) : null,
    fileName: src === 'attachment' ? str(fileName || s.fileName, MAX_FILE_NAME) : null,
    actor: normalizeActor(actor),
    trigger: oneOf(trigger, TRIGGERS, 'manual'),
    result,
    partial: Boolean(s.warning) && (result === 'clean' || result === 'findings'),
    total: result === 'findings' ? count(s.totalFindings) : 0,
    high: result === 'findings' ? sev.high : 0,
    medium: result === 'findings' ? sev.medium : 0,
    low: result === 'findings' ? sev.low : 0,
    patterns,
    errorCode: result === 'error' || result === 'unscannable' ? toErrorCode(s.error) || 'unknown' : null,
    warning: /^(?:image_pages|archive_skipped):\d+\/\d+$/.test(s.warning || '') ? s.warning : null,
    // 같은 이름 재업로드: 직전 파일 대비 유형별 증감(건수만, 결정 19)
    diff: src === 'attachment' ? diffForAudit(s.diff) : null,
  });
}

/**
 * 첨부파일 작업 이벤트 (삭제·일괄 다운로드). deleteAttachments·recordBulkDownload 리졸버가 쓴다.
 * action: 'deleted' → result 'deleted'
 *         'delete_failed' → result 'error' + errorCode (예: delete_forbidden, delete_failed:500). 메시지 원문은 남기지 않는다.
 *         'downloaded' → result 'downloaded', trigger 'download', fileCount = 같은 일괄 다운로드의 파일 수 (결정 35), 단건은 1
 *         'download_denied' → result 'error', trigger 'download', errorCode (예: action_not_allowed, 결정 43)
 */
function buildAttachmentEvent({ action, projectKey, issueKey, issueId, attachmentId, fileName, actor, error, fileCount, now = Date.now() }) {
  const a = oneOf(action, ATTACHMENT_ACTIONS, null);
  if (!a) throw new Error(`unknown_attachment_action: ${String(action).slice(0, 40)}`);
  return baseEvent(now, {
    kind: 'attachment',
    projectKey: PROJECT_KEY_RE.test(projectKey || '') ? projectKey : null,
    issueKey: ISSUE_KEY_RE.test(issueKey || '') ? issueKey : null,
    issueId: NUMERIC_ID_RE.test(String(issueId || '')) ? String(issueId) : null,
    attachmentId: NUMERIC_ID_RE.test(String(attachmentId || '')) ? String(attachmentId) : null,
    fileName: str(fileName, MAX_FILE_NAME),
    actor: normalizeActor(actor),
    trigger: a === 'downloaded' || a === 'download_denied' ? 'download' : 'delete',
    result: a === 'deleted' ? 'deleted' : a === 'downloaded' ? 'downloaded' : 'error',
    action: a,
    fileCount: a === 'downloaded' || a === 'download_denied' ? Math.min(count(fileCount), 1000) || 1 : null,
    partial: false,
    total: 0, high: 0, medium: 0, low: 0,
    patterns: [],
    errorCode: a === 'delete_failed' ? toErrorCode(error) || 'delete_failed' : a === 'download_denied' ? toErrorCode(error) || 'action_not_allowed' : null,
    warning: null,
  });
}

/**
 * 예외 지정·해제 이벤트 (결정 17). 사유는 남기지 않는다(자유 텍스트라 개인정보가 섞일 수 있다). 유형과 건수만.
 * kind: 'attachment' | 'text'. total: 지정할 때(또는 자동 해제할 때 새로 센) 탐지 건수.
 */
function buildExceptionEvent({ action, exceptionType, kind, projectKey, issueKey, issueId, attachmentId, fileName, actor, total, previousTotal, now = Date.now() }) {
  const result = EXCEPTION_ACTIONS[action];
  if (!result) throw new Error(`unknown_exception_action: ${String(action).slice(0, 40)}`);
  const isFile = kind !== 'text';
  return baseEvent(now, {
    kind: 'exception',
    source: isFile ? 'attachment' : 'text',
    commentId: null,
    projectKey: PROJECT_KEY_RE.test(projectKey || '') ? projectKey : null,
    issueKey: ISSUE_KEY_RE.test(issueKey || '') ? issueKey : null,
    issueId: NUMERIC_ID_RE.test(String(issueId || '')) ? String(issueId) : null,
    attachmentId: isFile && NUMERIC_ID_RE.test(String(attachmentId || '')) ? String(attachmentId) : null,
    fileName: isFile ? str(fileName, MAX_FILE_NAME) : null,
    actor: normalizeActor(actor),
    trigger: 'exception',
    result,
    action,
    exceptionType: oneOf(exceptionType, EXCEPTION_TYPES, null),
    partial: false,
    total: count(total),
    previousTotal: action === 'released' ? count(previousTotal) : null,
    high: 0, medium: 0, low: 0,
    patterns: [],
    errorCode: null,
    warning: null,
  });
}

/**
 * 데모 데이터 이벤트 (결정 27). 이슈 하나에 한 건. 가짜 값도 남기지 않는다: 이슈 키와 붙인 샘플 파일 수(files)만.
 */
function buildDemoEvent({ action, projectKey, issueKey, issueId, actor, files, error, now = Date.now() }) {
  const result = DEMO_ACTIONS[action];
  if (!result) throw new Error(`unknown_demo_action: ${String(action).slice(0, 40)}`);
  return baseEvent(now, {
    kind: 'demo',
    source: null,
    commentId: null,
    projectKey: PROJECT_KEY_RE.test(projectKey || '') ? projectKey : null,
    issueKey: ISSUE_KEY_RE.test(issueKey || '') ? issueKey : null,
    issueId: NUMERIC_ID_RE.test(String(issueId || '')) ? String(issueId) : null,
    attachmentId: null,
    fileName: null,
    actor: normalizeActor(actor),
    trigger: 'demo',
    result,
    action,
    partial: false,
    total: action === 'created' ? count(files) : 0,
    high: 0, medium: 0, low: 0,
    patterns: [],
    errorCode: action === 'remove_failed' ? toErrorCode(error) || 'demo_remove_failed' : null,
    warning: null,
  });
}

/**
 * 설정 변경 이벤트 (전역, 파티션 '_settings').
 * details는 action별 허용 필드만 남긴다. 커스텀 룰 패턴은 남기지 않는다.
 */
function buildSettingsEvent({ action, actor, details = {}, now = Date.now() }) {
  const a = oneOf(action, SETTINGS_ACTIONS, null);
  if (!a) throw new Error(`unknown_settings_action: ${String(action).slice(0, 40)}`);
  const d = details || {};
  let safe;
  if (a === 'settings.update') {
    const ids = (list) => (Array.isArray(list) ? list.filter((x) => PATTERN_ID_RE.test(String(x))).map(String).slice(0, 100) : []);
    safe = {
      activePacks: ids(d.activePacks),
      disabledPatterns: ids(d.disabledPatterns),
      commentOnFindings: d.commentOnFindings !== false,
      commentLanguage: d.commentLanguage === 'ko' ? 'ko' : 'en',
      textSources: {
        summary: (d.scanTargets || d.textSources)?.summary !== false,
        description: (d.scanTargets || d.textSources)?.description !== false,
        comments: (d.scanTargets || d.textSources)?.comments !== false,
      },
      // 스캔 대상 4가지 (이전 설정이면 textSources에서 옮기고 첨부파일은 켜짐)
      scanTargets: {
        comments: (d.scanTargets || d.textSources)?.comments !== false,
        summary: (d.scanTargets || d.textSources)?.summary !== false,
        description: (d.scanTargets || d.textSources)?.description !== false,
        attachments: d.scanTargets?.attachments !== false,
      },
      // 앱 안 다운로드·삭제 허용 그룹 (결정 43): 그룹 ID·이름만
      fileActionGroups: (Array.isArray(d.fileActionGroups) ? d.fileActionGroups : [])
        .filter((g) => g && /^[A-Za-z0-9:-]{1,64}$/.test(String(g.groupId || '')))
        .slice(0, 20)
        .map((g) => ({ groupId: String(g.groupId), name: str(g.name, 255) || String(g.groupId) })),
    };
  } else {
    safe = {
      ruleId: PATTERN_ID_RE.test(String(d.ruleId || '')) ? String(d.ruleId) : null,
      ruleName: str(d.ruleName, 50),
      ruleType: oneOf(d.ruleType, ['regex', 'keyword'], null),
      severity: oneOf(d.severity, SEVERITIES, null),
    };
    if (a === 'rule.toggle') safe.enabled = Boolean(d.enabled);
  }
  return baseEvent(now, {
    kind: 'settings',
    projectKey: SETTINGS_PARTITION,
    actor: normalizeActor(actor),
    trigger: 'settings',
    result: 'changed',
    action: a,
    details: safe,
  });
}

/** 저장소 키: 시간순 + 무작위. Forge 키 규칙 [a-zA-Z0-9:._-] */
function eventKey(event, rand = Math.random) {
  const r = Math.floor(rand() * 36 ** 8).toString(36).padStart(8, '0');
  return `ev-${String(event.timestamp).padStart(14, '0')}-${r}`;
}

// ─── 저장 모양 (KVS 커스텀 엔티티) ───
//
// Forge 커스텀 엔티티 제약 (결정 16):
// - 속성 값에 null을 넣을 수 없다. 선언하지 않은 필드도 마찬가지다("Value for attribute X cannot be null", 3.43.0).
// - integer 속성은 32비트다. ms 시각(1.7e12)은 들어가지 않는다("Data type for range attribute timestamp is defined as integer", 3.43.0).
// - 3.44.0: null을 빼고 선언하지 않은 필드(중첩 객체·배열 포함)를 그대로 넣었더니
//   "Request cannot be processed due to one or more semantic errors"로 모두 거절됐다.
//   → 저장 값은 매니페스트에 **선언한 타입 속성만** 담는다. 필터·인덱스에 쓰지 않는 나머지 필드는
//     JSON 문자열 하나(payload, string)로 넣는다. 모든 인덱스 속성(projectKey, ts, timestamp)을 항상 채운다.
//   - ts: 15자리 0채움 ms 문자열 (새 인덱스 by-project-ts·by-ts의 범위 속성. 문자열 순서 = 시간 순서)
//   - timestamp: 초 단위 integer (32비트, 2038-01-19까지). 이전 인덱스 by-project-time·by-time이 비어 있는 속성 때문에
//     거절하지 않도록 채우는 값이다. 조회에는 쓰지 않는다.

/** 매니페스트 app.storage.entities 'audit-event'에 선언한 속성 = 저장 값에 들어가는 키 전부 (tests/audit.test.js가 매니페스트와 대조) */
const AUDIT_ATTRIBUTES = {
  projectKey: 'string',
  ts: 'string',
  timestamp: 'integer',
  kind: 'string',
  result: 'string',
  trigger: 'string',
  actor: 'string',
  partial: 'boolean',
  payload: 'string',
};
/** 인덱스(partition·range)에 쓰이는 속성 — 저장 값에 항상 있어야 한다 */
const INDEX_ATTRIBUTES = ['projectKey', 'ts', 'timestamp'];
const TOP_LEVEL_FIELDS = ['projectKey', 'kind', 'result', 'trigger', 'actor', 'partial'];
const INT32_MAX = 2 ** 31 - 1;
const MAX_PAYLOAD = 200 * 1024; // 엔티티 값 한도 240KiB 안쪽
const TS_DIGITS = 15;

/** ms → 범위 인덱스용 문자열 '001765000000000' */
function tsString(ms) {
  const n = Math.max(0, Math.floor(Number(ms) || 0));
  return String(Math.min(n, 10 ** TS_DIGITS - 1)).padStart(TS_DIGITS, '0');
}

function dropEmpty(value) {
  if (Array.isArray(value)) return value.filter((v) => v !== null && v !== undefined).map(dropEmpty);
  if (value && typeof value === 'object') {
    const out = {};
    for (const [k, v] of Object.entries(value)) {
      if (v === null || v === undefined || (typeof v === 'string' && !v.trim())) continue;
      out[k] = dropEmpty(v);
    }
    return out;
  }
  return value;
}

/** build*Event 결과 → KVS에 넣을 값 (선언한 속성만) */
function toStoredEvent(event) {
  const e = event || {};
  const ms = Math.max(0, Math.floor(Number(e.timestamp) || 0));
  const rest = {};
  for (const [k, v] of Object.entries(e)) if (k !== 'timestamp' && !TOP_LEVEL_FIELDS.includes(k)) rest[k] = v;
  return {
    projectKey: e.projectKey,
    ts: tsString(ms),
    timestamp: Math.min(Math.floor(ms / 1000), INT32_MAX),
    kind: e.kind,
    result: e.result,
    trigger: e.trigger,
    actor: e.actor,
    partial: Boolean(e.partial),
    payload: JSON.stringify(dropEmpty(rest)),
  };
}

const NULLABLE_FIELDS = ['source', 'commentId', 'projectKey', 'issueKey', 'issueId', 'attachmentId', 'fileName', 'errorCode', 'warning', 'action', 'exceptionType', 'previousTotal', 'diff', 'fileCount'];

/** KVS 값 → 화면용 이벤트 (timestamp ms 복원, 빠진 필드는 null) */
function fromStoredEvent(value) {
  const v = value || {};
  let rest = {};
  if (typeof v.payload === 'string') {
    try { rest = JSON.parse(v.payload) || {}; } catch { rest = {}; }
  } else {
    rest = { ...v }; // payload가 없던 모양(저장된 적은 없지만 읽기만 허용)
  }
  const timestamp = v.ts !== undefined ? Number(v.ts) : Number(v.timestamp) || 0;
  const out = { ...rest };
  for (const f of TOP_LEVEL_FIELDS) if (v[f] !== undefined) out[f] = v[f];
  out.timestamp = timestamp;
  out.at = rest.at || new Date(timestamp).toISOString();
  delete out.ts;
  delete out.payload;
  for (const f of NULLABLE_FIELDS) if (out[f] === undefined) out[f] = null;
  if (out.kind === 'scan' || out.kind === 'attachment' || out.kind === 'exception' || out.kind === 'demo') {
    if (!Array.isArray(out.patterns)) out.patterns = [];
    for (const f of ['total', 'high', 'medium', 'low']) out[f] = Number(out[f]) || 0;
    out.partial = Boolean(out.partial);
  }
  return out;
}

/**
 * 저장 전 검사: 커스텀 엔티티 제약을 어기면 이유 목록(빈 배열이면 통과). put()과 테스트가 같은 규칙을 쓴다.
 * - 선언하지 않은 속성 금지, 선언 타입 일치(integer는 32비트), 문자열은 비어 있으면 안 됨, null 금지
 * - 인덱스 속성은 항상 있어야 함, 값 크기 한도
 */
function storedEventProblems(stored) {
  const problems = [];
  const s = stored && typeof stored === 'object' ? stored : {};
  for (const [name, v] of Object.entries(s)) {
    const type = AUDIT_ATTRIBUTES[name];
    if (!type) { problems.push(`${name} is not a declared attribute`); continue; }
    if (v === null || v === undefined) { problems.push(`${name} is null`); continue; }
    if (type === 'string' && (typeof v !== 'string' || !v.trim())) problems.push(`${name} must be a non-empty string`);
    if (type === 'boolean' && typeof v !== 'boolean') problems.push(`${name} must be boolean`);
    if (type === 'integer' && !(Number.isInteger(v) && v >= -(2 ** 31) && v <= INT32_MAX)) problems.push(`${name} must be a 32-bit integer`);
  }
  for (const name of INDEX_ATTRIBUTES) if (s[name] === undefined || s[name] === null) problems.push(`${name} (index attribute) is missing`);
  if (typeof s.payload === 'string' && s.payload.length > MAX_PAYLOAD) problems.push('payload is too large');
  return problems;
}

/** 실패 로그용: 저장 값의 모양만 (키: 타입·길이). 값은 남기지 않는다. */
function storedEventShape(stored) {
  return Object.entries(stored || {}).map(([k, v]) => {
    const t = v === null ? 'null' : Array.isArray(v) ? 'array' : typeof v;
    const len = typeof v === 'string' ? `(${v.length})` : t === 'number' ? `(${Number.isInteger(v) ? 'int' : 'float'}${Math.abs(v) > INT32_MAX ? ',>int32' : ''})` : '';
    return `${k}:${t}${len}`;
  }).join(' ');
}

// ─── 보관 기간 ───

function retentionDays(value) {
  const n = Number(value);
  return Number.isInteger(n) && n >= 1 && n <= 3650 ? n : DEFAULT_RETENTION_DAYS;
}

/** 이 시각(ms)보다 오래된 이벤트는 지운다 */
function retentionCutoff(now = Date.now(), days = DEFAULT_RETENTION_DAYS) {
  return Number(now) - retentionDays(days) * DAY_MS;
}

function isExpired(event, now = Date.now(), days = DEFAULT_RETENTION_DAYS) {
  return Number(event && event.timestamp) < retentionCutoff(now, days);
}

// ─── 접근 권한 ───

/**
 * /rest/api/3/mypermissions?projectKey=X&permissions=BROWSE_PROJECTS,ADMINISTER_PROJECTS,ADMINISTER 응답으로 판단.
 * 프로젝트를 볼 수 있고(BROWSE_PROJECTS) + (Jira 관리자 ADMINISTER 또는 프로젝트 관리자 ADMINISTER_PROJECTS).
 */
function canViewProjectAudit(permissions) {
  const has = (k) => Boolean(permissions && permissions[k] && permissions[k].havePermission);
  return has('BROWSE_PROJECTS') && (has('ADMINISTER') || has('ADMINISTER_PROJECTS'));
}

// ─── 조회 필터 ───

const FILTER_RESULTS = ['clean', 'findings', 'error', 'unscannable', 'partial', 'deleted', 'downloaded', 'exception_set', 'exception_cleared', 'exception_released', 'demo_created', 'demo_removed'];

/** 화면에서 받은 필터를 검사해 정리. 잘못된 값은 버린다. */
function normalizeQuery(input = {}, now = Date.now()) {
  const q = input || {};
  const toMs = (v) => {
    if (v === undefined || v === null || v === '') return null;
    const n = typeof v === 'number' ? v : Date.parse(v);
    return Number.isFinite(n) ? n : null;
  };
  let from = toMs(q.from);
  let to = toMs(q.to);
  if (from === null) from = 0;
  if (to === null) to = Number(now) + DAY_MS;
  if (from > to) [from, to] = [to, from];
  const actor = typeof q.actor === 'string' && (q.actor === APP_ACTOR || ACCOUNT_ID_RE.test(q.actor)) ? q.actor : null;
  return {
    from,
    to,
    result: oneOf(q.result, FILTER_RESULTS, null),
    trigger: oneOf(q.trigger, TRIGGERS, null),
    actor,
    cursor: typeof q.cursor === 'string' && q.cursor.length < 2000 ? q.cursor : null,
  };
}

module.exports = {
  EVENT_VERSION,
  DEFAULT_RETENTION_DAYS,
  SETTINGS_PARTITION,
  APP_ACTOR,
  TRIGGERS,
  SOURCES,
  CLIENT_SCAN_TRIGGERS,
  FILTER_RESULTS,
  SETTINGS_ACTIONS,
  buildScanEvent,
  buildAttachmentEvent,
  buildSettingsEvent,
  buildExceptionEvent,
  buildDemoEvent,
  eventKey,
  toErrorCode,
  toPatternCounts,
  normalizeActor,
  retentionDays,
  retentionCutoff,
  isExpired,
  canViewProjectAudit,
  normalizeQuery,
  AUDIT_ATTRIBUTES,
  INDEX_ATTRIBUTES,
  storedEventShape,
  tsString,
  toStoredEvent,
  fromStoredEvent,
  storedEventProblems,
};
