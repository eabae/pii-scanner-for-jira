const { describe, it, before } = require('node:test');
const assert = require('node:assert');

// 화면 코드(ESM .mjs)를 동적 import로 불러 테스트한다
let f;
before(async () => {
  f = await import('../static/main/src/auditFormat.mjs');
});

const EVENT = {
  at: '2026-12-01T10:00:00.000Z', projectKey: 'HR', issueKey: 'HR-1', attachmentId: '10', fileName: '=cmd|calc.xlsx',
  actor: 'acc-1', trigger: 'manual', result: 'findings', partial: true, errorCode: null, total: 3, high: 2, medium: 0, low: 1,
  patterns: [{ id: 'common-email', name: 'Email', count: 1 }, { id: 'kr-rrn', name: 'RRN', count: 2 }],
};

describe('findingsSummary', () => {
  it('lists most frequent first', () => {
    assert.strictEqual(f.findingsSummary(EVENT.patterns), 'RRN 2, Email 1');
  });
  it('collapses the rest', () => {
    const many = [1, 2, 3, 4, 5].map((n) => ({ id: `p${n}`, name: `P${n}`, count: n }));
    assert.strictEqual(f.findingsSummary(many), 'P5 5, P4 4, P3 3 +2');
  });
  it('empty for none', () => {
    assert.strictEqual(f.findingsSummary(undefined), '');
  });
});

describe('severitySummary', () => {
  it('skips zero counts', () => {
    assert.strictEqual(f.severitySummary(EVENT), 'high 2, low 1');
  });
});

describe('toCsv', () => {
  const csv = () => f.toCsv([EVENT], { actorNames: { 'acc-1': 'Kim, "Ops"' } });
  it('has BOM, header and counts only', () => {
    const text = csv();
    assert.ok(text.startsWith('﻿time,projectKey,'));
    assert.ok(text.includes('kr-rrn:2;common-email:1') || text.includes('common-email:1;kr-rrn:2'));
  });
  it('escapes quotes/commas and neutralises formulas', () => {
    const text = csv();
    assert.ok(text.includes('"Kim, ""Ops"""'));
    assert.ok(text.includes(",'=cmd|calc.xlsx,"));
  });
  it('csvCell handles null and newlines', () => {
    assert.strictEqual(f.csvCell(null), '');
    assert.strictEqual(f.csvCell('a\nb'), '"a\nb"');
    assert.strictEqual(f.csvCell('-1'), "'-1");
  });
});

describe('dayStart/dayEnd', () => {
  it('covers the whole local day', () => {
    const s = f.dayStart('2026-12-01');
    const e = f.dayEnd('2026-12-01');
    assert.strictEqual(e - s, 24 * 60 * 60 * 1000 - 1);
    assert.strictEqual(new Date(s).getHours(), 0);
    assert.strictEqual(f.dayStart('bad'), null);
    assert.strictEqual(f.dayEnd(''), null);
  });
});
