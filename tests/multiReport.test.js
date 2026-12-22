const { describe, it, before } = require('node:test');
const assert = require('node:assert');
const fs = require('node:fs');
const path = require('node:path');
const { buildReport } = require('../src/report');
const {
  normalizeProjectKeys, projectMetrics, buildMultiReport, collectProjects, MAX_MULTI_PROJECTS,
} = require('../src/multiReport');
const { buildTextResult, toSourceResult } = require('../src/issueText');
const { setException } = require('../src/exceptions');

// 여러 프로젝트 준수 보고서 (결정 33). 가짜 값만 쓴다(실존 인물·번호 아님). 결과 어디에도 나오면 안 된다.
const RRN = '900101-1234567';
const MASKED = '900101-*******';
const SECRET_NAME = '홍길동';
const AT = '2026-12-01T00:00:00.000Z';
const NOW = Date.parse('2026-12-07T00:00:00Z');
const PERIOD = { from: Date.parse('2026-11-07T00:00:00Z'), to: NOW };
const ALL_ON = { comments: true, summary: true, description: true, attachments: true };

let fmt;
let rovo;
before(async () => {
  fmt = await import('../static/main/src/reportFormat.mjs');
  rovo = await import('../static/main/src/rovoPrompt.mjs');
});

const file = (high, medium = 0, name = 'list.xlsx') => {
  const n = high + medium;
  return {
    fileName: name, status: n ? 'findings' : 'clean', totalFindings: n,
    bySeverity: { high, medium, low: 0 },
    // 탐지 값이 섞여 들어와도 보고서가 꺼내 쓰지 않는지 본다
    byPattern: n ? { 'kr-rrn': { name: 'Resident registration no. (KR)', count: n, masked: MASKED, sample: RRN } } : {},
    masked: MASKED,
  };
};
const src = (n) => toSourceResult({ totalFindings: n, bySeverity: { high: 0, medium: n, low: 0 }, byPattern: n ? { email: { name: 'Email', count: n } } : {} }, AT);

/** 프로젝트 하나의 단일 보고서 (기존 buildReport 그대로) */
function projectReport(projectKey, { high = 0, medium = 0, unscanned = 0, text = 0, exception = false, deletions = 0, issuesTruncated = false } = {}) {
  const files = { 1: file(high, medium) };
  const attachments = [{ id: '1', filename: 'list.xlsx' }];
  for (let i = 0; i < unscanned; i++) attachments.push({ id: `u${i}`, filename: `scan-${i}.pdf` });
  attachments.push({ id: 'z', filename: 'photo.heic' }); // 지원하지 않는 형식
  const issues = [{ id: '10', key: `${projectKey}-1`, summary: `고객 ${SECRET_NAME} ${RRN}`, attachments, scan: { files } }];
  if (text) {
    const tx = buildTextResult({ description: src(text), comments: [], now: new Date(AT) });
    issues.push({ id: '11', key: `${projectKey}-2`, attachments: [], scan: { text: tx } });
  }
  if (exception) {
    const ex = setException(null, { kind: 'attachment', attachmentId: '9', type: 'false_positive', reason: `QA ${SECRET_NAME}`, by: 'acc-2', at: AT, total: 1 });
    issues.push({ id: '12', key: `${projectKey}-3`, attachments: [{ id: '9', filename: 'qa.csv' }], scan: { files: { 9: { ...file(1), exception: ex.attachments['9'] } } } });
  }
  const events = [];
  for (let i = 0; i < deletions; i++) {
    events.push({ kind: 'attachment', projectKey, issueKey: `${projectKey}-1`, fileName: 'list.xlsx', trigger: 'delete', result: 'deleted', actor: 'acc-1', at: AT });
  }
  events.push({ kind: 'scan', projectKey, issueKey: `${projectKey}-1`, fileName: 'list.xlsx', trigger: 'manual', actor: 'acc-1', at: AT, result: high ? 'findings' : 'clean', total: high });
  return buildReport({
    projectKey, period: PERIOD, settings: { scanTargets: ALL_ON }, rules: [], issues, issuesTruncated,
    events, supportedExtensions: ['.xlsx', '.pdf', '.csv'], generatedBy: 'acc-1', now: NOW,
  });
}

