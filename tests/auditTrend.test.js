const { describe, it } = require('node:test');
const assert = require('node:assert');
const {
  issueTrendView, previousPeriod, readPeriodEvents, buildAuditSummary, MAX_TREND_ISSUES, READ_LIMITS,
} = require('../src/auditTrend');
const { auditSummaryView } = require('../src/agentViews');
const {
  buildScanEvent, buildAttachmentEvent, buildExceptionEvent, buildDemoEvent, toStoredEvent, fromStoredEvent,
} = require('../src/auditEvent');

// 가짜 값만 쓴다 (실제 개인정보 아님)
const FAKE_RRN = '900101-1234568';
const FAKE_MASKED = '900101-1******';
const DAY = 24 * 60 * 60 * 1000;
const T0 = Date.parse('2026-11-15T00:00:00Z'); // 이번 기간 시작
const PERIOD = { from: T0, to: T0 + 30 * DAY };
const PREV = previousPeriod(PERIOD);
const inPrev = (d) => PREV.from + d * DAY;
const inCur = (d) => PERIOD.from + d * DAY;

/** 저장소를 한 번 거친 모양(fromStoredEvent)으로 만든다 */
const stored = (e) => fromStoredEvent(toStoredEvent(e));

function scan({ issueKey, attachmentId, fileName, high = 0, medium = 0, patterns = {}, at, trigger = 'auto', source = 'attachment', commentId, diff, status }) {
  const total = high + medium;
  const st = status || (total > 0 ? 'findings' : 'clean');
  return stored(buildScanEvent({
    summary: {
      status: st,
      totalFindings: total,
      bySeverity: { high, medium, low: 0 },
      byPattern: patterns,
      ...(diff ? { diff } : {}),
      ...(st === 'error' ? { error: 'download_failed (500)' } : {}),
    },
    projectKey: 'TEST', issueKey, attachmentId, fileName, trigger, source, commentId, now: at,
  }));
}
const rrn = (n) => ({ 'kr-rrn': { name: '주민등록번호', count: n } });
const email = (n) => ({ 'common-email': { name: '이메일', count: n } });

