/**
 * 첨부파일 삭제와 이슈 집계 재계산 — Jira 호출은 주입받아 테스트할 수 있게 둔다.
 *
 * - 삭제는 호출한 사용자 권한(asUser)으로 한다 → Jira의 "첨부파일 삭제" 권한이 그대로 적용된다.
 * - 삭제 후 파일별 속성(pii-scan-file-<id>)을 지우고 이슈 집계(pii-scan)를 다시 만든다(결정 3).
 * - 탐지 값은 다루지 않는다. 집계에는 건수만 들어간다(결정 1).
 */
const { normalizeIssueKey, normalizeAttachmentId } = require('./agentInput');
const { textSummaryForAggregate } = require('./issueText');
const { jqlTypeValue } = require('./commentText');
const { normalizeScanTargets, offTargets } = require('./scanTargets');
const { normalizeExceptions, exceptionView } = require('./exceptions');

const SCHEMA_VERSION = 6; // 3: 이슈 본문(text, textStatus, textTotal) 추가, 4: 스캔 대상(off, attachmentsOff), 5: 예외(exception, exceptionCount), 6: types는 패턴 ID(결정 23)
const FILE_PROP_PREFIX = 'pii-scan-file-';
const MAX_DELETE_PER_CALL = 10;
const DELETE_CONCURRENCY = 2;
const STATUS_RANK = { findings: 0, error: 1, unscannable: 2, clean: 3 };

/**
 * 파일별 요약과 이슈 본문 결과로 이슈 단위 집계(JQL 인덱싱 대상)를 계산.
 * text: pii-scan-text 값(없으면 null). 본문 탐지도 status/total/highCount/types에 합친다.
 * targets: 현재 스캔 대상(settings.scanTargets, 생략하면 모두 켜짐). 끈 대상의 결과는 files·text에 남기되
 *   status/total/highCount/types/textStatus/textTotal(= JQL)에는 넣지 않는다 (결정 15).
 * exceptions: pii-scan-exceptions 값(없으면 null). 예외(오탐·허용)로 표시한 파일·본문도 결과는 files·text에
 *   exception과 함께 남기되 집계·JQL에서는 뺀다 (결정 17). 센 결과 없이 예외만 남으면 status는 'excepted'.
 */
function aggregate(files, text = null, targets = null, exceptions = null) {
  const t = normalizeScanTargets(targets || {});
  const exc = normalizeExceptions(exceptions);
  const outFiles = {};
  let exceptionCount = 0;
  for (const [id, f] of Object.entries(files)) {
    const view = exc.attachments[id] ? exceptionView(exc.attachments[id]) : null;
    outFiles[id] = view ? { ...f, exception: view } : f;
    if (view) exceptionCount++;
  }
  const entries = Object.values(outFiles);
  let status = null;
  let total = 0;
  let highCount = 0;
  const types = new Set();
  if (t.attachments) {
    for (const f of entries) {
      if (f.exception) continue; // 예외: 집계·JQL에서 뺀다
      if (status === null || (STATUS_RANK[f.status] ?? 9) < (STATUS_RANK[status] ?? 9)) status = f.status;
      total += f.totalFindings || 0;
      highCount += f.bySeverity?.high || 0;
      for (const [pid, p] of Object.entries(f.byPattern || {})) types.add(jqlTypeValue(pid, p.name));
    }
  }
  const fileTotal = total;
  const textSummary = textSummaryForAggregate(text, t);
  const textException = textSummary && exc.text ? exceptionView(exc.text) : null;
  if (textException) {
    textSummary.exception = textException;
    exceptionCount++;
  }
  const textCounts = textSummary && !textException && !['off', 'unscanned'].includes(textSummary.status);
  if (textCounts) {
    if (status === null || (STATUS_RANK[textSummary.status] ?? 9) < (STATUS_RANK[status] ?? 9)) status = textSummary.status;
    total += textSummary.total;
    highCount += textSummary.highCount;
    for (const [pid, p] of Object.entries(textSummary.byPattern)) types.add(jqlTypeValue(pid, p.name));
  }
  // 센 결과가 하나도 없는데 끈 대상의 결과만 남아 있으면 'off' (clean으로 보이지 않게)
  const onlyOffResults = status === null && ((!t.attachments && entries.length > 0) || (textSummary && !textCounts && textSummary.status === 'off'));
  const onlyExcepted = status === null && !onlyOffResults && exceptionCount > 0;
  const out = {
    v: SCHEMA_VERSION,
    status: status || (onlyOffResults ? 'off' : onlyExcepted ? 'excepted' : 'clean'),
    total,
    highCount,
    types: [...types],
    fileCount: entries.length,
    fileTotal,
    updatedAt: new Date().toISOString(),
    files: outFiles,
  };
  if (exceptionCount) out.exceptionCount = exceptionCount;
  const off = offTargets(t);
  if (off.length) out.off = off;
  if (!t.attachments) out.attachmentsOff = true;
  if (textSummary) {
    if (textCounts) {
      out.textStatus = textSummary.status;
      out.textTotal = textSummary.total;
    }
    out.text = textSummary;
  }
  return out;
}