describe('normalizeProjectKeys', () => {
  it('uppercases, trims and removes duplicates', () => {
    assert.deepStrictEqual(normalizeProjectKeys([' hr', 'FIN', 'HR']), { ok: true, keys: ['HR', 'FIN'] });
  });
  it('rejects any invalid key (same regex as the single report)', () => {
    for (const bad of [['HR', 'bad key'], ['1AB'], ['HR"OR"1'], [42], [], null, 'HR']) {
      assert.strictEqual(normalizeProjectKeys(bad).ok, false, JSON.stringify(bad));
    }
    assert.strictEqual(normalizeProjectKeys(['HR', 'RESERVED'], { reserved: ['RESERVED'] }).code, 'invalid_project');
  });
  it('enforces the project limit (20) after de-duplication', () => {
    const keys = Array.from({ length: MAX_MULTI_PROJECTS }, (_, i) => `P${i}`);
    assert.strictEqual(MAX_MULTI_PROJECTS, 20);
    assert.strictEqual(normalizeProjectKeys([...keys, 'P0']).ok, true);
    const over = normalizeProjectKeys([...keys, 'EXTRA']);
    assert.deepStrictEqual(over, { ok: false, code: 'too_many_projects', max: 20 });
  });
});

describe('projectMetrics — same definitions as the single report', () => {
  it('counts scanned files, coverage and severity from the single report', () => {
    const r = projectReport('HR', { high: 3, medium: 1, unscanned: 1, text: 2, exception: true, deletions: 2 });
    const m = projectMetrics(r);
    // 첨부파일 4개: list(탐지), scan-0(미검사), photo.heic(지원 안 함), qa.csv(예외)
    assert.strictEqual(m.files.total, 4);
    assert.strictEqual(m.files.scannable, 3); // unsupported 제외
    assert.strictEqual(m.files.scanned, 2); // findings + excepted
    assert.strictEqual(m.files.coverage, 66.7);
    assert.deepStrictEqual(m.severity, { high: 3, medium: 1 + 2, low: 0 }); // 파일 + 본문
    assert.strictEqual(m.findingsTotal, r.status.files.findingsTotal + r.status.text.findingsTotal);
    assert.strictEqual(m.text.withFindings, r.status.text.byStatus.findings);
    assert.strictEqual(m.unscanned, r.status.unscanned);
    assert.strictEqual(m.exceptions, r.exceptions.length);
    assert.strictEqual(m.actions.deletions, 2);
    assert.strictEqual(m.partial, false);
  });
});

