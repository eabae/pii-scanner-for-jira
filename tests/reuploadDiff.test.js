const { describe, it, before } = require('node:test');
const assert = require('node:assert');
const {
  findPrevious, buildDiff, updateVersions, normalizeVersions, formatDiffCommentLine, diffForAudit, countsOf, MAX_VERSIONS_PER_NAME,
} = require('../src/reuploadDiff');
const { buildScanEvent, toStoredEvent, storedEventProblems, fromStoredEvent } = require('../src/auditEvent');
const { aggregate } = require('../src/attachmentActions');
const { setException } = require('../src/exceptions');

let view;
let fmt;
before(async () => {
  view = await import('../static/main/src/reuploadView.mjs');
  fmt = await import('../static/main/src/auditFormat.mjs');
});

const AT = '2026-12-01T00:00:00.000Z';
const summary = (counts, { name = '계약서.xlsx', status } = {}) => {
  const byPattern = Object.fromEntries(Object.entries(counts).map(([id, n]) => [id, { name: id === 'rrn' ? '주민등록번호' : id === 'email' ? '이메일' : id, count: n }]));
  const total = Object.values(counts).reduce((a, b) => a + b, 0);
  return { fileName: name, status: status || (total ? 'findings' : 'clean'), totalFindings: total, bySeverity: { high: 0, medium: total, low: 0 }, byPattern, scannedAt: AT };
};

describe('previous file with the same name', () => {
  it('compares with the largest earlier attachment ID in the same issue (live files)', () => {
    const live = { 100: summary({ rrn: 1 }), 105: summary({ rrn: 3, email: 1 }), 107: summary({ rrn: 9 }), 106: summary({ rrn: 5 }, { name: 'other.xlsx' }) };
    const prev = findPrevious({ attachmentId: '106', fileName: '계약서.xlsx', liveFiles: live });
    assert.strictEqual(prev.attachmentId, '105');
    const d = buildDiff(prev, summary({ rrn: 5 }));
    assert.deepStrictEqual(d.changes.map((c) => [c.id, c.delta]), [['rrn', 2], ['email', -1]]);
    assert.strictEqual(d.unchanged, false);
    assert.strictEqual(d.prevAttachmentId, '105');
  });

  it('uses the versions record when the previous file was deleted', () => {
    const versions = updateVersions(null, { attachmentId: '200', fileName: '계약서.xlsx', summary: summary({ rrn: 2 }) });
    const prev = findPrevious({ attachmentId: '201', fileName: '계약서.xlsx', liveFiles: {}, versions });
    assert.strictEqual(prev.attachmentId, '200');
    assert.strictEqual(buildDiff(prev, summary({ rrn: 2 })).unchanged, true);
  });

  it('needs an exact name match and an earlier file; nothing otherwise', () => {
    const live = { 300: summary({ rrn: 1 }, { name: '계약서.XLSX' }), 302: summary({ rrn: 1 }) };
    assert.strictEqual(findPrevious({ attachmentId: '301', fileName: '계약서.xlsx', liveFiles: live }), null);
    assert.strictEqual(buildDiff(null, summary({ rrn: 1 })), null);
  });

  it('does not compare with error or unscannable results', () => {
    const live = { 400: { fileName: '계약서.xlsx', status: 'error', error: 'download_failed (500)' } };
    assert.strictEqual(findPrevious({ attachmentId: '401', fileName: '계약서.xlsx', liveFiles: live }), null);
    const prev = { attachmentId: '400', counts: { rrn: 1 }, names: {} };
    assert.strictEqual(buildDiff(prev, { fileName: '계약서.xlsx', status: 'unscannable', error: 'encrypted' }), null);
    assert.strictEqual(countsOf({ status: 'clean' }).counts.rrn, undefined);
  });

  it('a clean new version shows every type going down', () => {
    const d = buildDiff({ attachmentId: '1', counts: { rrn: 2 }, names: { rrn: '주민등록번호' } }, summary({}));
    assert.deepStrictEqual(d.changes, [{ id: 'rrn', name: '주민등록번호', delta: -2 }]);
  });
});

