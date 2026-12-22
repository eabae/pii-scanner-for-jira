const { describe, it } = require('node:test');
const assert = require('node:assert');
const {
  aggregate,
  collectFileSummaries,
  rebuildWithRetry,
  normalizeDeleteTargets,
  classifyDeleteStatus,
  mapLimit,
  deleteAttachmentsBatch,
  toDeleteAuditInputs,
  MAX_DELETE_PER_CALL,
} = require('../src/attachmentActions');
const { buildAttachmentEvent } = require('../src/auditEvent');

const findingsFile = { status: 'findings', totalFindings: 3, bySeverity: { high: 2, low: 1 }, byPattern: { kr_rrn: { name: 'RRN', count: 2 }, email: { name: 'Email', count: 1 } } };
const cleanFile = { status: 'clean', totalFindings: 0, bySeverity: {}, byPattern: {} };
const errorFile = { status: 'error', error: 'download_failed (500)' };

describe('delete target validation', () => {
  it('accepts numeric attachment ids with issue keys or ids', () => {
    const r = normalizeDeleteTargets({ targets: [{ attachmentId: '10001', issueId: '10200' }, { attachmentId: 10002, issueId: 'hr-12' }] });
    assert.strictEqual(r.ok, true);
    assert.deepStrictEqual(r.targets, [{ attachmentId: '10001', issueId: '10200' }, { attachmentId: '10002', issueId: 'HR-12' }]);
    assert.deepStrictEqual(r.invalid, []);
  });

  it('rejects path traversal and non-numeric ids per item', () => {
    const r = normalizeDeleteTargets({ targets: [
      { attachmentId: '10001/../../myself', issueId: '1' },
      { attachmentId: '10001', issueId: 'HR-1/../2' },
      { attachmentId: '0', issueId: '1' },
      { attachmentId: { x: 1 }, issueId: '1' },
      null,
      { attachmentId: '10005', issueId: '10' },
    ] });
    assert.strictEqual(r.ok, true);
    assert.deepStrictEqual(r.targets, [{ attachmentId: '10005', issueId: '10' }]);
    assert.strictEqual(r.invalid.length, 5);
    assert.ok(r.invalid.every((x) => x.ok === false && x.code === 'invalid_target'));
  });

  it('rejects empty, non-array and oversized requests', () => {
    assert.deepStrictEqual(normalizeDeleteTargets({}), { ok: false, code: 'invalid_target' });
    assert.deepStrictEqual(normalizeDeleteTargets({ targets: [] }), { ok: false, code: 'invalid_target' });
    assert.deepStrictEqual(normalizeDeleteTargets({ targets: 'x' }), { ok: false, code: 'invalid_target' });
    const many = Array.from({ length: MAX_DELETE_PER_CALL + 1 }, (_, i) => ({ attachmentId: String(i + 1), issueId: '1' }));
    assert.deepStrictEqual(normalizeDeleteTargets({ targets: many }), { ok: false, code: 'too_many_targets' });
  });

  it('drops duplicate attachment ids', () => {
    const r = normalizeDeleteTargets({ targets: [{ attachmentId: '5', issueId: '1' }, { attachmentId: '5', issueId: '1' }] });
    assert.strictEqual(r.targets.length, 1);
  });
});

describe('Jira delete status mapping', () => {
  it('maps status codes', () => {
    assert.deepStrictEqual(classifyDeleteStatus(204), { ok: true });
    assert.deepStrictEqual(classifyDeleteStatus(404), { ok: true, gone: true });
    assert.deepStrictEqual(classifyDeleteStatus(403), { ok: false, code: 'delete_forbidden' });
    assert.deepStrictEqual(classifyDeleteStatus(500), { ok: false, code: 'delete_failed (500)' });
  });
});

