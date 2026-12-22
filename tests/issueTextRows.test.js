const { describe, it, before } = require('node:test');
const assert = require('node:assert');
const fs = require('node:fs');
const path = require('node:path');

// 화면 코드(ESM .mjs)를 동적 import로 불러 테스트한다
let f;
before(async () => {
  f = await import('../static/main/src/issueTextRows.mjs');
});

describe('issue text rows (UI)', () => {
  it('maps the aggregate text summary to a row result, unscanned when missing', () => {
    assert.deepStrictEqual(f.textScanResult(null), { status: 'unscanned' });
    const r = f.textScanResult({ status: 'findings', total: 3, byPattern: { email: { name: 'Email', count: 3 } }, summary: 0, description: 2, comments: 1, scannedAt: 'x' });
    assert.strictEqual(r.status, 'findings');
    assert.strictEqual(r.totalFindings, 3);
    assert.strictEqual(f.textSourceLine(r), 'summary 0 · description 2 · comments 1');
  });

  it('skips disabled sources in the source line', () => {
    const r = f.textScanResult({ status: 'clean', total: 0, summary: null, description: 0, comments: null });
    assert.strictEqual(f.textSourceLine(r, (k) => k.toUpperCase()), 'DESCRIPTION 0');
  });

  it('puts the text row first in each issue, keeps issues without attachments', () => {
    const files = [{ id: 'a', issueId: '1' }, { id: 'b', issueId: '2' }, { id: 'c', issueId: '1' }, { id: 'd', issueId: '9' }];
    const text = [{ id: 't:2', issueId: '2' }, { id: 't:1', issueId: '1' }, { id: 't:3', issueId: '3' }];
    assert.deepStrictEqual(f.mergeTextRows(files, text).map((r) => r.id), ['t:2', 'b', 't:1', 'a', 'c', 't:3', 'd']);
  });
});

describe('translations', () => {
  it('en and ko have identical keys', () => {
    const keys = (o, p = '') => Object.entries(o).flatMap(([k, v]) => (v && typeof v === 'object' ? keys(v, `${p}${k}.`) : [`${p}${k}`])).sort();
    const read = (n) => JSON.parse(fs.readFileSync(path.join(__dirname, '../static/main/src', n), 'utf8'));
    assert.deepStrictEqual(keys(read('en.json')), keys(read('ko.json')));
  });
});
