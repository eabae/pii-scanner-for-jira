const { describe, it, before } = require('node:test');
const assert = require('node:assert');
const { buildReport, statusSummary, actionSummary, policySummary, normalizePeriod, MAX_ACTION_ROWS } = require('../src/report');
const { aggregate } = require('../src/attachmentActions');
const { buildTextResult, toSourceResult } = require('../src/issueText');
const { setException } = require('../src/exceptions');
const { buildScanEvent, buildAttachmentEvent, buildExceptionEvent, buildSettingsEvent } = require('../src/auditEvent');

let fmt;
before(async () => { fmt = await import('../static/main/src/reportFormat.mjs'); });

const AT = '2026-12-01T00:00:00.000Z';
const NOW = Date.parse('2026-12-07T00:00:00Z');
const DAY = 24 * 3600 * 1000;
const ALL_ON = { comments: true, summary: true, description: true, attachments: true };
// 가짜 값 (실존 인물·번호 아님). 보고서 어디에도 나오면 안 된다.
const RRN = '900101-1234567';
const SUMMARY_WITH_PII = `고객 홍길동 ${RRN} 문의`;
const file = (n, id = 'rrn', sev = 'high', name = 'list.xlsx') => ({
  fileName: name, status: n ? 'findings' : 'clean', totalFindings: n,
  bySeverity: { high: sev === 'high' ? n : 0, medium: sev === 'medium' ? n : 0, low: 0 },
  byPattern: n ? { [id]: { name: id, count: n } } : {},
});
const src = (n, id = 'email') => toSourceResult({ totalFindings: n, bySeverity: { high: 0, medium: n, low: 0 }, byPattern: n ? { [id]: { name: id, count: n } } : {} }, AT);

function sampleIssues() {
  const exc = setException(null, { kind: 'attachment', attachmentId: '12', type: 'false_positive', reason: 'QA sample data', by: 'acc-2', at: AT, total: 2 });
  const exc2 = setException(null, { kind: 'text', type: 'accepted_risk', reason: 'Approved by DPO', by: 'acc-3', at: '2026-12-02T00:00:00.000Z', total: 1 });
  const text1 = buildTextResult({ summary: src(0), description: src(2), comments: [], now: new Date(AT) });
  const text2 = buildTextResult({ summary: src(1), comments: [], now: new Date(AT) });
  return [
    {
      id: '1', key: 'HR-1', summary: SUMMARY_WITH_PII,
      attachments: [{ id: '11', filename: 'a.xlsx' }, { id: '12', filename: 'b.csv' }, { id: '13', filename: 'c.png' }, { id: '14', filename: 'd.pdf' }],
      scan: aggregate({ 11: file(3), 12: file(2, 'email', 'medium', 'b.csv') }, text1, ALL_ON, exc),
    },
    { id: '2', key: 'HR-2', attachments: [], scan: aggregate({}, text2, ALL_ON, exc2) },
    { id: '3', key: 'HR-3', attachments: [{ id: '31', filename: 'e.docx' }], scan: aggregate({ 31: file(0) }, null, ALL_ON) },
  ];
}

describe('report status', () => {
  it('counts attachments and issue text by status, leaving exceptions out of findings', () => {
    const { status, exceptions } = statusSummary(sampleIssues(), { scanTargets: ALL_ON, supportedExtensions: ['.xlsx', '.csv', '.pdf', '.docx'] });
    assert.strictEqual(status.files.total, 5);
    assert.deepStrictEqual(status.files.byStatus, { findings: 1, clean: 1, unscanned: 1, unscannable: 0, error: 0, unsupported: 1, excepted: 1, off: 0 });
    assert.strictEqual(status.files.findingsTotal, 3);
    assert.deepStrictEqual(status.files.byType.map((x) => [x.id, x.count, x.files]), [['rrn', 3, 1]]);
    assert.deepStrictEqual(status.text.byStatus, { findings: 1, clean: 0, unscanned: 1, error: 0, excepted: 1, off: 0 });
    assert.strictEqual(status.text.findingsTotal, 2);
    assert.strictEqual(status.unscanned, 2);
    assert.deepStrictEqual(exceptions.map((x) => [x.issueKey, x.target, x.fileName, x.type, x.by]), [
      ['HR-2', 'text', null, 'accepted_risk', 'acc-3'],
      ['HR-1', 'attachment', 'b.csv', 'false_positive', 'acc-2'],
    ]);
  });

  it('shows turned-off targets as off', () => {
    const { status } = statusSummary(sampleIssues(), { scanTargets: { comments: false, summary: false, description: false, attachments: false } });
    assert.strictEqual(status.files.byStatus.off, 5);
    assert.strictEqual(status.text.byStatus.off, 3);
    assert.strictEqual(status.unscanned, 0);
  });
});