/**
 * 파일별 속성을 읽어 집계 대상(files)을 모은다.
 * - attachmentIds(Set|null): 이슈에 실제로 있는 첨부파일. 없는 파일의 속성은 지운다. null이면 정리하지 않음.
 * - excludeIds: 방금 지운 첨부파일. 속성 목록에 아직 남아 보여도 집계에서 뺀다.
 * 반환: { files, used } — used는 집계에 쓴 속성 키(정렬됨)
 */
async function collectFileSummaries({ keys, attachmentIds, excludeIds = [], readProperty, deleteProperty }) {
  const exclude = new Set(excludeIds.map(String));
  const files = {};
  const used = [];
  await Promise.all(keys.map(async (key) => {
    if (!key.startsWith(FILE_PROP_PREFIX)) return;
    const id = key.slice(FILE_PROP_PREFIX.length);
    if (exclude.has(id) || (attachmentIds && !attachmentIds.has(id))) {
      await deleteProperty(key);
      return;
    }
    const value = await readProperty(key);
    if (value) { files[id] = value; used.push(key); }
  }));
  return { files, used: used.sort() };
}

/**
 * 집계를 다시 쓰고, 그 사이 다른 스캔이 파일 속성을 추가했으면 다시 집계한다(최대 maxAttempts회, 결정 3).
 * rebuild(): 집계에 쓴 키 목록, listKeys(): 현재 파일 속성 키 목록
 */
async function rebuildWithRetry({ rebuild, listKeys, maxAttempts = 3, onRetry }) {
  let used = [];
  for (let attempt = 0; attempt < maxAttempts; attempt++) {
    used = await rebuild();
    const now = await listKeys();
    if (now.every((k) => used.includes(k))) return { attempts: attempt + 1, used };
    if (onRetry) onRetry(attempt + 2);
  }
  return { attempts: maxAttempts, used };
}

/**
 * 삭제 요청 검사. 형식이 틀린 항목은 Jira로 보내지 않고 invalid_target 결과로 돌려준다.
 * 반환: { ok:false, code } 또는 { ok:true, targets:[{attachmentId, issueId}], invalid:[{attachmentId, code}] }
 */
function normalizeDeleteTargets(payload) {
  const list = payload?.targets;
  if (!Array.isArray(list) || list.length === 0) return { ok: false, code: 'invalid_target' };
  if (list.length > MAX_DELETE_PER_CALL) return { ok: false, code: 'too_many_targets' };
  const targets = [];
  const invalid = [];
  const seen = new Set();
  for (const item of list) {
    const attachmentId = normalizeAttachmentId(item?.attachmentId);
    const issueId = normalizeIssueKey(item?.issueId);
    if (!attachmentId || !issueId) {
      invalid.push({ attachmentId: typeof item?.attachmentId === 'string' || typeof item?.attachmentId === 'number' ? String(item.attachmentId).slice(0, 40) : null, ok: false, code: 'invalid_target' });
      continue;
    }
    if (seen.has(attachmentId)) continue;
    seen.add(attachmentId);
    targets.push({ attachmentId, issueId });
  }
  return { ok: true, targets, invalid };
}

/** Jira DELETE 응답 코드 → 결과 코드 */
function classifyDeleteStatus(status) {
  if (status === 204 || status === 200) return { ok: true };
  if (status === 404) return { ok: true, gone: true }; // 이미 없음 → 정리만 한다
  if (status === 403 || status === 401) return { ok: false, code: 'delete_forbidden' };
  return { ok: false, code: `delete_failed (${status})` };
}

/** 동시에 limit개씩 처리. 결과 순서는 입력 순서와 같다. */
async function mapLimit(items, limit, fn) {
  const results = new Array(items.length);
  let next = 0;
  const worker = async () => {
    while (next < items.length) {
      const i = next++;
      results[i] = await fn(items[i], i);
    }
  };
  await Promise.all(Array.from({ length: Math.min(limit, items.length) }, worker));
  return results;
}