describe('aggregate rebuild after removal', () => {
  function fakeIssue(props) {
    const store = new Map(Object.entries(props));
    const deleted = [];
    return {
      store,
      deleted,
      readProperty: async (key) => store.get(key) || null,
      deleteProperty: async (key) => { deleted.push(key); store.delete(key); },
    };
  }

  it('excludes the deleted file and recomputes status, totals and types', async () => {
    const issue = fakeIssue({ 'pii-scan-file-1': findingsFile, 'pii-scan-file-2': cleanFile });
    const { files, used } = await collectFileSummaries({
      keys: [...issue.store.keys()],
      attachmentIds: new Set(['2']), // 1 was just deleted in Jira
      excludeIds: ['1'],
      readProperty: issue.readProperty,
      deleteProperty: issue.deleteProperty,
    });
    assert.deepStrictEqual(Object.keys(files), ['2']);
    assert.deepStrictEqual(used, ['pii-scan-file-2']);
    assert.deepStrictEqual(issue.deleted, ['pii-scan-file-1']);
    const agg = aggregate(files);
    assert.strictEqual(agg.status, 'clean');
    assert.strictEqual(agg.total, 0);
    assert.strictEqual(agg.highCount, 0);
    assert.deepStrictEqual(agg.types, []);
    assert.strictEqual(agg.fileCount, 1);
  });

  it('excludes the deleted file even if Jira still lists it as an attachment', async () => {
    const issue = fakeIssue({ 'pii-scan-file-1': findingsFile, 'pii-scan-file-3': errorFile });
    const { files } = await collectFileSummaries({
      keys: [...issue.store.keys()],
      attachmentIds: new Set(['1', '3']),
      excludeIds: ['1'],
      readProperty: issue.readProperty,
      deleteProperty: issue.deleteProperty,
    });
    assert.deepStrictEqual(Object.keys(files), ['3']);
    assert.strictEqual(aggregate(files).status, 'error');
  });

  it('keeps worst status when other findings remain', () => {
    const agg = aggregate({ 2: cleanFile, 3: findingsFile });
    assert.strictEqual(agg.status, 'findings');
    assert.strictEqual(agg.total, 3);
    assert.strictEqual(agg.highCount, 2);
    assert.deepStrictEqual(agg.types.sort(), ['Email', 'RRN']);
  });

  it('empty issue aggregates to clean with zero files', () => {
    const agg = aggregate({});
    assert.strictEqual(agg.status, 'clean');
    assert.strictEqual(agg.fileCount, 0);
  });

  it('does not clean up unknown properties when the attachment list is unavailable', async () => {
    const issue = fakeIssue({ 'pii-scan-file-7': cleanFile });
    const { files } = await collectFileSummaries({
      keys: ['pii-scan-file-7'], attachmentIds: null, readProperty: issue.readProperty, deleteProperty: issue.deleteProperty,
    });
    assert.deepStrictEqual(Object.keys(files), ['7']);
    assert.deepStrictEqual(issue.deleted, []);
  });
});

describe('aggregate retry (decision 3)', () => {
  it('stops after one pass when no new file properties appeared', async () => {
    let rebuilds = 0;
    const r = await rebuildWithRetry({ rebuild: async () => { rebuilds++; return ['a']; }, listKeys: async () => ['a'] });
    assert.strictEqual(r.attempts, 1);
    assert.strictEqual(rebuilds, 1);
  });

  it('rebuilds again when a concurrent scan added a file', async () => {
    let keys = ['a'];
    let rebuilds = 0;
    const r = await rebuildWithRetry({
      rebuild: async () => { rebuilds++; const used = [...keys]; keys = ['a', 'b']; return used; },
      listKeys: async () => keys,
    });
    assert.strictEqual(r.attempts, 2);
    assert.strictEqual(rebuilds, 2);
  });

  it('gives up after 3 attempts', async () => {
    let n = 0;
    const r = await rebuildWithRetry({ rebuild: async () => [], listKeys: async () => [`k${n++}`] });
    assert.strictEqual(r.attempts, 3);
  });
});

