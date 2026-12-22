#!/usr/bin/env node
/**
 * samples/demo/의 파일을 앱의 실제 파서(extractText)와 탐지 엔진(scanText)으로 돌려
 * 유형별 건수가 expected.json과 같은지 확인한다. 하나라도 다르면 종료 코드 1.
 *
 *   NODE_PATH=/path/to/pii-scanner-jira/node_modules node scripts/verify-demo-samples.js
 */
const fs = require('fs');
const path = require('path');
const { extractText } = require('../src/parsers');
const { scanText } = require('../src/engine/scanner');

const DEMO_DIR = path.join(__dirname, '..', 'samples', 'demo');

async function scanSample(file, packs, optIn = []) {
  const buffer = fs.readFileSync(path.join(DEMO_DIR, file));
  const ex = await extractText(buffer, path.basename(file));
  if (!ex.ok) return { error: ex.error, counts: null, size: buffer.length };
  const result = scanText(ex.text, { activePacks: packs, optInPatternIds: optIn });
  const counts = Object.fromEntries(Object.entries(result.byPattern).map(([id, p]) => [id, p.count]));
  return { error: null, counts, size: buffer.length, warning: ex.warning || null };
}

const sortObj = (o) => JSON.stringify(Object.fromEntries(Object.entries(o).sort(([a], [b]) => a.localeCompare(b))));

async function verifyAll() {
  const manifest = JSON.parse(fs.readFileSync(path.join(DEMO_DIR, 'expected.json'), 'utf-8'));
  const rows = [];
  for (const [file, { packs, optIn, expected, error }] of Object.entries(manifest)) {
    const got = await scanSample(file, packs, optIn);
    let ok;
    if (expected === null) ok = got.error !== null && (!error || got.error === error);
    else ok = got.error === null && sortObj(got.counts) === sortObj(expected);
    rows.push({ file, ok, expected, expectedError: error || null, ...got });
  }
  return rows;
}

if (require.main === module) {
  verifyAll().then((rows) => {
    for (const r of rows) {
      const got = r.error ? `error:${r.error}` : sortObj(r.counts);
      console.log(`${r.ok ? 'OK  ' : 'FAIL'} ${r.file} (${r.size} B) ${got}`);
      if (!r.ok) console.log(`     expected ${r.expected === null ? `an extraction error${r.expectedError ? ` (${r.expectedError})` : ''}` : sortObj(r.expected)}`);
    }
    const failed = rows.filter((r) => !r.ok).length;
    console.log(failed ? `${failed} sample(s) failed` : `all ${rows.length} samples match`);
    process.exit(failed ? 1 : 0);
  }).catch((err) => { console.error(err); process.exit(1); });
}

module.exports = { verifyAll, scanSample };
