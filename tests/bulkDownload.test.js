const { describe, it, before } = require('node:test');
const assert = require('node:assert');
const { normalizeDownloadAudit, verifyDownloadTargets, toDownloadAuditInputs, MAX_BULK_DOWNLOAD } = require('../src/bulkDownload');
const { buildAttachmentEvent, toStoredEvent, fromStoredEvent, storedEventProblems, normalizeQuery } = require('../src/auditEvent');

// 화면 코드(ESM .mjs)를 동적 import로 불러 테스트한다. 값은 모두 가짜.
let f;
before(async () => {
  f = await import('../static/main/src/bulkDownload.mjs');
});

const MB = 1024 * 1024;
const row = (id, extra = {}) => ({ id: String(id), issueId: '10001', issueKey: 'DEMO-1', fileName: `file-${id}.pdf`, size: 1000, _kind: 'item', ...extra });

describe('bulk download: selection filter', () => {
  it('drops issue-text rows, scanning/deleting rows, group headers, non-numeric and duplicate ids', () => {
    const picked = f.selectDownloadable([
      row(1), row(2, { _text: true, id: 't:10001' }), row(3, { isScanning: true }), row(4, { isDeleting: true }),
      { _kind: 'group', id: 'g:DEMO-1' }, row('abc'), row(1), null, row(5),
    ]);
    assert.deepStrictEqual(picked.map((a) => a.id), ['1', '5']);
  });
});

describe('bulk download: limits', () => {
  it('passes within limits and reports total size', () => {
    const r = f.checkBulkLimits([row(1, { size: 2 * MB }), row(2, { size: 3 * MB })]);
    assert.strictEqual(r.ok, true);
    assert.strictEqual(r.count, 2);
    assert.strictEqual(r.totalBytes, 5 * MB);
  });
  it('skips single files over the per-file limit but keeps the rest', () => {
    const r = f.checkBulkLimits([row(1, { size: 26 * MB }), row(2, { size: MB })]);
    assert.strictEqual(r.ok, true);
    assert.deepStrictEqual(r.tooLarge.map((a) => a.id), ['1']);
    assert.deepStrictEqual(r.files.map((a) => a.id), ['2']);
  });
  it('rejects too many files and too large totals', () => {
    const many = Array.from({ length: f.BULK_LIMITS.maxFiles + 1 }, (_, i) => row(i + 1));
    assert.deepStrictEqual(f.checkBulkLimits(many).reasons, ['too_many_files']);
    const big = Array.from({ length: 9 }, (_, i) => row(i + 1, { size: 24 * MB })); // 216MB
    assert.deepStrictEqual(f.checkBulkLimits(big).reasons, ['too_large_total']);
    assert.deepStrictEqual(f.checkBulkLimits([row(1, { size: 30 * MB })]).reasons, ['nothing_to_download']);
  });
  it('server cap matches the UI file cap', () => {
    assert.strictEqual(MAX_BULK_DOWNLOAD, f.BULK_LIMITS.maxFiles);
  });
});

describe('bulk download: zip entry names', () => {
  it('cleans path traversal, separators, control and reserved characters', () => {
    assert.strictEqual(f.safeFileName('../../etc/passwd'), 'passwd');
    assert.strictEqual(f.safeFileName('..\\..\\win.ini'), 'win.ini');
    assert.strictEqual(f.safeFileName('..'), 'file');
    assert.strictEqual(f.safeFileName(''), 'file');
    assert.strictEqual(f.safeFileName('a<b>c:d"e|f?g*.txt'), 'a_b_c_d_e_f_g_.txt');
    assert.strictEqual(f.safeFileName('tab\tname\u0000.csv'), 'tab_name_.csv');
    assert.strictEqual(f.safeFileName('  .hidden. '), 'hidden');
    assert.strictEqual(f.safeFileName('CON.txt'), '_CON.txt');
    assert.strictEqual(f.safeFileName('고객명단.xlsx'), '고객명단.xlsx');
    const long = f.safeFileName(`${'a'.repeat(300)}.docx`);
    assert.ok(long.length <= 180 && long.endsWith('.docx'));
  });
  it('uses <issue key>/<file name> and numbers collisions case-insensitively', () => {
    const names = f.zipEntryNames([
      { issueKey: 'DEMO-1', fileName: 'report.pdf' },
      { issueKey: 'DEMO-1', fileName: 'REPORT.pdf' },
      { issueKey: 'DEMO-1', fileName: 'sub/report.pdf' },
      { issueKey: 'DEMO-2', fileName: 'report.pdf' },
      { issueKey: '../x', fileName: 'a' },
    ]);
    assert.deepStrictEqual(names, ['DEMO-1/report.pdf', 'DEMO-1/REPORT (2).pdf', 'DEMO-1/report (3).pdf', 'DEMO-2/report.pdf', '_unknown/a']);
    for (const n of names) assert.ok(!n.split('/').includes('..') && !n.startsWith('/'));
  });
  it('names the zip pii-attachments-<project>-YYYYMMDD.zip', () => {
    assert.strictEqual(f.zipFileName('DEMO', new Date(2026, 11, 5)), 'pii-attachments-DEMO-20261205.zip');
    assert.strictEqual(f.zipFileName('../x', new Date(2026, 0, 31)), 'pii-attachments-X-20260131.zip');
  });
});

