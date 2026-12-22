// 앱 안 첨부파일 다운로드·삭제 허용 (결정 43)
const { describe, it } = require('node:test');
const assert = require('node:assert');
const fs = require('fs');
const path = require('path');
const {
  normalizeFileActionGroups,
  decideFileActions,
  permissionFlags,
  groupsFromMyself,
  createFileActionChecker,
  deniedAuditInput,
  MAX_FILE_ACTION_GROUPS,
} = require('../src/fileActions');
const { deleteAttachmentsBatch, toDeleteAuditInputs } = require('../src/attachmentActions');
const { verifyDownloadTargets, toDownloadAuditInputs } = require('../src/bulkDownload');
const { buildAttachmentEvent, buildSettingsEvent } = require('../src/auditEvent');

const GROUP_A = { groupId: '1b2c3d4e-0000-4000-8000-00000000000a', name: 'pii-reviewers' };
const GROUP_B = { groupId: '1b2c3d4e-0000-4000-8000-00000000000b', name: 'security-team' };

// 역할별 Jira 응답을 흉내 내는 판정기. calls로 Jira 조회 횟수를 센다.
function checkerFor(role, { allowedGroups = [GROUP_A], projectAdminOf = ['HR'] } = {}) {
  const calls = { permissions: 0, groups: 0, settings: 0 };
  const checker = createFileActionChecker({
    getPermissions: async (projectKey) => {
      calls.permissions++;
      return {
        isAdmin: role === 'admin',
        isProjectAdmin: role === 'projectAdmin' && projectAdminOf.includes(projectKey),
      };
    },
    getUserGroups: async () => {
      calls.groups++;
      return role === 'member' ? [{ groupId: GROUP_A.groupId, name: GROUP_A.name }] : [{ groupId: 'other', name: 'jira-users' }];
    },
    getAllowedGroups: async () => {
      calls.settings++;
      return allowedGroups;
    },
  });
  return { checker, calls };
}

describe('normalizeFileActionGroups', () => {
  it('keeps only valid { groupId, name }, drops duplicates and extra fields', () => {
    const out = normalizeFileActionGroups([
      GROUP_A,
      { ...GROUP_A, name: 'dup' },
      { groupId: 'bad id with spaces', name: 'x' },
      { groupId: GROUP_B.groupId, name: '  security-team  ', html: '<b>x</b>' },
      { groupId: 'no-name' },
      null,
    ]);
    assert.deepStrictEqual(out, [GROUP_A, GROUP_B]);
  });
  it('caps the list and accepts non-arrays as empty', () => {
    const many = Array.from({ length: 30 }, (_, i) => ({ groupId: `g-${i}`, name: `G${i}` }));
    assert.strictEqual(normalizeFileActionGroups(many).length, MAX_FILE_ACTION_GROUPS);
    assert.deepStrictEqual(normalizeFileActionGroups('x'), []);
    assert.deepStrictEqual(normalizeFileActionGroups(undefined), []);
  });
});

describe('decideFileActions', () => {
  it('Jira admin and project admin are allowed by default', () => {
    assert.deepStrictEqual(decideFileActions({ isAdmin: true }), { allowed: true, reason: 'jira_admin' });
    assert.deepStrictEqual(decideFileActions({ isProjectAdmin: true }), { allowed: true, reason: 'project_admin' });
  });
  it('group member is allowed only when the group is configured', () => {
    const userGroups = [{ groupId: GROUP_A.groupId, name: GROUP_A.name }];
    assert.deepStrictEqual(decideFileActions({ userGroups, allowedGroups: [GROUP_A] }), { allowed: true, reason: 'group' });
    assert.deepStrictEqual(decideFileActions({ userGroups, allowedGroups: [GROUP_B] }), { allowed: false, reason: null });
    assert.deepStrictEqual(decideFileActions({ userGroups, allowedGroups: [] }), { allowed: false, reason: null });
  });
  it('matches by group ID, not by a same-named group', () => {
    const userGroups = [{ groupId: 'another-id', name: GROUP_A.name }];
    assert.strictEqual(decideFileActions({ userGroups, allowedGroups: [GROUP_A] }).allowed, false);
    // ID가 없는 응답만 이름으로 맞춘다
    assert.strictEqual(decideFileActions({ userGroups: [{ name: GROUP_A.name }], allowedGroups: [GROUP_A] }).allowed, true);
  });
  it('regular user is denied', () => {
    assert.deepStrictEqual(decideFileActions({ isAdmin: false, isProjectAdmin: false, userGroups: [], allowedGroups: [GROUP_A] }), { allowed: false, reason: null });
  });
});

