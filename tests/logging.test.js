const { describe, it } = require('node:test');
const assert = require('node:assert');
const fs = require('node:fs');
const path = require('node:path');

// 운영 로그 기준: 응답·컨텍스트 전체를 찍지 않는다. 화면은 개발 빌드에서만 console.log, 오류는 console.error로 남긴다.
const ROOT = path.join(__dirname, '..');
function sources(dir, exts) {
  const out = [];
  for (const e of fs.readdirSync(dir, { withFileTypes: true })) {
    const p = path.join(dir, e.name);
    if (e.isDirectory()) out.push(...sources(p, exts));
    else if (exts.some(x => e.name.endsWith(x))) out.push(p);
  }
  return out;
}
const BACKEND = sources(path.join(ROOT, 'src'), ['.js']);
const FRONTEND = sources(path.join(ROOT, 'static/main/src'), ['.js', '.jsx', '.mjs']);
const lines = (file) => fs.readFileSync(file, 'utf8').split('\n').map((text, i) => ({ file: path.relative(ROOT, file), line: i + 1, text }));

describe('디버그 로그', () => {
  it('console.log·info·debug로 JSON 전체를 찍지 않는다', () => {
    const bad = [...BACKEND, ...FRONTEND].flatMap(lines)
      .filter(l => /console\.(log|info|debug)\(/.test(l.text) && /JSON\.stringify|req\.context|\bcontext\)/.test(l.text));
    assert.deepStrictEqual(bad.map(l => `${l.file}:${l.line}`), []);
  });

  it('화면 코드의 console.log는 개발 빌드에서만', () => {
    const bad = FRONTEND.flatMap(lines)
      .filter(l => /console\.(log|info|debug)\(/.test(l.text) && !/process\.env\.NODE_ENV !== 'production'/.test(l.text));
    assert.deepStrictEqual(bad.map(l => `${l.file}:${l.line}`), []);
  });
});