describe('versions record (counts only)', () => {
  it('keeps the latest few versions per name, counts only', () => {
    let v = null;
    for (let i = 1; i <= 5; i++) v = updateVersions(v, { attachmentId: String(i), fileName: 'a.csv', summary: summary({ email: i }, { name: 'a.csv' }) });
    assert.deepStrictEqual(v.names['a.csv'].map((x) => x.id), ['5', '4', '3'].slice(0, MAX_VERSIONS_PER_NAME));
    assert.deepStrictEqual(Object.keys(v.names['a.csv'][0]).sort(), ['counts', 'id', 'names', 'scannedAt']);
    // 오류 결과는 기록하지 않는다
    const same = updateVersions(v, { attachmentId: '6', fileName: 'a.csv', summary: { fileName: 'a.csv', status: 'error' } });
    assert.strictEqual(same.names['a.csv'][0].id, '5');
  });

  it('drops junk from a stored value', () => {
    const v = normalizeVersions({ names: { 'a.csv': [{ id: 'x', counts: {} }, { id: '7', counts: { email: 2, 'bad id!': 3 }, names: { email: 'Email' } }] } });
    assert.deepStrictEqual(v.names['a.csv'], [{ id: '7', counts: { email: 2 }, names: { email: 'Email' }, scannedAt: null }]);
  });
});

describe('where the diff shows up', () => {
  const diff = buildDiff({ attachmentId: '105', counts: { rrn: 3, email: 1 }, names: { rrn: '주민등록번호', email: '이메일' } }, summary({ rrn: 5 }));

  it('comment line (Korean)', () => {
    assert.strictEqual(formatDiffCommentLine('계약서.xlsx', diff, 'ko'), '계약서.xlsx 새 버전(같은 이름의 직전 파일 대비): 주민등록번호 +2, 이메일 −1');
    assert.strictEqual(formatDiffCommentLine('계약서.xlsx', { ...diff, changes: [], unchanged: true }, 'ko'), '계약서.xlsx 새 버전(같은 이름의 직전 파일 대비): 변화 없음');
    assert.strictEqual(formatDiffCommentLine('계약서.xlsx', null), null);
  });

  it('audit event field (counts only) survives storage', () => {
    const ev = buildScanEvent({ summary: { ...summary({ rrn: 5 }), diff }, projectKey: 'HR', issueKey: 'HR-1', attachmentId: '106', fileName: '계약서.xlsx', trigger: 'auto', now: Date.parse(AT) });
    assert.deepStrictEqual(ev.diff, diffForAudit(diff));
    assert.deepStrictEqual(storedEventProblems(toStoredEvent(ev)), []);
    assert.deepStrictEqual(fromStoredEvent(toStoredEvent(ev)).diff, ev.diff);
    const text = buildScanEvent({ summary: { status: 'clean', diff }, projectKey: 'HR', issueKey: 'HR-1', trigger: 'auto', source: 'text' });
    assert.strictEqual(text.diff, null);
  });

  it('screen badge, audit CSV', () => {
    const v = view.diffView(diff);
    assert.deepStrictEqual([v.unchanged, v.plus, v.minus], [false, 2, 1]);
    assert.strictEqual(view.diffShort(v), '+2 −1');
    assert.deepStrictEqual(v.parts, ['주민등록번호 +2', '이메일 −1']);
    assert.strictEqual(view.diffView(null), null);
    assert.strictEqual(view.diffCsv(diff), 'rrn:+2;email:-1');
    assert.strictEqual(view.diffCsv({ prevAttachmentId: '1', changes: [], unchanged: true }), 'unchanged');
    const csv = fmt.toCsv([{ at: 'x', projectKey: 'HR', trigger: 'auto', result: 'findings', diff }]);
    assert.ok(csv.includes('reuploadDiff'));
    assert.ok(csv.includes('rrn:+2;email:-1'));
  });

  it('a new file does not inherit the previous file exception', () => {
    const ex = setException(null, { kind: 'attachment', attachmentId: '105', type: 'false_positive', reason: 'QA', by: 'acc-1', at: AT, total: 4 });
    const agg = aggregate({ 105: summary({ rrn: 3, email: 1 }), 106: { ...summary({ rrn: 5 }), diff } }, null, null, ex);
    assert.ok(agg.files['105'].exception);
    assert.strictEqual(agg.files['106'].exception, undefined);
    assert.strictEqual(agg.total, 5);
    assert.deepStrictEqual(agg.files['106'].diff, diff);
  });
});