describe('issue trend: change vs the previous period (decision 30)', () => {
  it('counts the latest scan per file once, carries unchanged files over, and computes the change', () => {
    const prev = [
      scan({ issueKey: 'TEST-1', attachmentId: '11', fileName: 'payroll.xlsx', high: 2, patterns: rrn(2), at: inPrev(3) }),
      scan({ issueKey: 'TEST-2', attachmentId: '21', fileName: 'old.pdf', high: 4, patterns: rrn(4), at: inPrev(5) }),
    ];
    const cur = [
      // 같은 파일을 두 번 다시 검사: 마지막 결과(5)만 센다
      scan({ issueKey: 'TEST-1', attachmentId: '11', fileName: 'payroll.xlsx', high: 3, patterns: rrn(3), at: inCur(1), trigger: 'manual' }),
      scan({ issueKey: 'TEST-1', attachmentId: '11', fileName: 'payroll.xlsx', high: 5, patterns: rrn(5), at: inCur(2), trigger: 'manual' }),
      // 새 업로드
      scan({ issueKey: 'TEST-3', attachmentId: '31', fileName: 'contract.docx', high: 1, medium: 2, patterns: { ...rrn(1), ...email(2) }, at: inCur(4) }),
      // TEST-2: 이번 기간에 본문만 검사(깨끗). 파일 결과는 이어진다 → 증감 0
      scan({ issueKey: 'TEST-2', source: 'comment', commentId: '9001', at: inCur(6) }),
    ];
    const v = issueTrendView(cur, prev);
    const byKey = Object.fromEntries(v.topIssues.map((r) => [r.issueKey, r]));
    assert.deepStrictEqual(byKey['TEST-1'].highFindings, { period: 5, previousPeriod: 2, change: 3 });
    assert.deepStrictEqual(byKey['TEST-2'].highFindings, { period: 4, previousPeriod: 4, change: 0 });
    assert.deepStrictEqual(byKey['TEST-3'].highFindings, { period: 1, previousPeriod: 0, change: 1 });
    assert.deepStrictEqual(byKey['TEST-1'].files, ['payroll.xlsx']);
    assert.deepStrictEqual(byKey['TEST-1'].topTypes[0], {
      patternId: 'kr-rrn', type: 'Resident registration no. (KR)', severity: 'high', count: 5, change: 3,
    });
    // HIGH 유형이 먼저, 그다음 다른 위험도
    assert.deepStrictEqual(byKey['TEST-3'].topTypes.map((t) => t.patternId), ['kr-rrn', 'common-email']);
    assert.strictEqual(v.issuesWithActivity, 3);
    assert.strictEqual(v.issuesWithHighIncrease, 2);
    assert.strictEqual(v.issuesWithHighDecrease, 0);
    assert.strictEqual(v.truncated, false);
    assert.match(v.definition, /previous period of equal length/);
  });

  it('sorts by HIGH in the period, then by change, then by issue key', () => {
    const cur = [
      scan({ issueKey: 'TEST-5', attachmentId: '5', fileName: 'a.pdf', high: 2, patterns: rrn(2), at: inCur(1) }),
      scan({ issueKey: 'TEST-4', attachmentId: '4', fileName: 'b.pdf', high: 2, patterns: rrn(2), at: inCur(1) }),
      scan({ issueKey: 'TEST-6', attachmentId: '6', fileName: 'c.pdf', high: 7, patterns: rrn(7), at: inCur(1) }),
      scan({ issueKey: 'TEST-7', attachmentId: '7', fileName: 'd.pdf', high: 2, patterns: rrn(2), at: inCur(1), trigger: 'manual' }),
    ];
    const prev = [scan({ issueKey: 'TEST-7', attachmentId: '7', fileName: 'd.pdf', high: 1, patterns: rrn(1), at: inPrev(1) })];
    const v = issueTrendView(cur, prev);
    assert.deepStrictEqual(v.topIssues.map((r) => r.issueKey), ['TEST-6', 'TEST-4', 'TEST-5', 'TEST-7']);
  });

  it('caps the list and reports increased issues left out', () => {
    const cur = [];
    for (let i = 1; i <= 15; i++) {
      cur.push(scan({ issueKey: `TEST-${i}`, attachmentId: String(100 + i), fileName: `f${i}.pdf`, high: i, patterns: rrn(i), at: inCur(1) }));
    }
    const v = issueTrendView(cur, []);
    assert.strictEqual(v.topIssues.length, MAX_TREND_ISSUES);
    assert.strictEqual(v.topIssues[0].issueKey, 'TEST-15');
    assert.strictEqual(v.issuesWithHighIncrease, 15);
    assert.strictEqual(v.issuesWithHighIncreaseNotListed, 5);
    const small = issueTrendView(cur, [], { maxIssues: 3, maxFiles: 1, maxTypes: 1 });
    assert.strictEqual(small.topIssues.length, 3);
    assert.strictEqual(small.issuesWithHighIncreaseNotListed, 12);
  });

  it('limits file names per issue', () => {
    const cur = [1, 2, 3, 4, 5].map((n) => scan({ issueKey: 'TEST-1', attachmentId: String(n), fileName: `scan-${n}.pdf`, high: n, patterns: rrn(n), at: inCur(n) }));
    const v = issueTrendView(cur, []);
    assert.deepStrictEqual(v.topIssues[0].files, ['scan-5.pdf', 'scan-4.pdf', 'scan-3.pdf']);
  });

  it('returns an empty trend for an empty period', () => {
    const v = issueTrendView([], []);
    assert.deepStrictEqual(v.topIssues, []);
    assert.strictEqual(v.issuesWithActivity, 0);
    assert.strictEqual(v.issuesWithHighIncrease, 0);
    assert.strictEqual(v.truncated, false);
    // 직전 기간에만 이벤트가 있으면 이번 기간 이슈는 없다
    const onlyPrev = issueTrendView([], [scan({ issueKey: 'TEST-1', attachmentId: '1', fileName: 'x.pdf', high: 3, patterns: rrn(3), at: inPrev(1) })]);
    assert.deepStrictEqual(onlyPrev.topIssues, []);
  });

  it('marks truncation per period', () => {
    const v = issueTrendView([], [], { truncated: { previousPeriod: true } });
    assert.strictEqual(v.truncated, true);
    assert.deepStrictEqual(v.truncatedPeriods, ['previousPeriod']);
  });
});