describe('buildMultiReport', () => {
  const reports = () => [
    projectReport('AAA', { high: 1, medium: 5 }),
    projectReport('HR', { high: 4, text: 1, deletions: 1 }),
    projectReport('FIN', { high: 4, medium: 2, unscanned: 2, exception: true }),
    projectReport('ZED', {}),
  ];

  it('totals equal the sum of the per-project rows', () => {
    const list = reports();
    const m = buildMultiReport({ reports: list, period: PERIOD, requested: 4, generatedBy: 'acc-1', now: NOW });
    const rows = list.map(projectMetrics);
    const sum = (f) => rows.reduce((a, r) => a + f(r), 0);
    assert.strictEqual(m.mode, 'multi');
    assert.strictEqual(m.totals.projects, 4);
    assert.strictEqual(m.totals.files.total, sum((r) => r.files.total));
    assert.strictEqual(m.totals.files.scanned, sum((r) => r.files.scanned));
    assert.strictEqual(m.totals.files.scannable, sum((r) => r.files.scannable));
    assert.strictEqual(m.totals.files.coverage, Math.round((m.totals.files.scanned / m.totals.files.scannable) * 1000) / 10);
    assert.deepStrictEqual(m.totals.severity, { high: 9, medium: sum((r) => r.severity.medium), low: 0 });
    assert.strictEqual(m.totals.findingsTotal, sum((r) => r.findingsTotal));
    assert.strictEqual(m.totals.text.withFindings, 1);
    assert.strictEqual(m.totals.exceptions, 1);
    assert.strictEqual(m.totals.actions.deletions, 1);
    assert.strictEqual(m.totals.files.byStatus.unsupported, 4);
    // 유형별 합계: kr-rrn이 탐지된 프로젝트 수
    const rrn = m.totals.filesByType.find((x) => x.id === 'kr-rrn');
    assert.strictEqual(rrn.projects, 3);
    assert.strictEqual(rrn.count, 1 + 5 + 4 + 4 + 2);
  });

  it('sorts rows by high-severity findings, then total findings, then key', () => {
    const m = buildMultiReport({ reports: reports(), period: PERIOD, requested: 4, now: NOW });
    assert.deepStrictEqual(m.projects.map((r) => r.projectKey), ['FIN', 'HR', 'AAA', 'ZED']);
  });

  it('reports excluded projects as a count only, never their keys', () => {
    const m = buildMultiReport({ reports: reports().slice(0, 2), period: PERIOD, requested: 4, excluded: 2, now: NOW });
    assert.strictEqual(m.excluded, 2);
    assert.strictEqual(m.projects.length, 2);
    assert.strictEqual(m.truncated, false);
  });

  it('marks truncated when projects were not collected in time or are partial', () => {
    const m = buildMultiReport({ reports: reports().slice(0, 1), period: PERIOD, requested: 3, missing: ['HR', 'HR', 'FIN'], now: NOW });
    assert.strictEqual(m.truncated, true);
    assert.deepStrictEqual(m.missing, ['HR', 'FIN']);
    const partial = buildMultiReport({ reports: [projectReport('HR', { issuesTruncated: true })], period: PERIOD, requested: 1, now: NOW });
    assert.strictEqual(partial.truncated, true);
    assert.strictEqual(partial.projects[0].partial, true);
  });

  it('handles no projects (coverage null, zero totals)', () => {
    const m = buildMultiReport({ reports: [], period: PERIOD, requested: 2, excluded: 2, now: NOW });
    assert.strictEqual(m.projects.length, 0);
    assert.strictEqual(m.totals.files.coverage, null);
    assert.strictEqual(m.totals.findingsTotal, 0);
  });

  it('contains no detected values, issue summaries, file names or exception reasons', () => {
    const m = buildMultiReport({ reports: reports(), period: PERIOD, requested: 4, generatedBy: 'acc-1', now: NOW });
    const json = JSON.stringify(m);
    for (const s of [RRN, MASKED, SECRET_NAME, 'list.xlsx', 'qa.csv', 'QA ']) assert.ok(!json.includes(s), s);
    const csv = fmt.multiReportToCsv(m);
    for (const s of [RRN, MASKED, SECRET_NAME, 'list.xlsx']) assert.ok(!csv.includes(s), s);
  });
});

describe('collectProjects — permission re-check and time budget', () => {
  it('excludes projects the user cannot view and keeps the rest in request order', async () => {
    const seen = [];
    const out = await collectProjects(['HR', 'SECRET', 'FIN'], {
      canView: async (k) => k !== 'SECRET',
      collect: async (k) => { seen.push(k); return projectReport(k, { high: 1 }); },
    });
    assert.strictEqual(out.excluded, 1);
    assert.deepStrictEqual(out.reports.map((r) => r.projectKey).sort(), ['FIN', 'HR']);
    assert.ok(!seen.includes('SECRET'), 'never collects a project without permission');
    assert.deepStrictEqual(out.missing, []);
  });

  it('treats a failing permission check as no access', async () => {
    const out = await collectProjects(['HR'], { canView: async () => { throw new Error('boom'); }, collect: async () => assert.fail('collect') });
    assert.strictEqual(out.excluded, 1);
  });

  it('stops starting projects after the budget and lists them as missing', async () => {
    let clock = 0;
    const out = await collectProjects(['A', 'B', 'C', 'D'], {
      canView: async () => true,
      collect: async (k, { deadline }) => { assert.strictEqual(deadline, 100); clock += 60; return projectReport(k); },
    }, { budgetMs: 100, concurrency: 1, now: () => clock });
    assert.deepStrictEqual(out.reports.map((r) => r.projectKey), ['A', 'B']);
    assert.deepStrictEqual(out.missing, ['C', 'D']);
    const m = buildMultiReport({ ...out, period: PERIOD, requested: 4, now: NOW });
    assert.strictEqual(m.truncated, true);
  });

  it('lists projects that failed to load separately', async () => {
    const out = await collectProjects(['A', 'B'], {
      canView: async () => true,
      collect: async (k) => { if (k === 'B') throw new Error('x'); return projectReport(k); },
    });
    assert.deepStrictEqual(out.failed, ['B']);
    assert.strictEqual(out.reports.length, 1);
  });
});

