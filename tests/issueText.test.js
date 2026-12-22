const { describe, it } = require('node:test');
const assert = require('node:assert');
const {
  adfToText,
  isAppAuthoredComment,
  humanComments,
  changedTextSources,
  textJobFromEvent,
  toSourceResult,
  buildTextResult,
  textSummaryForAggregate,
  enabledSources,
  APP_COMMENT_MARKER,
  MAX_PROPERTY_BYTES,
} = require('../src/issueText');
const { aggregate } = require('../src/attachmentActions');
const { scanText, formatComment } = require('../src/engine/scanner');
const { buildScanEvent, buildSettingsEvent } = require('../src/auditEvent');
const { projectListJql, buildBackfillBatches, QUEUE_BATCH, MAX_DELAY_SECONDS } = require('../src/textBulk');
const { summarizeIssueText } = require('../src/agentText');

// 가상 데이터 (실존 인물 아님). 주민등록번호는 체크섬이 맞는 테스트 값.
const RRN = '900101-1234568';
const EMAIL = 'hong.gildong@example.com';

const p = (...content) => ({ type: 'paragraph', content });
const txt = (text, marks) => (marks ? { type: 'text', text, marks } : { type: 'text', text });
const doc = (...content) => ({ type: 'doc', version: 1, content });

function scan(text) {
  return scanText(text, { activePacks: ['kr-pipa', 'eu-gdpr', 'us-ccpa'] });
}

describe('ADF → text', () => {
  it('keeps paragraphs and hard breaks as lines', () => {
    const out = adfToText(doc(p(txt('first'), { type: 'hardBreak' }, txt('second')), p(txt('third'))));
    assert.strictEqual(out, 'first\nsecond\nthird');
  });

  it('flattens lists, headings, blockquotes, panels and code blocks', () => {
    const out = adfToText(doc(
      { type: 'heading', attrs: { level: 2 }, content: [txt('Title')] },
      { type: 'bulletList', content: [
        { type: 'listItem', content: [p(txt('one'))] },
        { type: 'listItem', content: [p(txt('two')), { type: 'orderedList', content: [{ type: 'listItem', content: [p(txt('nested'))] }] }] },
      ] },
      { type: 'blockquote', content: [p(txt('quoted'))] },
      { type: 'panel', attrs: { panelType: 'info' }, content: [p(txt('in panel'))] },
      { type: 'codeBlock', attrs: { language: 'json' }, content: [txt('{"ssn": "x"}\nline2')] },
    ));
    const lines = out.split('\n');
    assert.ok(lines.includes('Title'));
    assert.ok(lines.includes('- one'));
    assert.ok(lines.includes('- nested'));
    assert.ok(lines.includes('quoted'));
    assert.ok(lines.includes('in panel'));
    assert.ok(out.includes('{"ssn": "x"}\nline2'));
  });

  it('puts each table row on one line with tab-separated cells', () => {
    const cell = (t, type = 'tableCell') => ({ type, content: [p(txt(t))] });
    const out = adfToText(doc({ type: 'table', content: [
      { type: 'tableRow', content: [cell('Name', 'tableHeader'), cell('BSN', 'tableHeader')] },
      { type: 'tableRow', content: [cell('A'), cell('111222333')] },
    ] }));
    assert.strictEqual(out, 'Name\tBSN\nA\t111222333');
  });

  it('turns mentions, emoji, status and cards into text and keeps link targets', () => {
    const out = adfToText(doc(p(
      { type: 'mention', attrs: { id: 'abc', text: '@Kim' } },
      txt(' '),
      { type: 'emoji', attrs: { shortName: ':smile:', text: '😄' } },
      txt(' contact '),
      txt('here', [{ type: 'link', attrs: { href: `mailto:${EMAIL}` } }]),
      txt(' '),
      { type: 'inlineCard', attrs: { url: 'https://example.com/x' } },
      { type: 'status', attrs: { text: 'DONE', color: 'green' } },
    )));
    assert.ok(out.includes('@Kim'));
    assert.ok(out.includes('😄'));
    assert.ok(out.includes(`here (${EMAIL})`));
    assert.ok(out.includes('https://example.com/x'));
    assert.ok(out.includes('DONE'));
  });

  it('does not repeat a link target already in the text', () => {
    const out = adfToText(doc(p(txt(EMAIL, [{ type: 'link', attrs: { href: `mailto:${EMAIL}` } }]))));
    assert.strictEqual(out, EMAIL);
  });

  it('accepts plain strings, null and malformed nodes', () => {
    assert.strictEqual(adfToText('plain 1'), 'plain 1');
    assert.strictEqual(adfToText(null), '');
    assert.strictEqual(adfToText({ type: 'doc', content: [null, 5, { type: 'paragraph' }] }), '');
  });

  it('keeps context words near numbers so context patterns still match', () => {
    // BSN은 문맥 단어가 있어야만 탐지 — 표 머리글과 값이 줄 단위로 가까이 남아야 한다
    const cell = (t) => ({ type: 'tableCell', content: [p(txt(t))] });
    const adf = doc({ type: 'table', content: [
      { type: 'tableRow', content: [cell('BSN'), cell('111222333')] },
    ] });
    const r = scan(adfToText(adf));
    assert.ok(r.byPattern['nl-bsn'], 'BSN with header context should be detected');
    const r2 = scan(adfToText(doc(p(txt(`주민등록번호 ${RRN}`)))));
    assert.strictEqual(r2.byPattern['kr-rrn'].count, 1);
  });
});