describe('Jira response parsing', () => {
  it('permissionFlags reads ADMINISTER and ADMINISTER_PROJECTS', () => {
    assert.deepStrictEqual(permissionFlags({ permissions: { ADMINISTER: { havePermission: false }, ADMINISTER_PROJECTS: { havePermission: true } } }), { isAdmin: false, isProjectAdmin: true });
    assert.deepStrictEqual(permissionFlags(null), { isAdmin: false, isProjectAdmin: false });
  });
  it('groupsFromMyself keeps group ID and name only', () => {
    assert.deepStrictEqual(groupsFromMyself({ groups: { size: 1, items: [{ name: 'a', groupId: 'g1', self: 'https://x' }] } }), [{ groupId: 'g1', name: 'a' }]);
    assert.deepStrictEqual(groupsFromMyself({}), []);
  });
});

describe('createFileActionChecker (per role)', () => {
  it('admin: allowed in any project, no group lookup', async () => {
    const { checker, calls } = checkerFor('admin');
    assert.deepStrictEqual(await checker.check('FIN'), { allowed: true, reason: 'jira_admin' });
    assert.strictEqual(calls.groups, 0);
  });
  it('project admin: allowed in own project only', async () => {
    const { checker } = checkerFor('projectAdmin', { allowedGroups: [] });
    assert.strictEqual(await checker.canUse('HR'), true);
    assert.strictEqual(await checker.canUse('FIN'), false);
  });
  it('group member: allowed in every project when the group is set', async () => {
    const { checker } = checkerFor('member');
    assert.deepStrictEqual(await checker.check('HR'), { allowed: true, reason: 'group' });
    assert.strictEqual(await checker.canUse('FIN'), true);
    const none = checkerFor('member', { allowedGroups: [] });
    assert.strictEqual(await none.checker.canUse('HR'), false);
    assert.strictEqual(none.calls.groups, 0, 'no group lookup when no groups are configured');
  });
  it('regular user: denied', async () => {
    const { checker } = checkerFor('user');
    assert.strictEqual(await checker.canUse('HR'), false);
  });
  it('caches per project and looks up groups once per request', async () => {
    const { checker, calls } = checkerFor('member');
    await Promise.all([checker.canUse('HR'), checker.canUse('HR'), checker.canUse('FIN')]);
    assert.strictEqual(calls.permissions, 2);
    assert.strictEqual(calls.groups, 1);
    assert.strictEqual(calls.settings, 1);
  });
  it('fails closed when Jira lookups throw', async () => {
    const checker = createFileActionChecker({
      getPermissions: async () => { throw new Error('boom'); },
      getUserGroups: async () => { throw new Error('boom'); },
      getAllowedGroups: async () => [GROUP_A],
    });
    assert.strictEqual(await checker.canUse('HR'), false);
  });
  it('invalid project key → only Jira admin or groups count', async () => {
    const seen = [];
    const checker = createFileActionChecker({
      getPermissions: async (k) => { seen.push(k); return { isAdmin: false, isProjectAdmin: true }; },
      getUserGroups: async () => [],
      getAllowedGroups: async () => [],
    });
    await checker.canUse('not a key');
    assert.deepStrictEqual(seen, [null]);
  });
});

