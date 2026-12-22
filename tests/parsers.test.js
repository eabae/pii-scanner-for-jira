const { describe, it } = require('node:test');
const assert = require('node:assert');
const { extractText } = require('../src/parsers');
const { parsePdf } = require('../src/parsers/pdf');
const { makePdf } = require('../scripts/make-demo-samples');

// 모든 값은 시험용 가짜 값이다.
const PDF_LINES = ['FAKE TEST DATA', 'Email: test@example.com', 'Mobile: 010-0000-0000'];

describe('PDF parser: small files (< 4 KB)', () => {
  it('reads a PDF smaller than 4 KB with no padding', async () => {
    const pdf = makePdf(PDF_LINES);
    assert.ok(pdf.length < 4096, `test PDF should be small (${pdf.length} B)`);
    // Buffer.from(buffer)는 4KB 미만이면 Node 공용 풀의 한 조각이 된다(byteOffset ≠ 0일 수 있음)
    const pooled = Buffer.from(pdf);
    const out = await parsePdf(pooled);
    assert.match(out.text, /test@example\.com/);
    assert.strictEqual(out.warning, null);
  });

  it('reads a Buffer that is a slice of a larger buffer (byteOffset > 0)', async () => {
    const pdf = makePdf(PDF_LINES);
    const big = Buffer.concat([Buffer.alloc(1234, 0x20), pdf]);
    const slice = big.subarray(1234);
    assert.ok(slice.byteOffset > 0);
    const out = await parsePdf(slice);
    assert.match(out.text, /010-0000-0000/);
  });

  it('extractText returns ok for a small PDF', async () => {
    const ex = await extractText(Buffer.from(makePdf(PDF_LINES)), 'small.pdf');
    assert.strictEqual(ex.ok, true, ex.error);
    assert.match(ex.text, /test@example\.com/);
  });
});

describe('ZIP archives', () => {
  const JSZip = require('jszip');
  const { zipFiles, makeEncryptedZip } = require('../scripts/make-demo-samples');
  const { LIMITS } = require('../src/parsers/archive');
  const { getSupportedExtensions } = require('../src/parsers');
  const { scanText } = require('../src/engine/scanner');
  const FAKE = 'FAKE TEST DATA test@example.com 010-0000-0000';

  it('.zip is a supported extension', () => {
    assert.ok(getSupportedExtensions().includes('.zip'));
  });

  it('scans supported files inside and adds them up', async () => {
    const zip = await zipFiles([['a.txt', FAKE], ['dir/b.csv', 'x,demo.user@example.org'], ['dir/', '']]);
    const ex = await extractText(zip, 'pack.zip');
    assert.strictEqual(ex.ok, true, ex.error);
    assert.strictEqual(ex.warning, null);
    assert.strictEqual(scanText(ex.text).byPattern['common-email'].count, 2);
    assert.ok(!/a\.txt/.test(ex.text), 'file names are not part of the scanned text');
  });

  it('skips unsupported files and says so (partial)', async () => {
    const zip = await zipFiles([['a.txt', FAKE], ['photo.png', Buffer.from([0x89, 0x50, 0x4e, 0x47])], ['__MACOSX/._a.txt', 'x']]);
    const ex = await extractText(zip, 'pack.zip');
    assert.strictEqual(ex.ok, true);
    assert.strictEqual(ex.warning, 'archive_skipped:1/2');
  });

  it('nothing scannable inside → unscannable, not clean', async () => {
    const ex = await extractText(await zipFiles([['photo.png', 'png']]), 'pack.zip');
    assert.deepStrictEqual([ex.ok, ex.error], [false, 'archive_no_supported']);
  });

  it('encrypted archive → encrypted', async () => {
    const ex = await extractText(makeEncryptedZip([['a.txt', FAKE]], 'pw'), 'secret.zip');
    assert.deepStrictEqual([ex.ok, ex.error], [false, 'encrypted']);
  });

  it('encrypted entries next to plain ones → partial', async () => {
    // 암호 항목 + 일반 항목이 섞인 zip: 일반 zip 안에 암호 zip을 넣어 만든다
    const inner = makeEncryptedZip([['secret.txt', FAKE]], 'pw');
    const ex = await extractText(await zipFiles([['a.txt', FAKE], ['inner.zip', inner]]), 'mixed.zip');
    assert.strictEqual(ex.ok, true);
    assert.strictEqual(ex.warning, 'archive_skipped:1/2');
  });

  it('zip inside zip is scanned one level deep; deeper is skipped', async () => {
    const level2 = await zipFiles([['deep.txt', FAKE]]);
    const level1 = await zipFiles([['mid.txt', FAKE], ['level2.zip', level2]]);
    const top = await zipFiles([['top.txt', FAKE], ['level1.zip', level1]]);
    const ex = await extractText(top, 'nested.zip');
    assert.strictEqual(ex.ok, true);
    assert.strictEqual(scanText(ex.text).byPattern['common-email'].count, 2); // top + mid
    assert.strictEqual(ex.warning, 'archive_skipped:1/3');
  });

  it('zip bomb: total unpacked size over the limit → archive_limit', async () => {
    const zeros = Buffer.alloc(4 * 1024 * 1024, 0x30); // 4MB, 압축하면 수 KB
    const files = Array.from({ length: 6 }, (_, i) => [`f${i}.txt`, zeros]);
    const zip = await zipFiles(files);
    assert.ok(zip.length < 100 * 1024);
    assert.ok(6 * zeros.length > LIMITS.MAX_TOTAL_BYTES);
    const ex = await extractText(zip, 'bomb.zip');
    assert.deepStrictEqual([ex.ok, ex.error], [false, 'archive_limit']);
  });

  it('one entry over 5 MB unpacked is skipped (declared size is not trusted)', async () => {
    const big = Buffer.alloc(LIMITS.MAX_FILE_SIZE + 10, 0x30);
    const zip = await zipFiles([['a.txt', FAKE], ['big.txt', big]]);
    // 선언된 크기를 작게 속여도 실제로 풀면서 막는다
    const buf = Buffer.from(zip);
    const p = buf.lastIndexOf(Buffer.from([0x50, 0x4b, 0x01, 0x02]));
    buf.writeUInt32LE(100, p + 24);
    const ex = await extractText(buf, 'big.zip');
    assert.strictEqual(ex.ok, true);
    assert.strictEqual(ex.warning, 'archive_skipped:1/2');
  });

  it('too many entries → archive_limit', async () => {
    const zip = new JSZip();
    for (let i = 0; i <= LIMITS.MAX_ENTRIES; i++) zip.file(`f${i}.txt`, 'x');
    const buf = await zip.generateAsync({ type: 'nodebuffer' });
    const ex = await extractText(buf, 'many.zip');
    assert.deepStrictEqual([ex.ok, ex.error], [false, 'archive_limit']);
  });

  it('not a zip → invalid_zip', async () => {
    const ex = await extractText(Buffer.from('not a zip at all'), 'fake.zip');
    assert.deepStrictEqual([ex.ok, ex.error], [false, 'invalid_zip']);
  });
});