describe('batch delete', () => {
  function deps({ issues, statuses = {}, cleanupFails = false }) {
    const calls = { deleted: [], cleanups: [], active: 0, maxActive: 0 };
    return {
      calls,
      getIssueAttachmentIds: async (issueId) => (issues[issueId] ? new Set(issues[issueId]) : null),
      deleteAttachment: async (id) => {
        calls.active++; calls.maxActive = Math.max(calls.maxActive, calls.active);
        await new Promise((r) => setTimeout(r, 5));
        calls.active--;
        calls.deleted.push(id);
        return statuses[id] ?? 204;
      },
      cleanupIssue: async (issueId, ids) => {
        calls.cleanups.push([issueId, [...ids].sort()]);
        if (cleanupFails) throw new Error('boom');
      },
    };
  }

  it('reports per-file results, partial failures, and cleans up once per issue', async () => {
    const d = deps({ issues: { 10: ['1', '2', '3'], 20: ['4'] }, statuses: { 2: 403 } });
    const results = await deleteAttachmentsBatch([
      { attachmentId: '1', issueId: '10' },
      { attachmentId: '2', issueId: '10' },
      { attachmentId: '3', issueId: '10' },
      { attachmentId: '4', issueId: '20' },
      { attachmentId: '5', issueId: '30' }, // issue not visible
    ], d);
    assert.deepStrictEqual(results.map((r) => [r.attachmentId, r.ok, r.code || null]), [
      ['1', true, null], ['2', false, 'delete_forbidden'], ['3', true, null], ['4', true, null], ['5', false, 'issue_not_found'],
    ]);
    assert.deepStrictEqual(d.calls.cleanups.sort(), [['10', ['1', '3']], ['20', ['4']]]);
    assert.ok(!d.calls.deleted.includes('5'));
  });

  it('never deletes an attachment that is not on the given issue', async () => {
    const d = deps({ issues: { 10: ['1'] } });
    const results = await deleteAttachmentsBatch([{ attachmentId: '99', issueId: '10' }], d);
    assert.deepStrictEqual(d.calls.deleted, []);
    assert.strictEqual(results[0].ok, true);
    assert.strictEqual(results[0].gone, true);
    assert.deepStrictEqual(d.calls.cleanups, [['10', ['99']]]); // stale property is removed
  });

  it('runs at most 2 deletes at a time', async () => {
    const d = deps({ issues: { 1: ['1', '2', '3', '4', '5'] } });
    await deleteAttachmentsBatch(['1', '2', '3', '4', '5'].map((id) => ({ attachmentId: id, issueId: '1' })), d);
    assert.strictEqual(d.calls.maxActive, 2);
  });

  it('marks deleted files with a warning when cleanup fails', async () => {
    const d = deps({ issues: { 1: ['1'] }, cleanupFails: true });
    const [r] = await deleteAttachmentsBatch([{ attachmentId: '1', issueId: '1' }], d);
    assert.strictEqual(r.ok, true);
    assert.strictEqual(r.warning, 'cleanup_failed');
  });

  it('mapLimit keeps input order', async () => {
    const out = await mapLimit([30, 10, 20], 2, async (ms) => { await new Promise((r) => setTimeout(r, ms)); return ms; });
    assert.deepStrictEqual(out, [30, 10, 20]);
  });
});

describe('delete audit inputs', () => {
  const issueInfo = new Map([
    ['10200', { id: '10200', key: 'HR-7', projectKey: 'HR', fileNames: new Map([['1', 'a.pdf'], ['2', 'b.xlsx']]) }],
  ]);
  const results = [
    { attachmentId: '1', issueId: '10200', ok: true },
    { attachmentId: '2', issueId: '10200', ok: false, code: 'delete_forbidden' },
    { attachmentId: '3', issueId: '10200', ok: true, gone: true },
    { attachmentId: '4', issueId: 'HR-9', ok: false, code: 'issue_not_found' },
    { attachmentId: 'x', ok: false, code: 'invalid_target' },
  ];

  it('records deleted files and failures, skips already-gone and invalid targets', () => {
    const inputs = toDeleteAuditInputs(results, issueInfo, 'acc-1');
    assert.deepStrictEqual(inputs.map((i) => [i.attachmentId, i.action]), [['1', 'deleted'], ['2', 'delete_failed'], ['4', 'delete_failed']]);
    assert.deepStrictEqual(inputs[0], { action: 'deleted', projectKey: 'HR', issueKey: 'HR-7', issueId: '10200', attachmentId: '1', fileName: 'a.pdf', actor: 'acc-1' });
    assert.strictEqual(inputs[1].error, 'delete_forbidden');
    assert.strictEqual(inputs[2].issueKey, 'HR-9');
    assert.strictEqual(inputs[2].projectKey, undefined); // recordEvent looks it up
  });

  it('builds audit events with codes only', () => {
    const [ok, forbidden] = toDeleteAuditInputs(results, issueInfo, 'acc-1').map((i) => buildAttachmentEvent(i));
    assert.strictEqual(ok.result, 'deleted');
    assert.strictEqual(ok.trigger, 'delete');
    assert.strictEqual(ok.errorCode, null);
    assert.strictEqual(forbidden.result, 'error');
    assert.strictEqual(forbidden.action, 'delete_failed');
    assert.strictEqual(forbidden.errorCode, 'delete_forbidden');
    assert.strictEqual(forbidden.fileName, 'b.xlsx');
  });

  it('keeps the HTTP status but not exception text', () => {
    const http = buildAttachmentEvent({ action: 'delete_failed', projectKey: 'HR', issueKey: 'HR-1', attachmentId: '5', error: 'delete_failed (500)' });
    assert.strictEqual(http.errorCode, 'delete_failed:500');
    const exc = buildAttachmentEvent({ action: 'delete_failed', projectKey: 'HR', issueKey: 'HR-1', attachmentId: '5', error: 'Socket closed near 900101-1234567' });
    assert.strictEqual(exc.errorCode, 'exception');
    assert.ok(!JSON.stringify(exc).includes('900101'));
  });
});