describe('loop prevention', () => {
  it('ignores comments written by this app (by account id)', () => {
    const c = { id: '10', author: { accountId: 'app-123', accountType: 'app' }, body: doc(p(txt('anything'))) };
    assert.strictEqual(isAppAuthoredComment(c, { appAccountId: 'app-123' }), true);
  });

  it('ignores app-type comments that start with the app marker even without the account id', () => {
    const body = formatComment(scan(`RRN ${RRN}`), 'a.txt');
    assert.ok(body.startsWith(APP_COMMENT_MARKER));
    const c = { id: '11', author: { accountId: 'x', accountType: 'app' }, body: doc(p(txt(body.split('\n')[0]))) };
    assert.strictEqual(isAppAuthoredComment(c), true);
  });

  it('scans human comments, even if they quote the marker', () => {
    const human = { id: '12', author: { accountId: 'u1', accountType: 'atlassian' }, body: doc(p(txt(`${APP_COMMENT_MARKER} copy`))) };
    assert.strictEqual(isAppAuthoredComment(human, { appAccountId: 'app-123' }), false);
    assert.strictEqual(isAppAuthoredComment({ id: '13', author: { accountId: 'u1' }, body: doc(p(txt('hi'))) }), false);
  });

  it('drops self-generated events and app comments', () => {
    const issue = { id: '100', key: 'HR-1' };
    assert.strictEqual(textJobFromEvent({ eventType: 'avi:jira:created:issue', issue, selfGenerated: true }), null);
    const appComment = { eventType: 'avi:jira:commented:issue', issue, comment: { id: '5', author: { accountId: 'app-1', accountType: 'app' } } };
    assert.strictEqual(textJobFromEvent(appComment, { appAccountId: 'app-1' }), null);
    const markerComment = { eventType: 'avi:jira:commented:issue', issue, comment: { id: '6', author: { accountType: 'app' }, body: doc(p(txt(`${APP_COMMENT_MARKER} ...`))) } };
    assert.strictEqual(textJobFromEvent(markerComment), null);
  });

  it('skips comments by any app account (other Forge/Connect apps, bots), not only this app', () => {
    // 다른 앱이 탐지 원문을 댓글로 남겨도 집계하지 않는다 (결정 20). 값은 가짜.
    const other = { id: '20', author: { accountId: 'other-app', accountType: 'app' }, body: doc(p(txt(`detected RRN ${RRN}`))) };
    assert.strictEqual(isAppAuthoredComment(other, { appAccountId: 'app-123' }), true);
    assert.strictEqual(isAppAuthoredComment(other), true);
    const customer = { id: '21', author: { accountId: 'c1', accountType: 'customer' }, body: doc(p(txt(`RRN ${RRN}`))) };
    assert.strictEqual(isAppAuthoredComment(customer, { appAccountId: 'app-123' }), false);
  });

  it('drops comment events written by other apps', () => {
    const issue = { id: '100', key: 'HR-1' };
    const ev = { eventType: 'avi:jira:commented:issue', issue, comment: { id: '30', author: { accountId: 'other-app', accountType: 'app' }, body: doc(p(txt(`RRN ${RRN}`))) } };
    assert.strictEqual(textJobFromEvent(ev, { appAccountId: 'app-1' }), null);
    assert.strictEqual(textJobFromEvent(ev), null);
    const human = { ...ev, comment: { ...ev.comment, author: { accountId: 'u1', accountType: 'atlassian' } } };
    assert.deepStrictEqual(textJobFromEvent(human, { appAccountId: 'app-1' }).changed, ['comment-30']);
  });

  it('full rescan counts only human comments', () => {
    const comments = [
      { id: 40, author: { accountId: 'u1', accountType: 'atlassian' }, body: doc(p(txt(`RRN ${RRN}`))) },
      { id: 41, author: { accountId: 'other-app', accountType: 'app' }, body: doc(p(txt(`RRN ${RRN}`))) },
      { id: 42, author: { accountId: 'app-1', accountType: 'app' }, body: doc(p(txt(`${APP_COMMENT_MARKER} 1`))) },
      { id: 43, author: { accountId: 'x' }, body: doc(p(txt(`${APP_COMMENT_MARKER} 1`))) },
    ];
    const list = humanComments(comments, { appAccountId: 'app-1' });
    assert.deepStrictEqual(list.map(c => c.id), ['40']);
    assert.ok(list[0].text.includes('RRN'));
    const result = buildTextResult({
      summary: toSourceResult(scan(''), '2026-12-02T00:00:00.000Z'),
      description: toSourceResult(scan(''), '2026-12-02T00:00:00.000Z'),
      comments: list.map(c => ({ id: c.id, result: toSourceResult(scan(c.text), '2026-12-02T00:00:00.000Z') })),
      now: new Date('2026-12-02T00:00:00.000Z'),
    });
    assert.strictEqual(result.total, 1);
    assert.deepStrictEqual(humanComments(undefined), []);
  });

  it('only rescans on summary/description changes, and app comments never post a new comment', () => {
    const issue = { id: '100' };
    const upd = (items) => textJobFromEvent({ eventType: 'avi:jira:updated:issue', issue, changelog: { items } });
    assert.strictEqual(upd([{ field: 'status', fieldId: 'status' }]), null);
    assert.strictEqual(upd([{ field: 'pii-scan' }]), null);
    assert.deepStrictEqual(upd([{ field: 'description', fieldId: 'description' }]).changed, ['description']);
    assert.deepStrictEqual(upd([{ field: 'summary' }, { fieldId: 'description' }]).changed, ['summary', 'description']);
    assert.deepStrictEqual(changedTextSources({ items: [{ field: 'Summary' }] }), ['summary']);
  });

  it('maps created issue, comment and deleted comment events to jobs', () => {
    const issue = { id: '100' };
    assert.deepStrictEqual(textJobFromEvent({ eventType: 'avi:jira:created:issue', issue }), { issueId: '100', changed: ['summary', 'description'], reason: 'created' });
    assert.deepStrictEqual(
      textJobFromEvent({ eventType: 'avi:jira:commented:issue', issue, comment: { id: '77', author: { accountId: 'u1' } } }),
      { issueId: '100', changed: ['comment-77'], reason: 'commented' });
    assert.deepStrictEqual(textJobFromEvent({ eventType: 'avi:jira:deleted:comment', issue, comment: { id: '77' } }), { issueId: '100', changed: [], reason: 'comment_deleted' });
    assert.strictEqual(textJobFromEvent({ eventType: 'avi:jira:created:attachment', issue }), null);
    assert.strictEqual(textJobFromEvent({ eventType: 'avi:jira:created:issue', issue: { id: '1/../2' } }), null);
  });

  it('respects source toggles', () => {
    const issue = { id: '100' };
    const enabled = enabledSources({ textSources: { summary: false, description: true, comments: false } });
    assert.deepStrictEqual(enabled, ['description']);
    assert.deepStrictEqual(textJobFromEvent({ eventType: 'avi:jira:created:issue', issue }, { enabled }).changed, ['description']);
    assert.strictEqual(textJobFromEvent({ eventType: 'avi:jira:commented:issue', issue, comment: { id: '1' } }, { enabled }), null);
    assert.strictEqual(textJobFromEvent({ eventType: 'avi:jira:updated:issue', issue, changelog: { items: [{ field: 'summary' }] } }, { enabled }), null);
    assert.deepStrictEqual(enabledSources({}), ['summary', 'description', 'comments']);
  });
});

