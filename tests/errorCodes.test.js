// 이슈 속성(파일·본문 결과)에 저장하는 오류는 허용 목록의 코드만 (결정 40, threat-model T1).
// 파서·라이브러리 예외 원문은 파일 내용 일부를 담을 수 있다. 가짜 값만 쓴다.
const { describe, it } = require('node:test');
const assert = require('node:assert');
const fs = require('fs');
const path = require('path');
const { toStoredError, STORED_ERROR_CODES } = require('../src/errorCodes');
const { extractText } = require('../src/parsers');
const { buildTextResult } = require('../src/issueText');

const FAKE_RRN = '900101-1234568';
const read = (name) => fs.readFileSync(path.join(__dirname, '..', 'src', name), 'utf8');
const en = JSON.parse(fs.readFileSync(path.join(__dirname, '..', 'static', 'main', 'src', 'en.json'), 'utf8'));

describe('toStoredError: allow-listed codes only', () => {
  it('keeps known codes and an HTTP status in the screen format', () => {
    assert.strictEqual(toStoredError('download_failed (403)'), 'download_failed (403)');
    assert.strictEqual(toStoredError('encrypted'), 'encrypted');
    assert.strictEqual(toStoredError('issue_read_failed (500)'), 'issue_read_failed (500)');
    assert.strictEqual(toStoredError(null), null);
  });

  it('replaces raw exception text, even when it starts like a code', () => {
    assert.strictEqual(toStoredError(`Unexpected token near "${FAKE_RRN}"`), 'scan_failed');
    assert.strictEqual(toStoredError(`end of data at ${FAKE_RRN}`), 'scan_failed');
    assert.strictEqual(toStoredError(`encrypted ${FAKE_RRN}`), 'scan_failed');
    assert.strictEqual(toStoredError('unknown_code'), 'scan_failed');
    assert.strictEqual(toStoredError('Bad XML', 'parse_error'), 'parse_error');
    assert.strictEqual(toStoredError('Bad XML', 'not_a_code'), 'scan_failed');
  });

  it('every stored code has an English message on screen', () => {
    for (const code of STORED_ERROR_CODES) assert.ok(en.errors[code], `errors.${code}`);
  });
});

describe('stored results never keep exception text', () => {
  it('a parser exception becomes parse_error', async () => {
    // 깨진 xlsx: 라이브러리 예외 메시지는 버린다
    const r = await extractText(Buffer.from(`not a zip ${FAKE_RRN}`), 'broken.pptx');
    assert.strictEqual(r.ok, false);
    assert.ok(STORED_ERROR_CODES.has(r.error), r.error);
    assert.ok(!String(r.error).includes(FAKE_RRN));
  });

  it('an issue text error result keeps only the code', () => {
    const r = buildTextResult({ error: `TypeError: cannot read ${FAKE_RRN}` });
    assert.strictEqual(r.error, 'scan_failed');
    assert.strictEqual(buildTextResult({ error: 'issue_read_failed (500)' }).error, 'issue_read_failed (500)');
  });

  it('file summaries, the queue and scan resolvers reduce errors before storing or returning', () => {
    assert.match(read('scanService.js'), /summary\.error = toStoredError\(scan\.error\)/);
    assert.match(read('queue.js'), /error: toStoredError\(err && err\.message\)/);
    assert.doesNotMatch(read('queue.js'), /error: err\.message/);
    assert.match(read('parsers/index.js'), /toStoredError\(err && err\.message, 'parse_error'\)/);
    const idx = read('index.js');
    for (const name of ['scanAttachment', 'getScanDetail']) {
      const start = idx.indexOf(`resolver.define('${name}'`);
      const body = idx.slice(start, idx.indexOf('resolver.define(', start + 10));
      assert.doesNotMatch(body, /error: err\.message/, name);
    }
  });
});
