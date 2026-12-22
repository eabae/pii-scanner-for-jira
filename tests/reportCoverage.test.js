const { describe, it, before } = require('node:test');
const assert = require('node:assert');
const {
  buildReport, coverageSummary, addCoverage, pickUnscanned, statusSummary, LOW_COVERAGE_PCT,
} = require('../src/report');
const { buildMultiReport } = require('../src/multiReport');
const { buildAttachmentScanBatches, buildBackfillBatches, MAX_QUEUE_FILES, QUEUE_BATCH, MAX_DELAY_SECONDS } = require('../src/textBulk');

// 보고서 검사 비율·미검사 안내 (결정 34). 가짜 값만 쓴다(실존 인물·번호 아님). 결과 어디에도 나오면 안 된다.
const RRN = '900101-1234567';
const MASKED = '900101-*******';
const SECRET_NAME = '홍길동';
const AT = '2026-12-01T00:00:00.000Z';
const NOW = Date.parse('2026-12-07T00:00:00Z');
const PERIOD = { from: Date.parse('2026-11-07T00:00:00Z'), to: NOW };
const ALL_ON = { comments: true, summary: true, description: true, attachments: true };
const EXT = ['.pdf', '.xlsx', '.csv'];

let fmt;
before(async () => { fmt = await import('../static/main/src/reportFormat.mjs'); });

const found = (n = 1) => ({
  fileName: 'list.xlsx', status: 'findings', totalFindings: n, bySeverity: { high: n, medium: 0, low: 0 },
  byPattern: { 'kr-rrn': { name: 'RRN', count: n, masked: MASKED, sample: RRN } }, masked: MASKED,
});
const clean = { fileName: 'ok.pdf', status: 'clean', totalFindings: 0 };
const textClean = { status: 'clean', total: 0 };

/**
 * 첨부: 검사함 3(탐지·깨끗·예외), 미검사 2(pdf), 오류 1, 지원 안 함 1(heic, 분모 제외)
 * 본문: 검사함 1(깨끗), 미검사 2
 * → 검사함 4 / 대상 (6 + 3) = 44.4%
 */
function sampleIssues() {
  return [
    {
      id: '100', key: 'HR-1', summary: `고객 ${SECRET_NAME} ${RRN}`,
      attachments: [
        { id: '1', filename: 'list.xlsx' }, { id: '2', filename: 'ok.pdf' }, { id: '3', filename: 'new.pdf' },
        { id: '4', filename: 'photo.heic' }, { id: '5', filename: 'broken.pdf' },
      ],
      scan: { files: { 1: found(2), 2: clean, 5: { status: 'error', error: 'parse' } }, text: textClean },
    },
    { id: '101', key: 'HR-2', attachments: [{ id: '6', filename: `${SECRET_NAME}.pdf` }], scan: null },
    {
      id: '102', key: 'HR-3', attachments: [{ id: '7', filename: 'qa.csv' }],
      scan: { files: { 7: { ...found(1), exception: { type: 'false_positive', reason: 'QA', by: 'acc-2', at: AT, total: 1 } } } },
    },
  ];
}

const report = (issues = sampleIssues(), scanTargets = ALL_ON) => buildReport({
  projectKey: 'HR', period: PERIOD, settings: { scanTargets, activePacks: ['kr'] }, rules: [],
  issues, events: [], supportedExtensions: EXT, generatedBy: 'acc-1', now: NOW,
});

