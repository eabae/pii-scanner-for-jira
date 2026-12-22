// 5MB를 넘는 첨부파일은 다운로드 전에 size_exceeded(검사 불가)로 끝낸다 (결정 38).
// 수동 스캔·상세 보기·Rovo scan-attachment·보고서의 "미검사 먼저 검사"·큐 경로 모두 Jira 메타데이터 크기를 넘긴다.
const { describe, it } = require('node:test');
const assert = require('node:assert');
const fs = require('fs');
const path = require('path');
const { sizeExceeded, MAX_FILE_SIZE, extractText } = require('../src/parsers');
const { pickUnscanned } = require('../src/report');
const { buildAttachmentScanBatches } = require('../src/textBulk');
const { attachmentJobFromEvent } = require('../src/scanTargets');

const read = (name) => fs.readFileSync(path.join(__dirname, '..', 'src', name), 'utf8');
const ALL_ON = { comments: true, summary: true, description: true, attachments: true };

describe('sizeExceeded: metadata size before download', () => {
  it('is true only for a known size over 5 MB', () => {
    assert.strictEqual(MAX_FILE_SIZE, 5 * 1024 * 1024);
    assert.strictEqual(sizeExceeded(MAX_FILE_SIZE), false);
    assert.strictEqual(sizeExceeded(MAX_FILE_SIZE + 1), true);
    assert.strictEqual(sizeExceeded(String(300 * 1024 * 1024)), true); // 큐 본문에서 문자열로 올 수 있다
    assert.strictEqual(sizeExceeded(1234), false);
    // 모르면 받은 뒤 extractText가 확인한다
    for (const v of [undefined, null, '', 'abc', NaN]) assert.strictEqual(sizeExceeded(v), false, String(v));
  });

  it('extractText still refuses an oversized buffer (size unknown before download)', async () => {
    const r = await extractText(Buffer.alloc(MAX_FILE_SIZE + 1), 'a.txt');
    assert.deepStrictEqual([r.ok, r.error], [false, 'size_exceeded']);
  });
});

describe('every scan path passes the Jira size and checks it before downloading', () => {
  it('scanFile checks the size before downloadAttachment and returns unscannable', () => {
    const src = read('scanService.js');
    const body = src.slice(src.indexOf('export async function scanFile'), src.indexOf('export function toFileSummary'));
    const check = body.indexOf('sizeExceeded(size)');
    const download = body.indexOf('downloadAttachment(');
    assert.ok(check > 0 && download > check, 'size check must come before the download');
    assert.match(body, /status: 'unscannable', error: 'size_exceeded'/);
    assert.match(src, /scanAndRecord\(\{ attachmentId, fileName, size,/);
    assert.match(src, /scanFile\(attachmentId, fileName, \{ asUser, size \}\)/);
  });

  it('manual scan and detail view use the size from viewableAttachment', () => {
    const src = read('index.js');
    assert.match(src, /fileName: att\.filename, size: att\.size \}/);
    assert.match(src, /scanFile\(attachmentId, fileName, \{ asUser: true, size \}\)/);
    const scanResolver = src.slice(src.indexOf("resolver.define('scanAttachment'"), src.indexOf("resolver.define('getScanDetail'"));
    assert.match(scanResolver, /const \{ attachmentId, fileName, issueId, size \} = target;/);
    assert.match(scanResolver, /\n\s+size,\n/);
    // 보고서 "미검사 먼저 검사": 첨부 메타데이터 크기를 pickUnscanned에 넘긴다
    assert.match(src, /filename: a\.filename, size: a\.size \}/);
  });

  it('Rovo scan-attachment and the queue pass the size', () => {
    assert.match(read('agent.js'), /size: att\.size,/);
    const q = read('queue.js');
    assert.match(q, /const \{ attachmentId, issueId, fileName, size \} = body;/);
    assert.match(q, /\n\s+size, \/\/ /);
  });
});

describe('queued jobs carry the size', () => {
  it('pickUnscanned keeps the metadata size, and batches keep it in the job body', () => {
    const issues = [{ id: '10', attachments: [{ id: '1', filename: 'big.pdf', size: 300 * 1024 * 1024 }, { id: '2', filename: 'small.pdf', size: 100 }, { id: '3', filename: 'nosize.pdf' }], scan: null }];
    const p = pickUnscanned(issues, { scanTargets: ALL_ON, supportedExtensions: ['.pdf'] });
    assert.deepStrictEqual(p.files.map((f) => f.size), [300 * 1024 * 1024, 100, undefined]);
    const bodies = buildAttachmentScanBatches(p.files, { actor: 'acc-1' }).flat().map((e) => e.body);
    assert.strictEqual(bodies[0].size, 300 * 1024 * 1024);
    assert.strictEqual(bodies[1].size, 100);
    assert.ok(!('size' in bodies[2]));
    assert.strictEqual(sizeExceeded(bodies[0].size), true);
  });

  it('automatic attachment events skip oversized files and keep the size for the rest', () => {
    const settings = { scanTargets: ALL_ON };
    const big = attachmentJobFromEvent({ attachment: { id: '1', issueId: '10', fileName: 'a.pdf', size: 6 * 1024 * 1024 } }, { settings, supportedExtensions: ['.pdf'] });
    assert.strictEqual(big.skip, 'oversized');
    const ok = attachmentJobFromEvent({ attachment: { id: '2', issueId: '10', fileName: 'b.pdf', size: 1000 } }, { settings, supportedExtensions: ['.pdf'] });
    assert.strictEqual(ok.body.size, 1000);
  });
});
