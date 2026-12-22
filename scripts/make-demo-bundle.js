#!/usr/bin/env node
/**
 * 데모 데이터 버튼용 샘플 파일 묶음 생성기 → src/demoFiles.js (결정 27)
 *
 * Forge 함수 번들은 JS 모듈만 확실히 담긴다(samples/ 폴더의 파일을 실행 중에 fs로 읽을 수 없다).
 * 그래서 데모 이슈에 붙일 samples/demo 파일을 base64 문자열로 JS 모듈에 넣는다. 모두 가짜 값이다.
 * tests/demoData.test.js가 이 모듈이 samples/demo 파일과 바이트 단위로 같은지 확인한다.
 *
 * 사용:
 *   node scripts/make-demo-bundle.js          # src/demoFiles.js 다시 쓰기
 *   node scripts/make-demo-bundle.js --check  # 다르면 종료 코드 1
 */
const fs = require('fs');
const path = require('path');
const { demoFileNames } = require('../src/demoData');

const ROOT = path.join(__dirname, '..');
const DEMO_DIR = path.join(ROOT, 'samples', 'demo');
const OUT = path.join(ROOT, 'src', 'demoFiles.js');

function render() {
  const lines = [
    '/**',
    ' * 자동 생성 파일 — 고치지 말 것. node scripts/make-demo-bundle.js 로 다시 만든다.',
    ' * samples/demo의 가짜 샘플 파일(시험용 가짜 값만)을 base64로 담는다. 데모 데이터 버튼이 첨부파일로 올린다.',
    ' */',
    'const DEMO_FILES = {',
  ];
  for (const name of demoFileNames()) {
    const b64 = fs.readFileSync(path.join(DEMO_DIR, name)).toString('base64');
    lines.push(`  ${JSON.stringify(name)}: ${JSON.stringify(b64)},`);
  }
  lines.push('};', '', 'module.exports = { DEMO_FILES };', '');
  return lines.join('\n');
}

if (require.main === module) {
  const text = render();
  if (process.argv.includes('--check')) {
    const same = fs.existsSync(OUT) && fs.readFileSync(OUT, 'utf8') === text;
    console.log(same ? 'src/demoFiles.js is up to date' : 'src/demoFiles.js is out of date: run node scripts/make-demo-bundle.js');
    process.exit(same ? 0 : 1);
  }
  fs.writeFileSync(OUT, text);
  console.log(`wrote ${path.relative(ROOT, OUT)} (${demoFileNames().length} files, ${text.length} bytes)`);
}

module.exports = { render };
