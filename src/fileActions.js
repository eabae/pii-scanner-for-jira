/**
 * 앱 안 첨부파일 다운로드·삭제 허용 판정 — 순수 함수 + 주입받는 Jira 호출 (결정 43)
 *
 * 허용 = Jira 관리자(ADMINISTER) 또는 그 프로젝트 관리자(ADMINISTER_PROJECTS) 또는 관리자 설정의 허용 그룹 구성원.
 * 이 판정은 기존 Jira 권한 확인(asUser 다운로드·삭제)에 "더해" 적용된다. 제한을 좁히기만 하고 넓히지 않는다.
 * 저장하는 것은 그룹 ID·이름뿐이다(settings.fileActionGroups).
 */

const MAX_FILE_ACTION_GROUPS = 20;
// Jira 그룹 ID는 UUID. 이전 사이트·테스트 값도 받도록 영숫자·하이픈·콜론 64자까지
const GROUP_ID_RE = /^[A-Za-z0-9:-]{1,64}$/;
const MAX_GROUP_NAME = 255;
const PROJECT_KEY_RE = /^[A-Z][A-Z0-9_]{0,254}$/;
const FILE_ACTION_PERMISSIONS = 'ADMINISTER,ADMINISTER_PROJECTS';
const ACTION_NOT_ALLOWED = 'action_not_allowed';

/** 설정 입력 → [{ groupId, name }] (중복 ID 제거, 최대 20개). 형식이 틀린 항목은 버린다. */
function normalizeFileActionGroups(list) {
  if (!Array.isArray(list)) return [];
  const out = [];
  const seen = new Set();
  for (const g of list) {
    const groupId = typeof g?.groupId === 'string' ? g.groupId.trim() : '';
    const name = typeof g?.name === 'string' ? g.name.trim().slice(0, MAX_GROUP_NAME) : '';
    if (!GROUP_ID_RE.test(groupId) || !name || seen.has(groupId)) continue;
    seen.add(groupId);
    out.push({ groupId, name });
    if (out.length >= MAX_FILE_ACTION_GROUPS) break;
  }
  return out;
}

/**
 * 판정. userGroups: [{ groupId, name }] (사용자가 속한 그룹). 그룹 ID로 맞추고, ID가 없는 응답이면 이름으로 맞춘다.
 * 반환: { allowed, reason: 'jira_admin' | 'project_admin' | 'group' | null }
 */
function decideFileActions({ isAdmin, isProjectAdmin, userGroups, allowedGroups }) {
  if (isAdmin) return { allowed: true, reason: 'jira_admin' };
  if (isProjectAdmin) return { allowed: true, reason: 'project_admin' };
  const allowed = normalizeFileActionGroups(allowedGroups);
  if (allowed.length && Array.isArray(userGroups)) {
    const ids = new Set(allowed.map((g) => g.groupId));
    const names = new Set(allowed.map((g) => g.name));
    const member = userGroups.some((g) => (g?.groupId ? ids.has(String(g.groupId)) : names.has(String(g?.name || ''))));
    if (member) return { allowed: true, reason: 'group' };
  }
  return { allowed: false, reason: null };
}

/** mypermissions 응답 → { isAdmin, isProjectAdmin } */
function permissionFlags(data) {
  const p = data?.permissions || {};
  return { isAdmin: !!p.ADMINISTER?.havePermission, isProjectAdmin: !!p.ADMINISTER_PROJECTS?.havePermission };
}

/** /myself?expand=groups 응답 → [{ groupId, name }] */
function groupsFromMyself(data) {
  const items = data?.groups?.items;
  if (!Array.isArray(items)) return [];
  return items.map((g) => ({ groupId: g?.groupId ? String(g.groupId) : null, name: String(g?.name || '') }));
}

/**
 * 요청 하나 동안 쓰는 판정기. 같은 프로젝트·그룹 조회는 한 번만 한다(캐시는 이 객체 안에만, 저장하지 않음).
 * deps:
 *  - getPermissions(projectKey|null) → { isAdmin, isProjectAdmin }   (asUser mypermissions)
 *  - getUserGroups() → [{ groupId, name }]                             (asUser /myself?expand=groups)
 *  - getAllowedGroups() → [{ groupId, name }]                          (설정)
 * 조회가 실패하면 허용하지 않는다(닫힌 쪽으로).
 */
function createFileActionChecker(deps) {
  const perms = new Map();
  let groupsP = null;
  let allowedP = null;
  const permissionsFor = (projectKey) => {
    const k = projectKey || '';
    if (!perms.has(k)) perms.set(k, Promise.resolve().then(() => deps.getPermissions(projectKey || null)).catch(() => ({ isAdmin: false, isProjectAdmin: false })));
    return perms.get(k);
  };
  const allowedGroups = () => (allowedP ||= Promise.resolve().then(() => deps.getAllowedGroups()).catch(() => []));
  const userGroups = () => (groupsP ||= Promise.resolve().then(() => deps.getUserGroups()).catch(() => []));

  /** projectKey: Jira에서 읽은 프로젝트 키. 형식이 틀리면 Jira 관리자·그룹만 본다. */
  async function check(projectKey) {
    const key = PROJECT_KEY_RE.test(String(projectKey || '')) ? String(projectKey) : null;
    const flags = await permissionsFor(key);
    if (flags.isAdmin || flags.isProjectAdmin) return decideFileActions({ ...flags, userGroups: [], allowedGroups: [] });
    const allowed = normalizeFileActionGroups(await allowedGroups());
    if (!allowed.length) return { allowed: false, reason: null };
    return decideFileActions({ ...flags, userGroups: await userGroups(), allowedGroups: allowed });
  }
  return { check, canUse: async (projectKey) => (await check(projectKey)).allowed };
}

/**
 * 거부된 삭제·다운로드의 감사 입력. issueInfo: readIssueAttachmentsAsUser 값(없으면 클라이언트 ID만).
 * action: 'delete_failed' | 'download_denied'. 값·파일 내용 없음.
 */
function deniedAuditInput(action, { attachmentId, issueId, info, actor, fileCount }) {
  const isKey = /-/.test(String(issueId || ''));
  return {
    action,
    projectKey: info?.projectKey,
    issueKey: info?.key || (isKey ? String(issueId) : undefined),
    issueId: info?.id || (isKey || !issueId ? undefined : String(issueId)),
    attachmentId,
    fileName: info?.fileNames?.get(String(attachmentId)),
    actor,
    error: ACTION_NOT_ALLOWED,
    ...(fileCount ? { fileCount } : {}),
  };
}

module.exports = {
  MAX_FILE_ACTION_GROUPS,
  FILE_ACTION_PERMISSIONS,
  ACTION_NOT_ALLOWED,
  normalizeFileActionGroups,
  decideFileActions,
  permissionFlags,
  groupsFromMyself,
  createFileActionChecker,
  deniedAuditInput,
};
