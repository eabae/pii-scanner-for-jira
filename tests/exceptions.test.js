const { describe, it } = require('node:test');
const assert = require('node:assert');
const {
  normalizeExceptionInput,
  normalizeExceptionMark,
  normalizeExceptions,
  setException,
  clearException,
  dropAttachments,
  isEmpty,
  shouldAutoRelease,
  canManageException,
  MAX_REASON,
} = require('../src/exceptions');
const { aggregate } = require('../src/attachmentActions');
const { buildTextResult, toSourceResult } = require('../src/issueText');
const { summarizeIssueText } = require('../src/agentText');
const { buildExceptionEvent, toStoredEvent, storedEventProblems, fromStoredEvent, normalizeQuery } = require('../src/auditEvent');

const AT = '2026-12-01T00:00:00.000Z';
const ALL_ON = { comments: true, summary: true, description: true, attachments: true };
const file = (n, id = 'email', sev = 'medium') => ({
  fileName: `f${n}.xlsx`,
  status: n ? 'findings' : 'clean',
  totalFindings: n,
  bySeverity: { high: sev === 'high' ? n : 0, medium: sev === 'medium' ? n : 0, low: 0 },
  byPattern: n ? { [id]: { name: id, count: n } } : {},
});
const src = (n, id = 'email', sev = 'medium') => toSourceResult({
  totalFindings: n,
  bySeverity: { high: sev === 'high' ? n : 0, medium: sev === 'medium' ? n : 0, low: 0 },
  byPattern: n ? { [id]: { name: id, count: n } } : {},
}, AT);
const rec = (type = 'false_positive', total = 3) => ({ type, reason: 'Test data, not real', by: 'acc-1', at: AT, total });

describe('exception input', () => {
  it('requires a type and a non-empty reason', () => {
    assert.strictEqual(normalizeExceptionMark({ attachmentId: '1', reason: 'x' }).code, 'invalid_exception_type');
    assert.strictEqual(normalizeExceptionMark({ attachmentId: '1', type: 'false_positive', reason: '   ' }).code, 'reason_required');
    assert.strictEqual(normalizeExceptionMark({ attachmentId: '1', type: 'accepted_risk', reason: 'x'.repeat(MAX_REASON + 1) }).code, 'reason_too_long');
    const ok = normalizeExceptionMark({ attachmentId: '12', type: 'accepted_risk', reason: ' sample\n data\t ' });
    assert.deepStrictEqual(ok, { ok: true, kind: 'attachment', attachmentId: '12', type: 'accepted_risk', reason: 'sample data' });
  });

  it('accepts issue text targets and rejects malformed attachment IDs', () => {
    assert.deepStrictEqual(normalizeExceptionInput({ target: 'text' }), { ok: true, kind: 'text', attachmentId: null });
    assert.strictEqual(normalizeExceptionInput({ attachmentId: '1 OR 1=1' }).code, 'invalid_target');
  });
});

describe('exception store', () => {
  it('stores only type, reason, who, when and the count', () => {
    const s = setException(null, { kind: 'attachment', attachmentId: '10', ...rec(), extra: 'x', masked: '90****' });
    assert.deepStrictEqual(Object.keys(s.attachments['10']).sort(), ['at', 'by', 'reason', 'total', 'type']);
    const t = setException(s, { kind: 'text', ...rec('accepted_risk', 2) });
    assert.strictEqual(t.text.type, 'accepted_risk');
    assert.ok(s.text === null, 'input store is not mutated');
  });

  it('clears and drops deleted attachments', () => {
    let s = setException(null, { kind: 'attachment', attachmentId: '10', ...rec() });
    s = setException(s, { kind: 'attachment', attachmentId: '11', ...rec() });
    const { store, removed } = clearException(s, 'attachment', '10');
    assert.strictEqual(removed.type, 'false_positive');
    assert.deepStrictEqual(Object.keys(store.attachments), ['11']);
    const dropped = dropAttachments(store, ['11', '99']);
    assert.deepStrictEqual(dropped.removedIds, ['11']);
    assert.ok(isEmpty(dropped.store));
    assert.strictEqual(clearException(null, 'text').removed, null);
  });

  it('ignores junk in a stored value', () => {
    const s = normalizeExceptions({ attachments: { abc: rec(), 5: { type: 'nope', reason: 'x' }, 6: rec() }, text: { type: 'accepted_risk' } });
    assert.deepStrictEqual(Object.keys(s.attachments), ['6']);
    assert.strictEqual(s.text, null);
  });
});