describe('text result building (counts only)', () => {
  const at = '2026-12-02T00:00:00.000Z';
  const now = new Date(at);

  it('stores per-source counts, keeps only comments with findings, and totals everything', () => {
    const summary = toSourceResult(scan('Payroll issue'), at);
    const description = toSourceResult(scan(`주민등록번호 ${RRN}\n${EMAIL}`), at);
    const comments = [
      { id: '1', result: toSourceResult(scan('thanks'), at) },
      { id: '2', result: toSourceResult(scan(`mail ${EMAIL}`), at) },
    ];
    const r = buildTextResult({ summary, description, comments, trigger: 'auto', now });
    assert.strictEqual(r.status, 'findings');
    assert.strictEqual(r.total, 3);
    assert.strictEqual(r.highCount, 1);
    assert.strictEqual(r.commentsScanned, 2);
    assert.strictEqual(r.commentsWithFindings, 1);
    assert.deepStrictEqual(Object.keys(r.sources).sort(), ['comment-2', 'description', 'summary']);
    assert.strictEqual(r.sources.summary.status, 'clean');
    assert.strictEqual(r.sources.description.byPattern['kr-rrn'].count, 1);
    assert.strictEqual(r.trigger, 'auto');
  });

  it('never stores detected values, raw or masked', () => {
    const scanned = scan(`주민등록번호 ${RRN} ${EMAIL}`);
    const masked = scanned.findings.map((f) => f.masked);
    const r = buildTextResult({ description: toSourceResult(scanned, at), comments: [{ id: '9', result: toSourceResult(scanned, at) }], now });
    const agg = aggregate({}, r);
    for (const blob of [JSON.stringify(r), JSON.stringify(agg)]) {
      assert.ok(!blob.includes(RRN) && !blob.includes(RRN.replace('-', '')), 'raw RRN leaked');
      assert.ok(!blob.includes(EMAIL), 'raw email leaked');
      for (const m of masked) assert.ok(!blob.includes(m), `masked value leaked: ${m}`);
      assert.ok(!blob.includes('"findings":['), 'findings list leaked');
    }
    // 이상한 입력(값이 섞인 필드)도 허용 필드만 남긴다
    const evil = buildTextResult({ description: { status: 'findings', total: 1, masked: '90****', value: RRN, byPattern: { 'kr-rrn': { name: 'RRN', count: 1, sample: RRN } } }, now });
    assert.ok(!JSON.stringify(evil).includes(RRN) && !JSON.stringify(evil).includes('90****'));
  });

  it('omits disabled sources', () => {
    const r = buildTextResult({ summary: toSourceResult(scan(EMAIL), at), description: toSourceResult(scan(EMAIL), at), enabled: ['description'], now });
    assert.deepStrictEqual(Object.keys(r.sources), ['description']);
    assert.strictEqual(r.total, 1);
    assert.deepStrictEqual(r.enabled, ['description']);
  });

  it('stays under the issue property size limit with many comments, keeping totals', () => {
    const comments = Array.from({ length: 400 }, (_, i) => ({
      id: String(1000 + i),
      result: { status: 'findings', total: 2, bySeverity: { high: 1, medium: 0, low: 1 }, byPattern: { 'kr-rrn': { name: '주민등록번호 (Resident Registration Number)', count: 1 }, email: { name: '이메일 (Email)', count: 1 } }, scannedAt: at },
    }));
    const r = buildTextResult({ comments, now });
    assert.ok(Buffer.byteLength(JSON.stringify(r)) <= MAX_PROPERTY_BYTES);
    assert.strictEqual(r.total, 800);
    assert.strictEqual(r.commentsWithFindings, 400);
    assert.strictEqual(r.commentsTruncated, true);
    assert.ok(Object.keys(r.sources).length > 0);
  });

  it('records an error state without counts', () => {
    const r = buildTextResult({ error: 'issue_read_failed (500)', now });
    assert.strictEqual(r.status, 'error');
    assert.strictEqual(r.total, 0);
    assert.deepStrictEqual(r.sources, {});
  });
});