describe('delete path: deleteAttachmentsBatch with isAllowed', () => {
  function deps(role) {
    const { checker } = checkerFor(role);
    const deleted = [];
    const cleaned = [];
    const info = new Map([['HR-1', { projectKey: 'HR' }], ['FIN-1', { projectKey: 'FIN' }]]);
    return {
      deleted,
      cleaned,
      d: {
        getIssueAttachmentIds: async (issueId) => new Set(issueId === 'HR-1' ? ['11', '12'] : ['21']),
        deleteAttachment: async (id) => { deleted.push(id); return 204; },
        cleanupIssue: async (issueId, ids) => { cleaned.push([issueId, ids]); },
        isAllowed: (issueId) => checker.canUse(info.get(issueId)?.projectKey),
      },
    };
  }
  const targets = [{ attachmentId: '11', issueId: 'HR-1' }, { attachmentId: '21', issueId: 'FIN-1' }];

  it('regular user: every file action_not_allowed, Jira DELETE never called', async () => {
    const { d, deleted, cleaned } = deps('user');
    const results = await deleteAttachmentsBatch(targets, d);
    assert.deepStrictEqual(results.map((r) => r.code), ['action_not_allowed', 'action_not_allowed']);
    assert.deepStrictEqual(deleted, []);
    assert.deepStrictEqual(cleaned, []);
  });
  it('project admin of HR: HR file deleted, FIN file refused', async () => {
    const { d, deleted } = deps('projectAdmin');
    const results = await deleteAttachmentsBatch(targets, d);
    assert.strictEqual(results[0].ok, true);
    assert.strictEqual(results[1].code, 'action_not_allowed');
    assert.deepStrictEqual(deleted, ['11']);
  });
  it('admin and group member: both deleted', async () => {
    for (const role of ['admin', 'member']) {
      const { d, deleted } = deps(role);
      const results = await deleteAttachmentsBatch(targets, d);
      assert.ok(results.every((r) => r.ok), role);
      assert.deepStrictEqual(deleted.sort(), ['11', '21'], role);
    }
  });
  it('Jira 403 still applies for allowed users (app permission does not widen Jira)', async () => {
    const { d } = deps('admin');
    d.deleteAttachment = async () => 403;
    const results = await deleteAttachmentsBatch([targets[0]], d);
    assert.strictEqual(results[0].code, 'delete_forbidden');
  });
  it('refusals are audited as result error + errorCode action_not_allowed (who and what, no values)', async () => {
    const { d } = deps('user');
    const results = await deleteAttachmentsBatch([targets[0]], d);
    const issueInfo = new Map([['HR-1', { id: '1001', key: 'HR-1', projectKey: 'HR', fileNames: new Map([['11', 'list.xlsx']]) }]]);
    const [ev] = toDeleteAuditInputs(results, issueInfo, 'acc-user').map((i) => buildAttachmentEvent(i));
    assert.strictEqual(ev.result, 'error');
    assert.strictEqual(ev.errorCode, 'action_not_allowed');
    assert.strictEqual(ev.trigger, 'delete');
    assert.strictEqual(ev.actor, 'acc-user');
    assert.strictEqual(ev.fileName, 'list.xlsx');
    assert.strictEqual(ev.total, 0);
    assert.deepStrictEqual(ev.patterns, []);
  });
});

describe('download paths: audit inputs', () => {
  const issue = { id: '1001', key: 'HR-1', projectKey: 'HR', fileNames: new Map([['11', 'a.pdf'], ['12', 'b.pdf']]) };

  it('bulk download refusal → download_denied events with fileCount', async () => {
    const verified = await verifyDownloadTargets([{ attachmentId: '11', issueId: 'HR-1' }, { attachmentId: '12', issueId: 'HR-1' }], 'HR', async () => issue);
    const ok = verified.filter((r) => r.ok);
    const events = ok.map((r) => buildAttachmentEvent(deniedAuditInput('download_denied', { attachmentId: r.attachmentId, issueId: r.issueId, info: r.issue, actor: 'acc-user', fileCount: ok.length })));
    assert.strictEqual(events.length, 2);
    for (const ev of events) {
      assert.strictEqual(ev.result, 'error');
      assert.strictEqual(ev.trigger, 'download');
      assert.strictEqual(ev.errorCode, 'action_not_allowed');
      assert.strictEqual(ev.fileCount, 2);
      assert.strictEqual(ev.projectKey, 'HR');
      assert.strictEqual(ev.issueKey, 'HR-1');
    }
  });
  it('single download allowed → downloaded event with fileCount 1', () => {
    const [input] = toDownloadAuditInputs([{ attachmentId: '11', issueId: 'HR-1', ok: true, issue }], 'acc-admin');
    const ev = buildAttachmentEvent(input);
    assert.strictEqual(ev.result, 'downloaded');
    assert.strictEqual(ev.fileCount, 1);
    assert.strictEqual(ev.fileName, 'a.pdf');
  });
  it('single download refused → download_denied with fileCount 1', () => {
    const ev = buildAttachmentEvent(deniedAuditInput('download_denied', { attachmentId: '11', issueId: 'HR-1', info: issue, actor: 'acc-user', fileCount: 1 }));
    assert.strictEqual(ev.result, 'error');
    assert.strictEqual(ev.errorCode, 'action_not_allowed');
    assert.strictEqual(ev.fileCount, 1);
  });
});