describe('multi-project CSV', () => {
  it('has a project column and one row per project in table order', () => {
    const m = buildMultiReport({
      reports: [projectReport('HR', { high: 1 }), projectReport('FIN', { high: 2, issuesTruncated: true })],
      period: PERIOD, requested: 3, excluded: 1, generatedBy: 'acc-1', now: NOW,
    });
    const csv = fmt.multiReportToCsv(m);
    assert.ok(csv.startsWith('﻿'));
    const lines = csv.slice(1).split('\r\n');
    const hi = lines.indexOf('# projects');
    assert.ok(hi > 0);
    assert.strictEqual(lines[hi + 1], fmt.MULTI_PROJECT_COLUMNS.join(','));
    assert.ok(lines[hi + 1].startsWith('projectKey,'));
    assert.ok(lines[hi + 2].startsWith('FIN,'));
    assert.ok(lines[hi + 2].endsWith(',partial'));
    assert.ok(lines[hi + 3].startsWith('HR,'));
    assert.ok(lines.some((l) => l.startsWith('excluded,1')));
    assert.ok(csv.includes('# totals'));
    assert.strictEqual(fmt.multiReportFileName(m), 'pii-report-2-projects-20261107-20261207.csv');
  });
});

describe('project selection limit', () => {
  it('does not select more than the limit', () => {
    assert.deepStrictEqual(fmt.toggleProject(['A', 'B'], 'C', 2), ['A', 'B']);
    assert.deepStrictEqual(fmt.toggleProject(['A', 'B'], 'A', 2), ['B']);
    assert.deepStrictEqual(fmt.toggleProject([], 'A', 2), ['A']);
  });
  it('select all only when the list fits', () => {
    assert.deepStrictEqual(fmt.selectAllProjects(['A', 'B', 'A'], 2), ['A', 'B']);
    assert.strictEqual(fmt.selectAllProjects(['A', 'B', 'C'], 2), null);
  });
});

describe('Ask Rovo — multi-project question', () => {
  const dict = (lang) => JSON.parse(fs.readFileSync(path.join(__dirname, `../static/main/src/${lang}.json`), 'utf8'));
  const tFor = (d) => (key, vars = {}) => {
    const s = key.split('.').reduce((o, k) => (o ? o[k] : undefined), d);
    if (typeof s !== 'string') throw new Error(`missing ${key}`);
    return s.replace(/\{\{(\w+)\}\}/g, (_, k) => String(vars[k]));
  };
  it('asks which project to handle first, with keys and period only (en/ko)', () => {
    const en = rovo.multiReportPrompt(tFor(dict('en')), { projectKeys: ['HR', 'FIN', 'HR', 'bad key', RRN], from: '2026-11-01', to: '2026-11-30' });
    assert.match(en, /Among Jira projects HR, FIN, which should we handle first/);
    assert.match(en, /2026-11-01 to 2026-11-30/);
    assert.ok(!en.includes(RRN) && !en.includes('bad key'));
    const ko = rovo.multiReportPrompt(tFor(dict('ko')), { projectKeys: ['HR', 'FIN'] });
    assert.match(ko, /Jira 프로젝트 HR, FIN 가운데 .*어디부터 처리해야 하는지와 그 이유/);
    assert.strictEqual(rovo.multiReportPrompt(tFor(dict('en')), { projectKeys: [] }), null);
  });
  it('caps the keys in the question at 20', () => {
    const keys = Array.from({ length: 25 }, (_, i) => `P${i}`);
    const q = rovo.multiReportPrompt(tFor(dict('en')), { projectKeys: keys });
    assert.ok(q.includes('P19') && !q.includes('P20'));
  });
  it('the agent prompt tells the agent to answer per project with the existing actions', () => {
    const manifest = fs.readFileSync(path.join(__dirname, '../manifest.yml'), 'utf8');
    assert.match(manifest, /Which of these projects should we handle first, and why/);
    assert.match(manifest, /call get-scan-summary once for each listed project/);
  });
});

describe('i18n parity for the multi-project report', () => {
  it('en and ko have the same report.multi / report.mode keys', () => {
    const en = JSON.parse(fs.readFileSync(path.join(__dirname, '../static/main/src/en.json'), 'utf8'));
    const ko = JSON.parse(fs.readFileSync(path.join(__dirname, '../static/main/src/ko.json'), 'utf8'));
    for (const sec of ['multi', 'mode', 'col', 'section', 'errors']) {
      assert.deepStrictEqual(Object.keys(ko.report[sec]).sort(), Object.keys(en.report[sec]).sort(), sec);
    }
  });
});