describe('aggregate with issue text', () => {
  const at = '2026-12-02T00:00:00.000Z';
  const cleanFile = { status: 'clean', totalFindings: 0 };
  const findingsFile = { status: 'findings', totalFindings: 2, bySeverity: { high: 2 }, byPattern: { 'kr-rrn': { name: 'RRN', count: 2 } } };

  it('folds text findings into status, total, highCount and types', () => {
    const text = buildTextResult({ description: toSourceResult(scan(`이메일 ${EMAIL}`), at), now: new Date(at) });
    const agg = aggregate({ 1: cleanFile }, text);
    assert.strictEqual(agg.status, 'findings');
    assert.strictEqual(agg.total, 1);
    assert.strictEqual(agg.fileTotal, 0);
    assert.strictEqual(agg.textTotal, 1);
    assert.strictEqual(agg.textStatus, 'findings');
    assert.ok(agg.types.length === 1);
    assert.strictEqual(agg.text.description, 1);
    assert.strictEqual(agg.text.comments, 0);
  });

  it('adds file and text totals', () => {
    const text = buildTextResult({ summary: toSourceResult(scan(`RRN ${RRN}`), at), now: new Date(at) });
    const agg = aggregate({ 1: findingsFile }, text);
    assert.strictEqual(agg.total, 3);
    assert.strictEqual(agg.highCount, 3);
  });

  it('is unchanged when text was never scanned', () => {
    const agg = aggregate({ 1: findingsFile });
    assert.strictEqual(agg.textTotal, undefined);
    assert.strictEqual(agg.text, undefined);
    assert.strictEqual(agg.total, 2);
  });

  it('clean text keeps a clean issue clean; text errors do not hide file findings', () => {
    const clean = buildTextResult({ summary: toSourceResult(scan('hello'), at), now: new Date(at) });
    assert.strictEqual(aggregate({}, clean).status, 'clean');
    assert.strictEqual(aggregate({}, clean).textTotal, 0);
    const err = buildTextResult({ error: 'issue_read_failed (500)', now: new Date(at) });
    assert.strictEqual(aggregate({ 1: findingsFile }, err).status, 'findings');
    assert.strictEqual(aggregate({ 1: cleanFile }, err).status, 'error');
  });
});