describe('issue trend: cause clues are counts of audit events only', () => {
  it('counts uploads, re-uploads, rescans, issue text scans, backfill, exceptions, deletions and demo data', () => {
    const prev = [
      scan({ issueKey: 'TEST-1', attachmentId: '11', fileName: 'list.csv', high: 3, patterns: rrn(3), at: inPrev(2) }),
      stored(buildExceptionEvent({ action: 'set', exceptionType: 'accepted_risk', kind: 'attachment', projectKey: 'TEST', issueKey: 'TEST-1', attachmentId: '11', fileName: 'list.csv', total: 3, now: inPrev(3) })),
    ];
    const cur = [
      scan({ issueKey: 'TEST-1', attachmentId: '12', fileName: 'list.csv', high: 4, patterns: rrn(4), at: inCur(1),
        diff: { prevAttachmentId: '11', unchanged: false, changes: [{ id: 'kr-rrn', name: '주민등록번호', delta: 1 }] } }),
      scan({ issueKey: 'TEST-1', attachmentId: '12', fileName: 'list.csv', high: 4, patterns: rrn(4), at: inCur(2), trigger: 'retry' }),
      scan({ issueKey: 'TEST-1', source: 'description', high: 1, patterns: rrn(1), at: inCur(3) }),
      scan({ issueKey: 'TEST-1', source: 'text', at: inCur(4), trigger: 'backfill' }),
      stored(buildExceptionEvent({ action: 'released', exceptionType: 'accepted_risk', kind: 'attachment', projectKey: 'TEST', issueKey: 'TEST-1', attachmentId: '11', fileName: 'list.csv', total: 4, previousTotal: 3, now: inCur(5) })),
      stored(buildAttachmentEvent({ action: 'deleted', projectKey: 'TEST', issueKey: 'TEST-1', attachmentId: '11', fileName: 'list.csv', now: inCur(6) })),
      scan({ issueKey: 'TEST-1', attachmentId: '13', fileName: 'broken.pdf', at: inCur(7), status: 'error' }),
      stored(buildDemoEvent({ action: 'created', projectKey: 'TEST', issueKey: 'TEST-1', files: 2, now: inCur(0) })),
      scan({ issueKey: 'TEST-1', attachmentId: '14', fileName: 'new.pdf', at: inCur(8) }),
    ];
    const [row] = issueTrendView(cur, prev).topIssues;
    assert.deepStrictEqual(row.activityInPeriod, {
      reuploadScans: 1,
      reuploadsWithMoreFindings: 1,
      attachmentRescans: 1,
      issueTextScans: 2,
      descriptionScans: 1,
      fullTextScans: 1,
      backfillScans: 1,
      exceptionsAutoReleased: 1,
      attachmentsDeleted: 1,
      scanErrors: 1,
      newAttachmentScans: 2,
      demoDataCreated: 1,
    });
    // 이전 파일(11)은 예외였다가 삭제 → 0, 새 파일(12) 4건, 본문 전체 스캔(깨끗)이 설명 결과를 대신 → 0
    assert.deepStrictEqual(row.highFindings, { period: 4, previousPeriod: 0, change: 4 });
  });

  it('treats an item as excepted before its first seen clear/release event', () => {
    const prev = [scan({ issueKey: 'TEST-8', attachmentId: '80', fileName: 'hr.xlsx', high: 6, patterns: rrn(6), at: inPrev(1) })];
    const cur = [stored(buildExceptionEvent({ action: 'cleared', exceptionType: 'false_positive', kind: 'attachment', projectKey: 'TEST', issueKey: 'TEST-8', attachmentId: '80', fileName: 'hr.xlsx', total: 6, now: inCur(1) }))];
    const [row] = issueTrendView(cur, prev).topIssues;
    assert.deepStrictEqual(row.highFindings, { period: 6, previousPeriod: 0, change: 6 });
    assert.deepStrictEqual(row.activityInPeriod, { exceptionsCleared: 1 });
  });

  it('ignores Rovo text checks (no issue target)', () => {
    const e = stored(buildScanEvent({ summary: { status: 'findings', totalFindings: 1, bySeverity: { high: 1 }, byPattern: rrn(1) }, projectKey: 'TEST', trigger: 'agent', source: 'agent_text', now: inCur(1) }));
    assert.deepStrictEqual(issueTrendView([e], []).topIssues, []);
  });
});

describe('issue trend: never includes detected values (decision 1)', () => {
  it('drops masked values or raw text even if an event carried them', () => {
    const e = scan({ issueKey: 'TEST-1', attachmentId: '1', fileName: 'id-copy.pdf', high: 1, patterns: rrn(1), at: inCur(1) });
    // 이벤트에 있으면 안 되는 필드를 일부러 붙여도 응답에 나오지 않는다
    const tainted = { ...e, masked: FAKE_MASKED, value: FAKE_RRN, findings: [{ masked: FAKE_MASKED, value: FAKE_RRN }],
      patterns: e.patterns.map((p) => ({ ...p, masked: FAKE_MASKED, sample: FAKE_RRN })) };
    const text = scan({ issueKey: 'TEST-1', source: 'comment', commentId: '7', high: 1, patterns: rrn(1), at: inCur(2) });
    const out = JSON.stringify(issueTrendView([tainted, { ...text, text: `RRN ${FAKE_RRN}` }], []));
    assert.ok(!out.includes(FAKE_RRN));
    assert.ok(!out.includes(FAKE_MASKED));
    assert.ok(!out.includes('900101'));
  });
});