describe('coverageSummary — 비율 계산', () => {
  it('첨부+본문 검사 비율, 지원 안 함·꺼짐은 분모에서 뺀다', () => {
    const c = report().coverage;
    assert.strictEqual(c.scannable, 9);
    assert.strictEqual(c.scanned, 4);
    assert.strictEqual(c.pct, 44.4);
    assert.strictEqual(c.unscannedFiles, 2);
    assert.strictEqual(c.unscannedText, 2);
    assert.strictEqual(c.incomplete, true);
    assert.strictEqual(c.low, true);
  });

  it('내림이라 미검사가 하나라도 있으면 100%로 보이지 않는다', () => {
    const issues = [];
    for (let i = 0; i < 2000; i++) issues.push({ id: String(1000 + i), key: `HR-${i}`, attachments: [], scan: { text: textClean } });
    issues.push({ id: '9999', key: 'HR-X', attachments: [], scan: null });
    const c = report(issues).coverage;
    assert.strictEqual(c.pct, 99.9);
    assert.strictEqual(c.incomplete, true);
  });

  it('모두 검사하면 100%, 미완료 아님. 대상이 없으면 null', () => {
    const c = report([{ id: '1', key: 'HR-1', attachments: [{ id: '2', filename: 'ok.pdf' }], scan: { files: { 2: clean }, text: textClean } }]).coverage;
    assert.deepStrictEqual([c.pct, c.incomplete, c.low], [100, false, false]);
    const none = coverageSummary(statusSummary([], { scanTargets: ALL_ON }).status);
    assert.deepStrictEqual([none.pct, none.incomplete, none.low], [null, false, false]);
  });

  it('첨부 대상을 끄면 첨부는 분모에서 빠진다', () => {
    const c = report(sampleIssues(), { ...ALL_ON, attachments: false }).coverage;
    assert.strictEqual(c.scannable, 3);
    assert.strictEqual(c.unscannedFiles, 0);
    assert.strictEqual(c.unscannedText, 2);
  });

  it('오류만 있으면 미완료는 아니지만 비율은 낮음', () => {
    const c = report([{ id: '1', key: 'HR-1', attachments: [{ id: '5', filename: 'b.pdf' }], scan: { files: { 5: { status: 'error' } }, text: textClean } }]).coverage;
    assert.strictEqual(c.incomplete, false);
    assert.strictEqual(c.low, true);
    assert.strictEqual(LOW_COVERAGE_PCT, 100);
  });

  it('addCoverage는 건수를 더하고 비율을 다시 계산한다', () => {
    const a = { scanned: 1, scannable: 2, unscannedFiles: 1, unscannedText: 0 };
    const b = { scanned: 3, scannable: 3, unscannedFiles: 0, unscannedText: 0 };
    const c = addCoverage(a, b);
    assert.deepStrictEqual([c.pct, c.scanned, c.scannable, c.incomplete, c.low], [80, 4, 5, true, true]);
    assert.strictEqual(addCoverage(null, null).pct, null);
  });
});

describe('경고 표시 조건 (reportFormat)', () => {
  it('미검사·이전 기준이 있을 때만 경고 줄', () => {
    assert.deepStrictEqual(fmt.coverageNotice(report().coverage), { pct: '44.4%', files: 2, text: 2, staleFiles: 0, staleText: 0, unscanned: 4, stale: 0 });
    assert.strictEqual(fmt.coverageNotice({ pct: 90, unscannedFiles: 0, unscannedText: 0 }), null);
    assert.strictEqual(fmt.coverageNotice(undefined), null);
  });

  it('formatPct', () => {
    assert.strictEqual(fmt.formatPct(82), '82%');
    assert.strictEqual(fmt.formatPct(null), '-');
    assert.strictEqual(fmt.formatPct(undefined), '-');
  });

  it('isLowCoverage: 서버 low 우선, 없으면 100% 미만', () => {
    assert.strictEqual(fmt.isLowCoverage({ pct: 99.9 }), true);
    assert.strictEqual(fmt.isLowCoverage({ pct: 100 }), false);
    assert.strictEqual(fmt.isLowCoverage({ pct: null }), false);
    assert.strictEqual(fmt.isLowCoverage({ pct: 50, low: false }), false);
    assert.strictEqual(fmt.isLowCoverage(null), false);
  });

  it('queueRemainder: 찾은 수 − 넣은 수', () => {
    assert.deepStrictEqual(fmt.queueRemainder({ found: { files: 250, text: 3 }, queued: { files: 200, text: 3 } }), { files: 50, text: 0 });
    assert.deepStrictEqual(fmt.queueRemainder({}), { files: 0, text: 0 });
  });
});