describe('audit and settings events for issue text', () => {
  it('records source and counts only, no file name or attachment id', () => {
    const ev = buildScanEvent({
      summary: { status: 'findings', totalFindings: 1, bySeverity: { high: 1 }, byPattern: { 'kr-rrn': { name: 'RRN', count: 1 } }, masked: '90****' },
      projectKey: 'HR', issueKey: 'HR-1', attachmentId: '55', fileName: 'x.txt', trigger: 'auto', source: 'comment', commentId: '10001',
    });
    assert.strictEqual(ev.source, 'comment');
    assert.strictEqual(ev.commentId, '10001');
    assert.strictEqual(ev.attachmentId, null);
    assert.strictEqual(ev.fileName, null);
    assert.strictEqual(ev.total, 1);
    assert.ok(!JSON.stringify(ev).includes('90****'));
    assert.strictEqual(buildScanEvent({ summary: { status: 'clean' }, projectKey: 'HR', trigger: 'backfill', source: 'bogus' }).source, 'attachment');
    assert.strictEqual(buildScanEvent({ summary: { status: 'clean' }, projectKey: 'HR', trigger: 'backfill' }).trigger, 'backfill');
  });

  it('settings events keep the text source toggles', () => {
    const ev = buildSettingsEvent({ action: 'settings.update', details: { activePacks: ['kr-pipa'], textSources: { comments: false } } });
    assert.deepStrictEqual(ev.details.textSources, { summary: true, description: true, comments: false });
  });
});