describe('bulk download: fetch helpers', () => {
  it('maps HTTP status to failure codes', () => {
    assert.strictEqual(f.fetchFailureCode(200), null);
    assert.strictEqual(f.fetchFailureCode(403), 'download_forbidden');
    assert.strictEqual(f.fetchFailureCode(404), 'attachment_not_found');
    assert.strictEqual(f.fetchFailureCode(500), 'download_failed (500)');
  });
  it('rejects oversized or size-mismatched responses', () => {
    assert.strictEqual(f.receivedSizeCode(1000, 1000), null);
    assert.strictEqual(f.receivedSizeCode(1000, 0), null);
    assert.strictEqual(f.receivedSizeCode(1500, 1000), 'download_size_mismatch');
    assert.strictEqual(f.receivedSizeCode(26 * MB, 26 * MB), 'file_too_large');
  });
  it('builds the content path only for numeric ids', () => {
    assert.strictEqual(f.attachmentContentPath('123'), '/rest/api/3/attachment/content/123?redirect=false');
    assert.throws(() => f.attachmentContentPath('1/../2'));
  });
  it('sends only ids to the audit resolver', () => {
    const p = f.auditPayload('DEMO', [row(7)]);
    assert.deepStrictEqual(p, { projectKey: 'DEMO', targets: [{ attachmentId: '7', issueId: '10001' }] });
  });
});

describe('bulk download: zip writer', () => {
  it('computes crc32', () => {
    assert.strictEqual(f.crc32(new TextEncoder().encode('hello')), 0x3610a686);
  });
  it('writes a valid STORE zip with UTF-8 names', () => {
    const enc = new TextEncoder();
    const entries = [{ name: 'DEMO-1/가짜.txt', bytes: enc.encode('fake data 1') }, { name: 'DEMO-2/b.csv', bytes: enc.encode('x,y\n') }];
    const buf = Buffer.concat(f.buildZipParts(entries, new Date(2026, 11, 15, 10, 30, 0)).map((p) => Buffer.from(p)));
    const eocd = buf.length - 22;
    assert.strictEqual(buf.readUInt32LE(eocd), 0x06054b50);
    assert.strictEqual(buf.readUInt16LE(eocd + 10), 2);
    let p = buf.readUInt32LE(eocd + 16);
    for (const e of entries) {
      assert.strictEqual(buf.readUInt32LE(p), 0x02014b50);
      assert.strictEqual(buf.readUInt16LE(p + 8) & 0x0800, 0x0800);
      const nameLen = buf.readUInt16LE(p + 28);
      assert.strictEqual(buf.slice(p + 46, p + 46 + nameLen).toString('utf8'), e.name);
      const local = buf.readUInt32LE(p + 42);
      assert.strictEqual(buf.readUInt32LE(local), 0x04034b50);
      const dataStart = local + 30 + buf.readUInt16LE(local + 26);
      const size = buf.readUInt32LE(local + 18);
      assert.deepStrictEqual(new Uint8Array(buf.slice(dataStart, dataStart + size)), e.bytes);
      assert.strictEqual(buf.readUInt32LE(p + 16), f.crc32(e.bytes));
      p += 46 + nameLen;
    }
  });
});