describe('CSV 필드', () => {
  const label = (kind, key, extra) => (kind === 'coverage' && key === 'incomplete' ? `incomplete(${extra})` : key);

  it('단일 보고서 report 섹션에 scanCoverage·incomplete, 참고에 안내', () => {
    const csv = fmt.reportToCsv(report(), { label });
    assert.match(csv, /\r\nscanCoverage,44\.4\r\n/);
    assert.match(csv, /\r\nincomplete,incomplete\(44\.4%\)\r\n/);
    assert.match(csv, /note,reflectsScanned/);
  });

  it('모두 검사했으면 complete, 안내 없음', () => {
    const r = report([{ id: '1', key: 'HR-1', attachments: [], scan: { text: textClean } }]);
    const csv = fmt.reportToCsv(r, { label });
    assert.match(csv, /\r\nscanCoverage,100\r\n/);
    assert.match(csv, /\r\nincomplete,complete\r\n/);
    assert.doesNotMatch(csv, /reflectsScanned/);
  });

  it('여러 프로젝트 CSV: 합계 비율·완료 여부, 프로젝트 열 scanCoverage·lowCoverage', () => {
    const full = report([{ id: '1', key: 'OK-1', attachments: [], scan: { text: textClean } }]);
    full.projectKey = 'OK';
    const multi = buildMultiReport({ reports: [report(), full], period: PERIOD, requested: 2, generatedBy: 'acc-1', now: NOW });
    assert.strictEqual(multi.totals.coverage.scanned, 5);
    assert.strictEqual(multi.totals.coverage.scannable, 10);
    assert.strictEqual(multi.totals.coverage.pct, 50);
    const hr = multi.projects.find((x) => x.projectKey === 'HR');
    const ok = multi.projects.find((x) => x.projectKey === 'OK');
    assert.strictEqual(hr.coverage.low, true);
    assert.strictEqual(ok.coverage.low, false);

    const csv = fmt.multiReportToCsv(multi, { label });
    const lines = csv.split('\r\n');
    assert.ok(lines.includes('scanCoverage,50'));
    assert.ok(lines.includes('incomplete,incomplete(50%)'));
    const cols = fmt.MULTI_PROJECT_COLUMNS;
    const hrLine = lines.find((l) => l.startsWith('HR,')).split(',');
    const okLine = lines.find((l) => l.startsWith('OK,')).split(',');
    assert.strictEqual(hrLine[cols.indexOf('scanCoverage')], '44.4');
    assert.strictEqual(hrLine[cols.indexOf('lowCoverage')], 'low');
    assert.strictEqual(okLine[cols.indexOf('lowCoverage')], '');
    assert.strictEqual(hrLine.length, cols.length);
  });

  it('탐지 값·이슈 제목·마스킹 값은 어디에도 없다', () => {
    const r = report();
    const multi = buildMultiReport({ reports: [r], period: PERIOD, requested: 1, now: NOW });
    const all = [JSON.stringify(r), JSON.stringify(multi), fmt.reportToCsv(r), fmt.multiReportToCsv(multi)].join('\n');
    for (const bad of [RRN, MASKED]) assert.ok(!all.includes(bad), bad);
    assert.ok(!JSON.stringify(r.coverage).includes(SECRET_NAME));
  });
});