describe('audit summary with issue trend: permission, limits, truncation', () => {
  const fakeNow = () => {
    let t = 1_000_000;
    return { now: () => t, tick: (ms) => { t += ms; } };
  };

  it('does not read any events when the user is not a project or Jira admin', async () => {
    let reads = 0;
    const res = await buildAuditSummary({ projectKey: 'TEST', period: PERIOD }, {
      canView: async () => false,
      query: async () => { reads++; return { events: [], nextCursor: null }; },
      summarize: auditSummaryView,
      retentionDays: 180,
    });
    assert.deepStrictEqual(res, { forbidden: true });
    assert.strictEqual(reads, 0);
  });

  it('reads both periods and returns summary counts plus the trend', async () => {
    const calls = [];
    const cur = [scan({ issueKey: 'TEST-1', attachmentId: '1', fileName: 'a.pdf', high: 2, patterns: rrn(2), at: inCur(1) })];
    const prev = [scan({ issueKey: 'TEST-1', attachmentId: '1', fileName: 'a.pdf', high: 1, patterns: rrn(1), at: inPrev(1) })];
    const res = await buildAuditSummary({ projectKey: 'TEST', period: PERIOD }, {
      canView: async () => true,
      query: async (key, q) => { calls.push({ key, ...q }); return { events: q.from === PERIOD.from ? cur : prev, nextCursor: null }; },
      summarize: auditSummaryView,
      retentionDays: 180,
      now: () => PERIOD.to,
    });
    assert.deepStrictEqual(calls.map((c) => [c.key, c.from, c.to]), [['TEST', PERIOD.from, PERIOD.to], ['TEST', PREV.from, PREV.to]]);
    assert.strictEqual(PREV.to, PERIOD.from - 1);
    assert.strictEqual(PERIOD.to - PERIOD.from, PREV.to - PREV.from);
    assert.strictEqual(res.summary.scans, 1);
    assert.strictEqual(res.eventLimitReached, false);
    assert.strictEqual(res.previousPeriodBeforeRetention, false);
    assert.deepStrictEqual(res.issueTrend.topIssues[0].highFindings, { period: 2, previousPeriod: 1, change: 1 });
  });

  it('flags a previous period older than the retention period', async () => {
    const res = await buildAuditSummary({ projectKey: 'TEST', period: PERIOD }, {
      canView: async () => true,
      query: async () => ({ events: [], nextCursor: null }),
      summarize: auditSummaryView,
      retentionDays: 40,
      now: () => PERIOD.to,
    });
    assert.strictEqual(res.previousPeriodBeforeRetention, true);
  });

  it('stops at the page limit and marks the period truncated', async () => {
    let n = 0;
    const read = async () => ({ events: [{ kind: 'scan', n: n++ }], nextCursor: 'more' });
    const r = await readPeriodEvents(read, { maxPages: 3, deadline: Infinity });
    assert.strictEqual(r.events.length, 3);
    assert.strictEqual(r.truncated, true);
    const done = await readPeriodEvents(async () => ({ events: [{}], nextCursor: null }), { maxPages: 3, deadline: Infinity });
    assert.strictEqual(done.truncated, false);
  });

  it('stops at the time budget and skips the previous period when time is up', async () => {
    const clock = fakeNow();
    let reads = 0;
    const res = await buildAuditSummary({ projectKey: 'TEST', period: PERIOD }, {
      canView: async () => true,
      query: async () => { reads++; clock.tick(5_000); return { events: [], nextCursor: 'more' }; },
      summarize: auditSummaryView,
      retentionDays: 180,
      now: clock.now,
      limits: { ...READ_LIMITS, budgetMs: 9_000 },
    });
    assert.strictEqual(reads, 2); // 0s, 5s 읽고 10s에 멈춤
    assert.strictEqual(res.eventLimitReached, true);
    assert.deepStrictEqual(res.issueTrend.truncatedPeriods, ['period', 'previousPeriod']);
  });

  it('keeps read limits within the KVS page size and the function time limit', () => {
    assert.ok(READ_LIMITS.pageSize <= 100);
    assert.ok(READ_LIMITS.budgetMs < 25_000);
    assert.ok(READ_LIMITS.pageSize * READ_LIMITS.currentPages >= 1000); // 이전 한도(1,000건)보다 작지 않다
  });
});