describe('auto release when the count grows (conservative)', () => {
  it('releases only on more findings', () => {
    assert.strictEqual(shouldAutoRelease(rec('false_positive', 3), { status: 'findings', total: 4 }), true);
    assert.strictEqual(shouldAutoRelease(rec('false_positive', 3), { status: 'findings', total: 3 }), false);
    assert.strictEqual(shouldAutoRelease(rec('false_positive', 3), { status: 'findings', total: 1 }), false);
    assert.strictEqual(shouldAutoRelease(rec('false_positive', 3), { status: 'clean', total: 0 }), false);
    assert.strictEqual(shouldAutoRelease(rec('false_positive', 3), { status: 'error' }), false);
    assert.strictEqual(shouldAutoRelease(null, { status: 'findings', total: 9 }), false);
  });
});

describe('permissions (same Jira permissions as deleting)', () => {
  const p = (...keys) => Object.fromEntries(keys.map((k) => [k, { havePermission: true }]));
  it('attachments: delete-all, own file with delete-own, or admins', () => {
    assert.strictEqual(canManageException(p('BROWSE_PROJECTS', 'DELETE_ALL_ATTACHMENTS'), 'attachment'), true);
    assert.strictEqual(canManageException(p('BROWSE_PROJECTS', 'DELETE_OWN_ATTACHMENTS'), 'attachment'), false);
    assert.strictEqual(canManageException(p('BROWSE_PROJECTS', 'DELETE_OWN_ATTACHMENTS'), 'attachment', { ownAttachment: true }), true);
    assert.strictEqual(canManageException(p('BROWSE_PROJECTS', 'ADMINISTER_PROJECTS'), 'attachment'), true);
    assert.strictEqual(canManageException(p('DELETE_ALL_ATTACHMENTS', 'ADMINISTER'), 'attachment'), false, 'must browse');
  });
  it('issue text: edit issues or admins', () => {
    assert.strictEqual(canManageException(p('BROWSE_PROJECTS', 'EDIT_ISSUES'), 'text'), true);
    assert.strictEqual(canManageException(p('BROWSE_PROJECTS', 'DELETE_ALL_ATTACHMENTS'), 'text'), false);
    assert.strictEqual(canManageException(p('BROWSE_PROJECTS', 'ADMINISTER'), 'text'), true);
  });
});

