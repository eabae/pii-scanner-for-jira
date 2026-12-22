// deprecated @forge/api storage 대신 @forge/kvs를 쓰는지 소스로 확인한다.
// @forge/kvs는 기존 storage 모듈과 같은 Key-Value Store·Custom Entity Store를 읽고 쓰므로 키는 그대로 둔다.
const { describe, it } = require('node:test');
const assert = require('node:assert');
const fs = require('fs');
const path = require('path');

const SRC = path.join(__dirname, '..', 'src');
function jsFiles(dir) {
  return fs.readdirSync(dir, { withFileTypes: true }).flatMap((d) => {
    const p = path.join(dir, d.name);
    if (d.isDirectory()) return jsFiles(p);
    return d.name.endsWith('.js') ? [p] : [];
  });
}
const read = (name) => fs.readFileSync(path.join(SRC, name), 'utf8');

describe('Forge storage → @forge/kvs', () => {
  it('no source imports storage or startsWith from @forge/api', () => {
    for (const file of jsFiles(SRC)) {
      const src = fs.readFileSync(file, 'utf8');
      const imports = src.match(/import[^;]*from\s+'@forge\/api'/g) || [];
      for (const line of imports) {
        assert.doesNotMatch(line, /\bstorage\b|\bstartsWith\b/, `${path.relative(SRC, file)}: ${line}`);
      }
      assert.doesNotMatch(src, /\bstorage\.(get|set|delete|query|entity)\(/, path.relative(SRC, file));
    }
  });

  it('keeps the same keys as before (settings, custom-rules, scan:*)', () => {
    assert.match(read('settings.js'), /STORAGE_KEY = 'settings'/);
    assert.match(read('settings.js'), /kvs\.get\(STORAGE_KEY\)/);
    assert.match(read('customRules.js'), /STORAGE_KEY = 'custom-rules'/);
    assert.match(read('customRules.js'), /kvs\.set\(STORAGE_KEY, rules\)/);
    assert.match(read('scanService.js'), /kvs\.query\(\)\.where\('key', WhereConditions\.beginsWith\('scan:'\)\)/);
  });
});
