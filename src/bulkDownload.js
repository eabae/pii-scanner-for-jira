/**
 * 첨부파일 일괄 다운로드의 감사 기록 — 순수 함수 (결정 35)
 *
 * 파일은 브라우저가 사용자 권한(@forge/bridge requestJira)으로 직접 받는다. 서버는 파일을 보지 않고,
 * "누가, 어느 프로젝트에서, 어떤 첨부파일(ID·이름)을, 몇 개" 받았는지만 감사 로그에 남긴다. 탐지 값은 없다(결정 1).
 * 기록 전에 사용자 권한(asUser)으로 이슈를 읽어 첨부파일이 그 이슈에 있고, 이슈가 그 프로젝트에 속하는지 확인한다
 * (deleteAttachments와 같은 방식, 결정 12). 확인되지 않은 항목은 기록하지 않고 사유 코드만 돌려준다.
 */
const { normalizeIssueKey, normalizeAttachmentId } = require('./agentInput');
const { mapLimit } = require('./attachmentActions');

/** 화면 상한(static/main/src/bulkDownload.mjs BULK_LIMITS.maxFiles)과 같다 */
const MAX_BULK_DOWNLOAD = 50;
const ISSUE_CONCURRENCY = 4;
const PROJECT_KEY_RE = /^[A-Z][A-Z0-9_]{0,254}$/;

/**
 * 요청 검사. 반환: { ok:false, code } | { ok:true, projectKey, targets:[{attachmentId, issueId}], invalid:[{attachmentId, ok:false, code}] }
 */
function normalizeDownloadAudit(payload) {
  const projectKey = String(payload?.projectKey || '').toUpperCase();
  if (!PROJECT_KEY_RE.test(projectKey)) return { ok: false, code: 'invalid_project' };
  const list = payload?.targets;
  if (!Array.isArray(list) || list.length === 0) return { ok: false, code: 'invalid_target' };
  if (list.length > MAX_BULK_DOWNLOAD) return { ok: false, code: 'too_many_targets' };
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
  return { ok: true, projectKey, targets, invalid };
}

/**
 * 첨부파일마다 소속 확인. readIssue(issueId) → { id, key, projectKey, fileNames: Map(attachmentId → 이름) } | null (asUser)
 * 이슈 하나는 한 번만 읽는다. 반환: [{ attachmentId, issueId, ok, code?, issue? }]
 */
async function verifyDownloadTargets(targets, projectKey, readIssue, { concurrency = ISSUE_CONCURRENCY } = {}) {
  const issueIds = [...new Set(targets.map((t) => t.issueId))];
  const infos = new Map();
  await mapLimit(issueIds, concurrency, async (issueId) => {
    try {
      infos.set(issueId, await readIssue(issueId));
    } catch {
      infos.set(issueId, null);
    }
  });
  return targets.map(({ attachmentId, issueId }) => {
    const issue = infos.get(issueId);
    if (!issue) return { attachmentId, issueId, ok: false, code: 'issue_not_found' };
    if (issue.projectKey !== projectKey) return { attachmentId, issueId, ok: false, code: 'project_mismatch' };
    if (!issue.fileNames?.has(attachmentId)) return { attachmentId, issueId, ok: false, code: 'attachment_not_found' };
    return { attachmentId, issueId, ok: true, issue };
  });
}

/**
 * 확인된 항목 → 감사 로그 입력(recordEvent('attachment', …)) 목록. 파일 하나에 이벤트 하나,
 * 같은 일괄 다운로드의 파일 수를 fileCount로 함께 남긴다. 이슈 키·프로젝트·파일 이름은 Jira에서 읽은 값만 쓴다.
 */
function toDownloadAuditInputs(verified, actor) {
  const ok = (verified || []).filter((r) => r && r.ok && r.issue);
  return ok.map((r) => ({
    action: 'downloaded',
    projectKey: r.issue.projectKey,
    issueKey: r.issue.key,
    issueId: r.issue.id,
    attachmentId: r.attachmentId,
    fileName: r.issue.fileNames.get(r.attachmentId),
    actor,
    fileCount: ok.length,
  }));
}

module.exports = {
  MAX_BULK_DOWNLOAD,
  normalizeDownloadAudit,
  verifyDownloadTargets,
  toDownloadAuditInputs,
};