/**
 * 여러 첨부파일 삭제 (동시 2개). 파일마다 결과를 돌려주고, 일부 실패해도 나머지는 계속한다.
 * deps:
 *  - getIssueAttachmentIds(issueId) → Set | null   (asUser: 이슈를 볼 수 있는지 + 첨부파일 소속 확인)
 *  - deleteAttachment(attachmentId) → HTTP status  (asUser)
 *  - cleanupIssue(issueId, deletedIds)             (파일 속성 삭제 + 집계 재계산)
 *  - isAllowed(issueId) → boolean (선택)            (앱 안 삭제 허용 판정, 결정 43. false면 action_not_allowed, Jira 호출 없음)
 */
async function deleteAttachmentsBatch(targets, deps, { concurrency = DELETE_CONCURRENCY } = {}) {
  const issueCache = new Map();
  const issueAttachments = (issueId) => {
    if (!issueCache.has(issueId)) issueCache.set(issueId, Promise.resolve().then(() => deps.getIssueAttachmentIds(issueId)));
    return issueCache.get(issueId);
  };

  const results = await mapLimit(targets, concurrency, async ({ attachmentId, issueId }) => {
    try {
      const ids = await issueAttachments(issueId);
      if (!ids) return { attachmentId, issueId, ok: false, code: 'issue_not_found' };
      // 앱 안 삭제 허용(결정 43): Jira 삭제 호출 전에 막는다. 판정은 이슈를 읽은 뒤(프로젝트를 Jira 값으로 안다)
      if (deps.isAllowed && !(await deps.isAllowed(issueId))) return { attachmentId, issueId, ok: false, code: 'action_not_allowed' };
      if (!ids.has(attachmentId)) return { attachmentId, issueId, ok: true, gone: true }; // 이미 지워짐
      const status = await deps.deleteAttachment(attachmentId);
      return { attachmentId, issueId, ...classifyDeleteStatus(status) };
    } catch (err) {
      return { attachmentId, issueId, ok: false, code: 'delete_failed', detail: String(err?.message || err).slice(0, 200) };
    }
  });

  // 이슈마다 한 번씩 정리 (같은 이슈 파일 여러 개를 지워도 집계는 한 번만 다시 만든다)
  const byIssue = new Map();
  for (const r of results) {
    if (!r.ok) continue;
    if (!byIssue.has(r.issueId)) byIssue.set(r.issueId, []);
    byIssue.get(r.issueId).push(r.attachmentId);
  }
  await Promise.all([...byIssue.entries()].map(async ([issueId, deletedIds]) => {
    try {
      await deps.cleanupIssue(issueId, deletedIds);
    } catch (err) {
      for (const r of results) {
        if (r.ok && r.issueId === issueId) r.warning = 'cleanup_failed';
      }
    }
  }));

  return results;
}

/**
 * 삭제 결과 → 감사 로그 입력(recordEvent('attachment', …)) 목록.
 * - 실제로 지운 파일: action 'deleted'. 이미 없던 파일(gone)은 이 사용자가 지운 게 아니므로 남기지 않는다.
 * - 실패: action 'delete_failed' + 오류 코드. 형식이 틀린 요청(invalid_target)은 대상이 불확실해 남기지 않는다.
 * - issueInfo: Map(issueId → { id, key, projectKey, fileNames: Map(attachmentId → 파일명) }) — Jira에서 읽은 값만 쓴다.
 * 탐지 값은 다루지 않는다(결정 1).
 */
function toDeleteAuditInputs(results, issueInfo, actor) {
  const out = [];
  for (const r of results || []) {
    if (!r || !r.attachmentId || !r.issueId) continue;
    if (r.ok && r.gone) continue;
    const info = issueInfo?.get(r.issueId) || null;
    const isKey = /-/.test(String(r.issueId));
    out.push({
      action: r.ok ? 'deleted' : 'delete_failed',
      projectKey: info?.projectKey,
      issueKey: info?.key || (isKey ? String(r.issueId) : undefined),
      issueId: info?.id || (isKey ? undefined : String(r.issueId)),
      attachmentId: r.attachmentId,
      fileName: info?.fileNames?.get(String(r.attachmentId)),
      actor,
      ...(r.ok ? {} : { error: r.code || 'delete_failed' }),
    });
  }
  return out;
}

module.exports = {
  toDeleteAuditInputs,
  SCHEMA_VERSION,
  FILE_PROP_PREFIX,
  MAX_DELETE_PER_CALL,
  DELETE_CONCURRENCY,
  aggregate,
  collectFileSummaries,
  rebuildWithRetry,
  normalizeDeleteTargets,
  classifyDeleteStatus,
  mapLimit,
  deleteAttachmentsBatch,
};
