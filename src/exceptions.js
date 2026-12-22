/**
 * 예외 처리 (오탐·허용) — 순수 함수 (Forge API 없음, node:test로 테스트). 결정 17.
 *
 * - 첨부파일 하나 또는 이슈 본문(요약·설명·댓글 전체)을 '오탐(false_positive)' 또는 '허용(accepted_risk)'으로 표시한다.
 * - 저장 위치: 이슈 속성 'pii-scan-exceptions' (스캔 결과 속성과 따로 둔다 → 다시 스캔해도 덮어쓰지 않는다).
 * - 저장하는 것: 유형, 사유(짧은 텍스트), 지정자 accountId, 지정 시각, 지정할 때의 탐지 건수(자동 해제 판단용).
 *   탐지 값은 원문이든 마스킹이든 넣지 않는다(결정 1). 사유에도 개인정보를 쓰지 않도록 화면에서 안내하고,
 *   서버가 사유를 스캔해 탐지가 있으면 거절한다(reason_has_pii).
 * - 다시 스캔해 건수가 지정할 때보다 늘면 예외를 자동 해제한다(보수적으로).
 */

const EXCEPTION_PROP_KEY = 'pii-scan-exceptions';
const EXCEPTION_TYPES = ['false_positive', 'accepted_risk'];
const EXCEPTION_KINDS = ['attachment', 'text'];
const MAX_REASON = 200;
const MAX_ATTACHMENT_EXCEPTIONS = 300; // 이슈 속성 32KB 안에 들어가도록

const ACCOUNT_ID_RE = /^[A-Za-z0-9:_-]{1,128}$/;
const NUMERIC_ID_RE = /^[0-9]{1,19}$/;

function count(n) {
  const v = Number(n);
  return Number.isFinite(v) && v > 0 ? Math.floor(v) : 0;
}

/** 사유 정리: 제어 문자 제거, 공백 하나로, 앞뒤 공백 제거 */
function cleanReason(value) {
  if (typeof value !== 'string') return '';
  return value.replace(/[\u0000-\u001f\u007f]/g, ' ').replace(/\s+/g, ' ').trim();
}

/**
 * 화면 입력 검사.
 * 반환: { ok:true, kind, attachmentId, type, reason } | { ok:false, code }
 */
function normalizeExceptionInput(payload) {
  const p = payload || {};
  const kind = EXCEPTION_KINDS.includes(p.target) ? p.target : (p.attachmentId !== undefined && p.attachmentId !== null ? 'attachment' : 'text');
  const attachmentId = kind === 'attachment' ? String(p.attachmentId ?? '') : null;
  if (kind === 'attachment' && !NUMERIC_ID_RE.test(attachmentId)) return { ok: false, code: 'invalid_target' };
  return { ok: true, kind, attachmentId };
}

function normalizeExceptionMark(payload) {
  const base = normalizeExceptionInput(payload);
  if (!base.ok) return base;
  const type = EXCEPTION_TYPES.includes(payload?.type) ? payload.type : null;
  if (!type) return { ok: false, code: 'invalid_exception_type' };
  const reason = cleanReason(payload?.reason);
  if (!reason) return { ok: false, code: 'reason_required' };
  if (reason.length > MAX_REASON) return { ok: false, code: 'reason_too_long' };
  return { ...base, type, reason };
}

/** 저장된 예외 하나 → 허용 필드만 */
function cleanRecord(r) {
  if (!r || typeof r !== 'object' || !EXCEPTION_TYPES.includes(r.type)) return null;
  const reason = cleanReason(r.reason).slice(0, MAX_REASON);
  if (!reason) return null;
  return {
    type: r.type,
    reason,
    by: typeof r.by === 'string' && ACCOUNT_ID_RE.test(r.by) ? r.by : null,
    at: typeof r.at === 'string' && !Number.isNaN(Date.parse(r.at)) ? new Date(r.at).toISOString() : null,
    total: count(r.total),
  };
}

/** 속성 값 → { v, attachments: { id: record }, text: record|null } */
function normalizeExceptions(value) {
  const v = value && typeof value === 'object' ? value : {};
  const attachments = {};
  for (const [id, r] of Object.entries(v.attachments || {})) {
    if (!NUMERIC_ID_RE.test(id)) continue;
    const rec = cleanRecord(r);
    if (rec) attachments[id] = rec;
  }
  return { v: 1, attachments, text: cleanRecord(v.text) };
}

