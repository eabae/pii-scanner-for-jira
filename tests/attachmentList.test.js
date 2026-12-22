const { describe, it } = require('node:test');
const assert = require('node:assert');
const { toAttachmentList } = require('../src/attachmentList');

const PROP = 'pii-scan';
const issue = (id, key, attachments, prop) => ({
  id, key,
  fields: { summary: `요약 ${key}`, attachment: attachments },
  properties: prop === undefined ? {} : { [PROP]: prop },
});
const att = (id, filename) => ({ id, filename, mimeType: 'text/plain', size: 10, created: '2026-12-01T00:00:00.000+0900', author: { displayName: '테스트 사용자' } });

describe('toAttachmentList', () => {
  it('파일별 결과를 이슈 속성에서 붙이고, 없으면 미검사', () => {
    const files = { 501: { status: 'findings', totalFindings: 2, byPattern: { email: { count: 2 } } } };
    const out = toAttachmentList([issue('100', 'TEST-1', [att(501, 'a.txt'), att(502, 'b.txt')], { files })], PROP);
    assert.strictEqual(out.attachments.length, 2);
    assert.deepStrictEqual(out.attachments[0].scanResult, files[501]);
    assert.deepStrictEqual(out.attachments[1].scanResult, { status: 'unscanned' });
    assert.strictEqual(out.attachments[0].id, '501');
    assert.strictEqual(out.attachments[0].issueId, '100');
    assert.strictEqual(out.attachments[0].issueKey, 'TEST-1');
    assert.deepStrictEqual(out.perIssue, ['TEST-1:2']);
  });

  it('첨부파일이 없는 이슈도 본문 결과 행을 돌려준다', () => {
    const text = { status: 'findings', total: 1 };
    const out = toAttachmentList([issue('101', 'TEST-2', [], { text })], PROP);
    assert.deepStrictEqual(out.attachments, []);
    assert.deepStrictEqual(out.issues, [{ id: '101', key: 'TEST-2', summary: '요약 TEST-2', text }]);
  });

  it('속성·필드가 비어 있어도 깨지지 않는다', () => {
    const out = toAttachmentList([{ id: 7, key: 'X-1', fields: {} }, null].filter(Boolean), PROP);
    assert.deepStrictEqual(out.attachments, []);
    assert.strictEqual(out.issues[0].text, null);
    assert.deepStrictEqual(toAttachmentList(undefined, PROP), { attachments: [], issues: [], perIssue: [] });
  });
});