describe('settings audit: allowed groups', () => {
  it('settings.update records group IDs and names only', () => {
    const ev = buildSettingsEvent({
      action: 'settings.update',
      actor: 'acc-admin',
      details: { activePacks: ['kr-pipa'], fileActionGroups: [{ ...GROUP_A, html: '<b>x</b>', users: ['someone'] }, { groupId: 'bad id', name: 'x' }] },
    });
    assert.deepStrictEqual(ev.details.fileActionGroups, [GROUP_A]);
  });
  it('no groups → empty list', () => {
    const ev = buildSettingsEvent({ action: 'settings.update', details: { activePacks: ['kr-pipa'] } });
    assert.deepStrictEqual(ev.details.fileActionGroups, []);
  });
});

// 서버 강제 위치 확인 (리졸버는 Forge API를 쓰므로 소스로 확인한다)
describe('resolvers enforce the check', () => {
  const index = fs.readFileSync(path.join(__dirname, '..', 'src', 'index.js'), 'utf8');
  const settings = fs.readFileSync(path.join(__dirname, '..', 'src', 'settings.js'), 'utf8');
  const block = (name) => {
    const start = index.indexOf(`resolver.define('${name}'`);
    assert.ok(start >= 0, name);
    const next = index.indexOf('resolver.define(', start + 10);
    return index.slice(start, next < 0 ? undefined : next);
  };
  it('deleteAttachments passes isAllowed to the batch', () => {
    assert.match(block('deleteAttachments'), /isAllowed:\s*\(issueId\)\s*=>\s*access\.canUse/);
  });
  it('recordBulkDownload refuses before recording downloads', () => {
    const b = block('recordBulkDownload');
    assert.ok(b.indexOf('fileActionChecker().canUse') < b.indexOf('toDownloadAuditInputs'));
    assert.match(b, /download_denied/);
  });
  it('recordDownload checks membership and permission, records both outcomes', () => {
    const b = block('recordDownload');
    assert.match(b, /readIssueAttachmentsAsUser/);
    assert.match(b, /fileActionChecker\(\)\.canUse\(info\.projectKey\)/);
    assert.match(b, /download_denied/);
    assert.match(b, /toDownloadAuditInputs/);
  });
  it('group search is admin only', () => {
    assert.match(block('searchGroups'), /isJiraAdmin\(\)\)\)\s*return NOT_ADMIN/);
  });
  it('checker uses asUser for permissions and groups', () => {
    assert.match(settings, /asUser\(\)\.requestJira\(route`\/rest\/api\/3\/mypermissions\?projectKey=/);
    assert.match(settings, /asUser\(\)\.requestJira\(route`\/rest\/api\/3\/myself\?expand=groups`/);
  });
  it('saveSettings keeps saved groups when the request omits them', () => {
    assert.match(settings, /Array\.isArray\(input\.fileActionGroups\)/);
  });
});

describe('Rovo actions have no download or delete', () => {
  it('manifest action keys contain no download/delete action', () => {
    const manifest = fs.readFileSync(path.join(__dirname, '..', 'manifest.yml'), 'utf8');
    const keys = [...manifest.matchAll(/^\s+- key: ([a-z0-9-]+)\n\s+name:[^\n]*\n\s+function: agent/gm)].map((m) => m[1]);
    assert.ok(keys.length >= 5);
    for (const k of keys) assert.doesNotMatch(k, /download|delete/);
  });
});
