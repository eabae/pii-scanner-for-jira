/**
 * Rovo 액션 입력값 검사
 * 에이전트(LLM)가 넘기는 값은 사용자가 쓴 문장에서 온다 → JQL·REST 경로에 넣기 전에 형식을 확인한다.
 */

// Jira 프로젝트 키: 대문자로 시작, 대문자·숫자·밑줄 (기본 규칙 [A-Z][A-Z0-9_]+)
const PROJECT_KEY_RE = /^[A-Z][A-Z0-9_]{0,254}$/;
const ISSUE_KEY_RE = /^[A-Z][A-Z0-9_]{0,254}-[1-9][0-9]*$/;
const NUMERIC_ID_RE = /^[1-9][0-9]{0,18}$/;

function asTrimmedString(value) {
  if (typeof value === 'number' && Number.isSafeInteger(value)) return String(value);
  return typeof value === 'string' ? value.trim() : null;
}

/** 유효한 프로젝트 키면 대문자로 돌려주고, 아니면 null */
function normalizeProjectKey(value) {
  const key = asTrimmedString(value)?.toUpperCase();
  return key && PROJECT_KEY_RE.test(key) ? key : null;
}

/** 이슈 키(ABC-123) 또는 숫자 이슈 ID, 아니면 null */
function normalizeIssueKey(value) {
  const key = asTrimmedString(value)?.toUpperCase();
  return key && (ISSUE_KEY_RE.test(key) || NUMERIC_ID_RE.test(key)) ? key : null;
}

/** 숫자 첨부파일 ID, 아니면 null */
function normalizeAttachmentId(value) {
  const id = asTrimmedString(value);
  return id && NUMERIC_ID_RE.test(id) ? id : null;
}

/**
 * 날짜 입력(ISO 8601 날짜·시각, 예: 2026-12-01 또는 2026-12-01T09:00:00Z) → ms.
 * 없으면 { ok:true, ms:null }, 형식이 틀리면 { ok:false }. 날짜만 오면 endOfDay면 그날 끝(UTC)으로.
 */
const DATE_RE = /^\d{4}-\d{2}-\d{2}(?:[T ]\d{2}:\d{2}(?::\d{2}(?:\.\d{1,3})?)?(?:Z|[+-]\d{2}:?\d{2})?)?$/;
function normalizeDateInput(value, { endOfDay = false } = {}) {
  if (value === undefined || value === null || value === '') return { ok: true, ms: null };
  const s = asTrimmedString(value);
  if (!s || !DATE_RE.test(s)) return { ok: false };
  const dateOnly = s.length === 10;
  const ms = Date.parse(dateOnly ? `${s}T00:00:00Z` : s);
  if (!Number.isFinite(ms)) return { ok: false };
  return { ok: true, ms: dateOnly && endOfDay ? ms + 24 * 60 * 60 * 1000 - 1 : ms };
}

/** 예외 유형 필터 */
function normalizeExceptionType(value) {
  const v = asTrimmedString(value)?.toLowerCase().replace(/[\s-]+/g, '_');
  return v === 'false_positive' || v === 'accepted_risk' ? v : null;
}

module.exports = { normalizeProjectKey, normalizeIssueKey, normalizeAttachmentId, normalizeDateInput, normalizeExceptionType };