describe('pickUnscanned — 대기열 대상', () => {
  it('statusSummary의 미검사와 같은 것만 고른다', () => {
    const p = pickUnscanned(sampleIssues(), { scanTargets: ALL_ON, supportedExtensions: EXT });
    assert.deepStrictEqual(p.files.map((f) => f.attachmentId), ['3', '6']);
    assert.deepStrictEqual(p.textIssueIds, ['101', '102']);
    assert.deepStrictEqual(p.found, { files: 2, text: 2 });
    assert.deepStrictEqual(p.truncated, { files: false, text: false });
    const c = report().coverage;
    assert.strictEqual(p.found.files, c.unscannedFiles);
    assert.strictEqual(p.found.text, c.unscannedText);
    // 대상에는 ID·파일 이름(+ 메타데이터 크기, 결정 38)만
    assert.deepStrictEqual(Object.keys(p.files[0]).sort(), ['attachmentId', 'fileName', 'issueId']);
    assert.ok(!JSON.stringify(p).includes(RRN));
  });

  it('상한에서 자르고 잘림을 알린다', () => {
    const p = pickUnscanned(sampleIssues(), { scanTargets: ALL_ON, supportedExtensions: EXT, maxFiles: 1, maxText: 1 });
    assert.strictEqual(p.files.length, 1);
    assert.strictEqual(p.textIssueIds.length, 1);
    assert.deepStrictEqual(p.truncated, { files: true, text: true });
    assert.deepStrictEqual(p.found, { files: 2, text: 2 });
  });

  it('꺼진 대상은 넣지 않는다', () => {
    const p = pickUnscanned(sampleIssues(), { scanTargets: { comments: false, summary: false, description: false, attachments: false }, supportedExtensions: EXT });
    assert.deepStrictEqual([p.files.length, p.textIssueIds.length], [0, 0]);
  });

  it('잘못된 이슈 ID는 건너뛴다', () => {
    const p = pickUnscanned([{ id: '1 OR 1=1', attachments: [{ id: '1', filename: 'a.pdf' }], scan: null }], { scanTargets: ALL_ON, supportedExtensions: EXT });
    assert.deepStrictEqual([p.files.length, p.textIssueIds.length], [0, 0]);
  });
});

describe('buildAttachmentScanBatches — 기존 첨부 큐 작업 모양', () => {
  it('trigger backfill·actor, 시간차, 50건씩, 중복·잘못된 ID 제외', () => {
    const files = [];
    for (let i = 0; i < 120; i++) files.push({ issueId: '10', attachmentId: String(500 + i), fileName: `f${i}.pdf` });
    files.push({ issueId: '10', attachmentId: '500', fileName: 'dup.pdf' });
    files.push({ issueId: 'x', attachmentId: '9', fileName: 'bad.pdf' });
    const batches = buildAttachmentScanBatches(files, { actor: 'acc-1' });
    const events = batches.flat();
    assert.strictEqual(events.length, 120);
    assert.ok(batches.every((b) => b.length <= QUEUE_BATCH));
    assert.deepStrictEqual(events[0].body, { attachmentId: '500', issueId: '10', fileName: 'f0.pdf', trigger: 'backfill', reason: 'report_unscanned', actor: 'acc-1' });
    assert.strictEqual(events[0].delayInSeconds, 0);
    assert.strictEqual(events[5].delayInSeconds, 10);
    assert.ok(events.every((e) => e.delayInSeconds <= MAX_DELAY_SECONDS));
    assert.ok(!('type' in events[0].body)); // 큐 핸들러의 첨부파일 경로
  });

  it('상한만큼 넣어도 지연 한도 안', () => {
    const files = Array.from({ length: MAX_QUEUE_FILES }, (_, i) => ({ issueId: '1', attachmentId: String(i + 1), fileName: 'a.pdf' }));
    const last = buildAttachmentScanBatches(files).flat().pop();
    assert.ok(last.delayInSeconds <= MAX_DELAY_SECONDS);
  });

  it('본문은 기존 백필 묶음을 그대로 쓴다', () => {
    const ev = buildBackfillBatches(['101'], { actor: 'acc-1' }).flat()[0];
    assert.deepStrictEqual(ev.body, { type: 'text', issueId: '101', changed: null, trigger: 'backfill', reason: 'backfill', actor: 'acc-1' });
  });
});