describe('report policy and actions', () => {
  it('summarises policy with counts only for custom rules', () => {
    const p = policySummary({ activePacks: ['kr-pipa'], disabledPatterns: ['kr-phone'], scanTargets: { comments: false } }, [
      { name: '홍길동', pattern: '홍길동', enabled: true }, { name: 'x', pattern: 'y', enabled: false },
    ]);
    assert.deepStrictEqual(p.customRules, { total: 2, enabled: 1 });
    assert.strictEqual(p.scanTargets.comments, false);
    assert.ok(!JSON.stringify(p).includes('홍길동'));
  });

  it('counts scans, deletions and exceptions; settings changes are left out', () => {
    const events = [
      buildScanEvent({ summary: file(3), projectKey: 'HR', issueKey: 'HR-1', attachmentId: '11', fileName: 'a.xlsx', trigger: 'auto', now: NOW }),
      buildScanEvent({ summary: { status: 'error', error: 'download_failed (403)' }, projectKey: 'HR', issueKey: 'HR-1', attachmentId: '11', trigger: 'manual', now: NOW }),
      buildAttachmentEvent({ action: 'deleted', projectKey: 'HR', issueKey: 'HR-1', attachmentId: '15', fileName: 'old.xlsx', actor: 'acc-1', now: NOW }),
      buildExceptionEvent({ action: 'set', exceptionType: 'false_positive', kind: 'attachment', projectKey: 'HR', issueKey: 'HR-1', attachmentId: '12', total: 2, now: NOW }),
      buildExceptionEvent({ action: 'released', exceptionType: 'false_positive', kind: 'text', projectKey: 'HR', issueKey: 'HR-2', total: 3, previousTotal: 1, now: NOW }),
      buildSettingsEvent({ action: 'settings.update', actor: 'acc-1', details: {}, now: NOW }),
    ];
    const a = actionSummary(events);
    assert.deepStrictEqual(a.counts, { scans: 2, scansWithFindings: 1, scanErrors: 1, deletions: 1, deleteFailures: 0, exceptionsSet: 1, exceptionsCleared: 0, exceptionsReleased: 1 });
    assert.strictEqual(a.rows.length, 5);
    assert.deepStrictEqual(Object.keys(a.rows[0]).sort(), ['actor', 'at', 'errorCode', 'exceptionType', 'fileName', 'issueKey', 'result', 'source', 'total', 'trigger']);
  });

  it('caps the action list', () => {
    const ev = buildScanEvent({ summary: file(1), projectKey: 'HR', issueKey: 'HR-1', attachmentId: '1', trigger: 'auto', now: NOW });
    const a = actionSummary(Array.from({ length: MAX_ACTION_ROWS + 5 }, () => ev));
    assert.strictEqual(a.rows.length, MAX_ACTION_ROWS);
    assert.strictEqual(a.counts.scans, MAX_ACTION_ROWS + 5);
    assert.strictEqual(a.truncated, true);
  });

  it('defaults to the last 30 days and caps the range', () => {
    assert.deepStrictEqual(normalizePeriod({}, NOW), { from: NOW - 30 * DAY, to: NOW });
    const p = normalizePeriod({ from: NOW - 1000 * DAY, to: NOW }, NOW);
    assert.strictEqual(p.to - p.from, 400 * DAY);
    assert.deepStrictEqual(normalizePeriod({ from: NOW, to: NOW - DAY }, NOW), { from: NOW - DAY, to: NOW });
  });
});

describe('whole report and CSV', () => {
  const build = () => buildReport({
    projectKey: 'HR', period: { from: NOW - 30 * DAY, to: NOW }, settings: { activePacks: ['kr-pipa'], disabledPatterns: [] }, rules: [],
    issues: sampleIssues(), events: [buildScanEvent({ summary: file(3), projectKey: 'HR', issueKey: 'HR-1', attachmentId: '11', fileName: '=cmd.xlsx', trigger: 'auto', now: NOW })],
    supportedExtensions: ['.xlsx', '.csv', '.pdf', '.docx'], generatedBy: 'acc-1', now: NOW,
  });

  it('has the five parts and never detected values or issue summaries', () => {
    const r = build();
    for (const k of ['policy', 'status', 'actions', 'exceptions', 'generatedAt', 'generatedBy']) assert.ok(k in r, k);
    const json = JSON.stringify(r);
    assert.ok(!json.includes(RRN));
    assert.ok(!json.includes('홍길동'));
    assert.ok(!json.includes('masked'));
  });

  it('writes one CSV with a block per section, formula-safe', () => {
    const r = build();
    const csv = fmt.reportToCsv(r, { actorNames: { 'acc-1': 'Tester' } });
    assert.ok(csv.startsWith('﻿'));
    for (const s of ['report', 'policy', 'filesByStatus', 'filesByType', 'textByStatus', 'textByType', 'unscanned', 'actionCounts', 'actions', 'exceptions']) {
      assert.ok(csv.includes(`# ${s}\r\n`), s);
    }
    assert.ok(csv.includes("'=cmd.xlsx"), 'formula cells are escaped');
    assert.ok(csv.includes('QA sample data'));
    assert.ok(csv.includes('Tester (acc-1)'));
    assert.ok(!csv.includes(RRN) && !csv.includes('홍길동'));
    assert.strictEqual(fmt.reportFileName(r), 'pii-report-HR-20261107-20261207.csv');
  });
});
