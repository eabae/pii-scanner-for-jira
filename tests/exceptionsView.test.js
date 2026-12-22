const { describe, it, before } = require('node:test');
const assert = require('node:assert');
const fs = require('node:fs');
const path = require('node:path');

// 화면 코드(ESM .mjs)를 동적 import로 불러 테스트한다
let v;
let rows;
let fmt;
before(async () => {
  v = await import('../static/main/src/exceptionsView.mjs');
  rows = await import('../static/main/src/issueTextRows.mjs');
  fmt = await import('../static/main/src/auditFormat.mjs');
});

const EXC = { type: 'false_positive', reason: 'QA sample', by: 'acc-1', at: '2026-12-01T00:00:00.000Z', total: 3 };

describe('exception rows on screen', () => {
  it("shows 'excepted' and keeps the last result dimmed", () => {
    const row = { id: '1', scanResult: { status: 'findings', totalFindings: 3, exception: EXC } };
    const out = v.applyException(row);
    assert.strictEqual(out.scanResult.status, 'excepted');
    assert.strictEqual(out.excepted, true);
    assert.deepStrictEqual(out.scanResult.last, { status: 'findings', totalFindings: 3 });
    assert.strictEqual(v.effectiveResult(out).status, 'findings');
    assert.strictEqual(v.canMarkException(out), true);
  });

  it('leaves off-target rows and plain rows alone', () => {
    const off = { scanResult: { status: 'off', last: { status: 'findings' } } };
    assert.strictEqual(v.applyException(off), off);
    const plain = { scanResult: { status: 'clean' } };
    assert.strictEqual(v.applyException(plain), plain);
    assert.strictEqual(v.canMarkException(plain), false);
    assert.strictEqual(v.canMarkException({ scanResult: { status: 'findings' }, isScanning: true }), false);
    assert.strictEqual(v.canMarkException({ scanResult: { status: 'findings' }, targetOff: true }), false);
  });

  it('issue text rows carry the exception from the aggregate', () => {
    const r = rows.textScanResult({ status: 'findings', total: 2, exception: EXC });
    assert.strictEqual(v.applyException({ scanResult: r }).scanResult.status, 'excepted');
    assert.strictEqual(rows.textScanResult({ status: 'clean' }).exception, undefined);
  });

  it('checks the reason like the server', () => {
    assert.strictEqual(v.reasonError('  '), 'reason_required');
    assert.strictEqual(v.reasonError('x'.repeat(201)), 'reason_too_long');
    assert.strictEqual(v.reasonError('ok'), null);
    assert.deepStrictEqual(v.withException({ status: 'findings', exception: EXC }, null), { status: 'findings' });
    assert.strictEqual(v.withException({ status: 'findings' }, EXC).exception, EXC);
  });

  it('exports exception type and counts in the audit CSV (no reason column)', () => {
    const csv = fmt.toCsv([{ at: 'x', projectKey: 'HR', trigger: 'exception', result: 'exception_released', exceptionType: 'false_positive', total: 5, previousTotal: 3 }]);
    const [head, line] = csv.replace('﻿', '').trim().split('\r\n');
    assert.ok(head.includes('exceptionType,previousTotal'));
    assert.ok(!/reason/i.test(head));
    assert.ok(line.includes('false_positive,3'));
  });
});

describe('en/ko strings for exceptions', () => {
  const load = (f) => JSON.parse(fs.readFileSync(path.join(__dirname, '..', 'static', 'main', 'src', f), 'utf8'));
  const keys = (o, p = '') => Object.entries(o).flatMap(([k, x]) => (x && typeof x === 'object' ? keys(x, `${p}${k}.`) : [`${p}${k}`]));
  it('has the same keys in both languages, including the new ones', () => {
    const en = keys(load('en.json')).sort();
    const ko = keys(load('ko.json')).sort();
    assert.deepStrictEqual(en, ko);
    for (const k of ['exception.reasonWarning', 'exception.type.false_positive', 'exception.type.accepted_risk', 'status.excepted',
      'audit.trigger.exception', 'audit.result.exception_set', 'audit.result.exception_cleared', 'audit.result.exception_released',
      'errors.reason_has_pii', 'errors.exception_forbidden']) {
      assert.ok(en.includes(k), k);
    }
  });
});