describe('bulk and backfill helpers', () => {
  it('builds safe project JQL with and without text', () => {
    assert.strictEqual(projectListJql('hr'), 'project = "HR" AND (attachments IS NOT EMPTY OR issue.property[pii-scan].textTotal > 0) ORDER BY updated DESC');
    assert.strictEqual(projectListJql('HR', { withText: false }), 'project = "HR" AND attachments IS NOT EMPTY ORDER BY updated DESC');
    assert.strictEqual(projectListJql('HR" OR project != "X'), null);
  });

  it('splits backfill jobs into queue batches with spaced, capped delays', () => {
    const ids = Array.from({ length: 2000 }, (_, i) => String(10000 + i));
    const batches = buildBackfillBatches([...ids, 'bad/id', ids[0]], { actor: 'u1' });
    assert.strictEqual(batches.length, Math.ceil(2000 / QUEUE_BATCH));
    assert.ok(batches.every((b) => b.length <= QUEUE_BATCH));
    const flat = batches.flat();
    assert.strictEqual(flat.length, 2000);
    assert.deepStrictEqual(flat[0].body, { type: 'text', issueId: '10000', changed: null, trigger: 'backfill', reason: 'backfill', actor: 'u1' });
    assert.strictEqual(flat[0].delayInSeconds, 0);
    assert.ok(flat[15].delayInSeconds > 0);
    assert.ok(flat.every((e) => e.delayInSeconds <= MAX_DELAY_SECONDS));
  });
});

describe('agent issue text summary', () => {
  it('sums text findings by source, severity and type (counts only)', () => {
    const at = '2026-12-02T00:00:00.000Z';
    const t1 = textSummaryForAggregate(buildTextResult({ description: toSourceResult(scan(`RRN ${RRN}`), at), now: new Date(at) }));
    const t2 = textSummaryForAggregate(buildTextResult({ summary: toSourceResult(scan('ok'), at), now: new Date(at) }));
    const s = summarizeIssueText([t1, t2, null]);
    assert.strictEqual(s.issuesScanned, 2);
    assert.strictEqual(s.issuesWithFindings, 1);
    assert.strictEqual(s.findingsBySource.description, 1);
    assert.strictEqual(s.findingsBySeverity.high, 1);
    assert.strictEqual(s.findingsByType[0].count, 1);
    assert.ok(!JSON.stringify(s).includes(RRN));
  });
});