describe('bulk download: server audit', () => {
  it('validates the request', () => {
    assert.deepStrictEqual(normalizeDownloadAudit({ projectKey: 'demo!', targets: [] }), { ok: false, code: 'invalid_project' });
    assert.strictEqual(normalizeDownloadAudit({ projectKey: 'DEMO', targets: [] }).code, 'invalid_target');
    const many = Array.from({ length: 51 }, (_, i) => ({ attachmentId: String(i + 1), issueId: 'DEMO-1' }));
    assert.strictEqual(normalizeDownloadAudit({ projectKey: 'DEMO', targets: many }).code, 'too_many_targets');
    const r = normalizeDownloadAudit({ projectKey: 'demo', targets: [{ attachmentId: '1', issueId: 'DEMO-1' }, { attachmentId: '1', issueId: 'DEMO-1' }, { attachmentId: 'x', issueId: 'DEMO-1' }] });
    assert.strictEqual(r.projectKey, 'DEMO');
    assert.deepStrictEqual(r.targets, [{ attachmentId: '1', issueId: 'DEMO-1' }]);
    assert.deepStrictEqual(r.invalid, [{ attachmentId: 'x', ok: false, code: 'invalid_target' }]);
  });

  it('verifies issue, project and attachment membership with one read per issue', async () => {
    const reads = [];
    const readIssue = async (id) => {
      reads.push(id);
      if (id === 'DEMO-1') return { id: '10001', key: 'DEMO-1', projectKey: 'DEMO', fileNames: new Map([['1', 'a.pdf'], ['2', 'b.pdf']]) };
      if (id === 'OTHER-1') return { id: '20001', key: 'OTHER-1', projectKey: 'OTHER', fileNames: new Map([['9', 'c.pdf']]) };
      if (id === 'BOOM-1') throw new Error('boom');
      return null;
    };
    const res = await verifyDownloadTargets([
      { attachmentId: '1', issueId: 'DEMO-1' }, { attachmentId: '2', issueId: 'DEMO-1' }, { attachmentId: '3', issueId: 'DEMO-1' },
      { attachmentId: '9', issueId: 'OTHER-1' }, { attachmentId: '5', issueId: 'HIDDEN-1' }, { attachmentId: '6', issueId: 'BOOM-1' },
    ], 'DEMO', readIssue);
    assert.deepStrictEqual(res.map((r) => r.ok || r.code), [true, true, 'attachment_not_found', 'project_mismatch', 'issue_not_found', 'issue_not_found']);
    assert.strictEqual(reads.filter((x) => x === 'DEMO-1').length, 1);

    const inputs = toDownloadAuditInputs(res, 'acc-123');
    assert.deepStrictEqual(inputs, [
      { action: 'downloaded', projectKey: 'DEMO', issueKey: 'DEMO-1', issueId: '10001', attachmentId: '1', fileName: 'a.pdf', actor: 'acc-123', fileCount: 2 },
      { action: 'downloaded', projectKey: 'DEMO', issueKey: 'DEMO-1', issueId: '10001', attachmentId: '2', fileName: 'b.pdf', actor: 'acc-123', fileCount: 2 },
    ]);
  });

  it('builds a downloaded audit event with ids, names and counts only', () => {
    const ev = buildAttachmentEvent({ action: 'downloaded', projectKey: 'DEMO', issueKey: 'DEMO-1', issueId: '10001', attachmentId: '1', fileName: 'a.pdf', actor: 'acc-123', fileCount: 2, now: 1765000000000 });
    assert.strictEqual(ev.kind, 'attachment');
    assert.strictEqual(ev.result, 'downloaded');
    assert.strictEqual(ev.trigger, 'download');
    assert.strictEqual(ev.action, 'downloaded');
    assert.strictEqual(ev.fileCount, 2);
    assert.strictEqual(ev.total, 0);
    assert.deepStrictEqual(ev.patterns, []);
    assert.strictEqual(ev.errorCode, null);
    const stored = toStoredEvent(ev);
    assert.deepStrictEqual(storedEventProblems(stored), []);
    const back = fromStoredEvent(stored);
    assert.strictEqual(back.fileCount, 2);
    assert.strictEqual(back.fileName, 'a.pdf');
    // 삭제 이벤트에는 fileCount가 없다
    assert.strictEqual(fromStoredEvent(toStoredEvent(buildAttachmentEvent({ action: 'deleted', projectKey: 'DEMO', attachmentId: '1' }))).fileCount, null);
  });

  it('lets the audit log filter by downloaded / download', () => {
    const q = normalizeQuery({ result: 'downloaded', trigger: 'download' });
    assert.strictEqual(q.result, 'downloaded');
    assert.strictEqual(q.trigger, 'download');
  });
});