function getException(store, kind, attachmentId) {
  const s = normalizeExceptions(store);
  return kind === 'text' ? s.text : s.attachments[String(attachmentId)] || null;
}

/** 예외 지정 → 새 저장 값 (입력 객체는 바꾸지 않는다) */
function setException(store, { kind, attachmentId, type, reason, by, at, total }) {
  const s = normalizeExceptions(store);
  const rec = cleanRecord({ type, reason, by, at, total });
  if (!rec) throw new Error('invalid_exception');
  if (kind === 'text') s.text = rec;
  else {
    if (!s.attachments[String(attachmentId)] && Object.keys(s.attachments).length >= MAX_ATTACHMENT_EXCEPTIONS) throw new Error('too_many_exceptions');
    s.attachments[String(attachmentId)] = rec;
  }
  return s;
}

/** 예외 해제 → { store, removed } (없으면 removed=null) */
function clearException(store, kind, attachmentId) {
  const s = normalizeExceptions(store);
  let removed = null;
  if (kind === 'text') {
    removed = s.text;
    s.text = null;
  } else {
    removed = s.attachments[String(attachmentId)] || null;
    delete s.attachments[String(attachmentId)];
  }
  return { store: s, removed };
}

/** 지운 첨부파일의 예외를 뺀다 → { store, removedIds } */
function dropAttachments(store, attachmentIds) {
  const s = normalizeExceptions(store);
  const removedIds = [];
  for (const id of (attachmentIds || []).map(String)) {
    if (s.attachments[id]) { delete s.attachments[id]; removedIds.push(id); }
  }
  return { store: s, removedIds };
}

function isEmpty(store) {
  const s = normalizeExceptions(store);
  return !s.text && Object.keys(s.attachments).length === 0;
}

/**
 * 다시 스캔한 결과로 예외를 자동 해제할지: 탐지 건수가 지정할 때보다 늘면 해제한다.
 * 같거나 줄면(또는 안전·오류) 유지한다.
 */
function shouldAutoRelease(record, { status, total }) {
  if (!record) return false;
  return status === 'findings' && count(total) > count(record.total);
}

/** 집계·화면용 (지정자 accountId 포함, 값 없음) */
function exceptionView(record) {
  const r = cleanRecord(record);
  return r ? { type: r.type, reason: r.reason, by: r.by, at: r.at, total: r.total } : null;
}

/**
 * 예외를 지정·해제할 수 있는지 (첨부파일 삭제와 같은 방식: Jira 권한을 따른다).
 * permissions: /rest/api/3/mypermissions?issueId=…&permissions=… 응답의 permissions
 * - 첨부파일: 모든 첨부파일 삭제(DELETE_ALL_ATTACHMENTS), 또는 자기가 올린 파일이면 DELETE_OWN_ATTACHMENTS
 * - 이슈 본문: 이슈 편집(EDIT_ISSUES)
 * - 어느 쪽이든 프로젝트 관리자(ADMINISTER_PROJECTS)·Jira 관리자(ADMINISTER)는 된다.
 * 이슈를 볼 수 있는지(BROWSE_PROJECTS)는 항상 필요하다.
 */
function canManageException(permissions, kind, { ownAttachment = false } = {}) {
  const has = (k) => Boolean(permissions && permissions[k] && permissions[k].havePermission);
  if (!has('BROWSE_PROJECTS')) return false;
  if (has('ADMINISTER') || has('ADMINISTER_PROJECTS')) return true;
  if (kind === 'text') return has('EDIT_ISSUES');
  return has('DELETE_ALL_ATTACHMENTS') || (ownAttachment && has('DELETE_OWN_ATTACHMENTS'));
}

const EXCEPTION_PERMISSIONS = 'BROWSE_PROJECTS,EDIT_ISSUES,DELETE_ALL_ATTACHMENTS,DELETE_OWN_ATTACHMENTS,ADMINISTER_PROJECTS,ADMINISTER';

module.exports = {
  EXCEPTION_PROP_KEY,
  EXCEPTION_TYPES,
  EXCEPTION_PERMISSIONS,
  MAX_REASON,
  MAX_ATTACHMENT_EXCEPTIONS,
  cleanReason,
  normalizeExceptionInput,
  normalizeExceptionMark,
  normalizeExceptions,
  getException,
  setException,
  clearException,
  dropAttachments,
  isEmpty,
  shouldAutoRelease,
  exceptionView,
  canManageException,
};