describe('aggregate leaves exceptions out of counts and JQL', () => {
  it('drops an excepted file from status/total/types but keeps it in files', () => {
    const ex = setException(null, { kind: 'attachment', attachmentId: '1', ...rec('false_positive', 3) });
    const agg = aggregate({ 1: file(3, 'rrn', 'high'), 2: file(1, 'email') }, null, ALL_ON, ex);
    assert.strictEqual(agg.total, 1);
    assert.strictEqual(agg.highCount, 0);
    assert.deepStrictEqual(agg.types, ['email']);
    assert.strictEqual(agg.status, 'findings');
    assert.strictEqual(agg.files['1'].exception.type, 'false_positive');
    assert.strictEqual(agg.files['1'].totalFindings, 3, 'last result kept for display');
    assert.strictEqual(agg.exceptionCount, 1);
  });

  it("is 'excepted' (not findings, not clean) when only excepted results remain", () => {
    const ex = setException(null, { kind: 'attachment', attachmentId: '1', ...rec() });
    const agg = aggregate({ 1: file(3) }, null, ALL_ON, ex);
    assert.strictEqual(agg.status, 'excepted');
    assert.strictEqual(agg.total, 0);
  });

  it('drops excepted issue text from textTotal/textStatus (piiTextCount)', () => {
    const text = buildTextResult({ summary: src(0), description: src(2, 'phone', 'high'), comments: [], now: new Date(AT) });
    const ex = setException(null, { kind: 'text', ...rec('accepted_risk', 2) });
    const agg = aggregate({ 1: file(1) }, text, ALL_ON, ex);
    assert.strictEqual(agg.total, 1);
    assert.strictEqual(agg.textTotal, undefined);
    assert.strictEqual(agg.textStatus, undefined);
    assert.strictEqual(agg.text.exception.type, 'accepted_risk');
    assert.strictEqual(agg.text.total, 2, 'text result kept for display');
    const plain = aggregate({ 1: file(1) }, text, ALL_ON, null);
    assert.strictEqual(plain.textTotal, 2);
    assert.strictEqual(plain.exceptionCount, undefined);
  });

  it('off targets still win over exceptions', () => {
    const ex = setException(null, { kind: 'attachment', attachmentId: '1', ...rec() });
    const agg = aggregate({ 1: file(3) }, null, { ...ALL_ON, attachments: false }, ex);
    assert.strictEqual(agg.status, 'off');
  });

  it('Rovo text summary does not count excepted issues', () => {
    const text = buildTextResult({ summary: src(1), comments: [], now: new Date(AT) });
    const ex = setException(null, { kind: 'text', ...rec('false_positive', 1) });
    const agg = aggregate({}, text, ALL_ON, ex);
    const s = summarizeIssueText([agg.text], ALL_ON);
    assert.strictEqual(s.issuesExcepted, 1);
    assert.strictEqual(s.issuesWithFindings, 0);
    assert.strictEqual(s.findingsBySeverity.medium, 0);
  });
});

describe('exception audit events', () => {
  it('records type and counts, never the reason', () => {
    const ev = buildExceptionEvent({ action: 'set', exceptionType: 'false_positive', kind: 'attachment', projectKey: 'HR', issueKey: 'HR-1', attachmentId: '10', fileName: 'a.xlsx', actor: 'acc-1', total: 3, reason: 'Kim 900101-1234567' });
    assert.strictEqual(ev.trigger, 'exception');
    assert.strictEqual(ev.result, 'exception_set');
    assert.strictEqual(ev.exceptionType, 'false_positive');
    assert.ok(!JSON.stringify(ev).includes('900101'));
    assert.ok(!('reason' in ev));
    assert.deepStrictEqual(storedEventProblems(toStoredEvent(ev)), []);
  });

  it('auto release keeps the old and new counts; text has no file fields', () => {
    const ev = buildExceptionEvent({ action: 'released', exceptionType: 'accepted_risk', kind: 'text', projectKey: 'HR', issueKey: 'HR-1', attachmentId: '10', fileName: 'x', total: 5, previousTotal: 2 });
    assert.strictEqual(ev.result, 'exception_released');
    assert.strictEqual(ev.source, 'text');
    assert.strictEqual(ev.attachmentId, null);
    assert.strictEqual(ev.fileName, null);
    assert.strictEqual(ev.actor, 'app/auto');
    assert.deepStrictEqual([ev.previousTotal, ev.total], [2, 5]);
    const back = fromStoredEvent(toStoredEvent(ev));
    assert.strictEqual(back.previousTotal, 2);
    assert.throws(() => buildExceptionEvent({ action: 'nope' }));
  });

  it('can be filtered by the new trigger and results', () => {
    const q = normalizeQuery({ trigger: 'exception', result: 'exception_released' });
    assert.strictEqual(q.trigger, 'exception');
    assert.strictEqual(q.result, 'exception_released');
  });
});
