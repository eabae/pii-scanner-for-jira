const { describe, it, before } = require('node:test');
const assert = require('node:assert');
const {
  migrateSettings,
  scanTargetsFromInput,
  targetsChanged,
  refuseIfTargetOff,
  attachmentJobFromEvent,
  buildReaggregateBatches,
  offTargets,
  allTargetsOff,
} = require('../src/scanTargets');
const {
  textJobFromEvent,
  enabledSources,
  buildTextResult,
  toSourceResult,
  textSummaryForAggregate,
  textGroups,
} = require('../src/issueText');
const { aggregate } = require('../src/attachmentActions');
const { summarizeIssueText } = require('../src/agentText');
const { buildSettingsEvent } = require('../src/auditEvent');

const AT = '2026-12-01T00:00:00.000Z';
const ALL_ON = { comments: true, summary: true, description: true, attachments: true };
const scan = (n, id = 'email', sev = 'medium') => ({
  totalFindings: n,
  bySeverity: { high: sev === 'high' ? n : 0, medium: sev === 'medium' ? n : 0, low: 0 },
  byPattern: n ? { [id]: { name: id, count: n } } : {},
});
const src = (n, id, sev) => toSourceResult(scan(n, id, sev), AT);

describe('settings migration', () => {
  it('moves legacy textSources into scanTargets and keeps attachments on', () => {
    const s = migrateSettings({ activePacks: ['kr-pipa'], commentOnFindings: false, textSources: { summary: true, description: false, comments: false } });
    assert.deepStrictEqual(s.scanTargets, { comments: false, summary: true, description: false, attachments: true });
    // 다른 설정은 그대로
    assert.deepStrictEqual(s.activePacks, ['kr-pipa']);
    assert.strictEqual(s.commentOnFindings, false);
    // 호환용 textSources는 scanTargets에서 다시 만든다
    assert.deepStrictEqual(s.textSources, { summary: true, description: false, comments: false });
  });
  it('defaults to all on when nothing is stored', () => {
    assert.deepStrictEqual(migrateSettings({}).scanTargets, ALL_ON);
    assert.deepStrictEqual(migrateSettings(null).scanTargets, ALL_ON);
  });
  it('prefers stored scanTargets over legacy textSources', () => {
    const s = migrateSettings({ scanTargets: { attachments: false }, textSources: { comments: false } });
    assert.deepStrictEqual(s.scanTargets, { comments: true, summary: true, description: true, attachments: false });
    assert.strictEqual(s.textSources.comments, true);
  });
  it('save input: scanTargets wins, legacy textSources still accepted, junk ignored', () => {
    assert.deepStrictEqual(scanTargetsFromInput({ scanTargets: { comments: false, attachments: false, evil: true } }),
      { comments: false, summary: true, description: true, attachments: false });
    assert.deepStrictEqual(scanTargetsFromInput({ textSources: { summary: false } }),
      { comments: true, summary: false, description: true, attachments: true });
    assert.deepStrictEqual(scanTargetsFromInput({}), ALL_ON);
  });
  it('detects target changes (for recounting aggregates)', () => {
    assert.strictEqual(targetsChanged({ textSources: { comments: true } }, { scanTargets: ALL_ON }), false);
    assert.strictEqual(targetsChanged({ scanTargets: ALL_ON }, { scanTargets: { ...ALL_ON, attachments: false } }), true);
  });
  it('lists off targets and all-off', () => {
    assert.deepStrictEqual(offTargets({ scanTargets: { summary: false, attachments: false } }), ['summary', 'attachments']);
    assert.strictEqual(allTargetsOff({ scanTargets: { comments: false, summary: false, description: false, attachments: false } }), true);
    assert.strictEqual(allTargetsOff({ scanTargets: { comments: false, summary: false, description: false } }), false);
  });
  it('audit event records the four targets (legacy details too)', () => {
    const ev = buildSettingsEvent({ action: 'settings.update', details: { activePacks: ['kr-pipa'], scanTargets: { attachments: false, comments: false } } });
    assert.deepStrictEqual(ev.details.scanTargets, { comments: false, summary: true, description: true, attachments: false });
    const legacy = buildSettingsEvent({ action: 'settings.update', details: { activePacks: ['kr-pipa'], textSources: { summary: false } } });
    assert.deepStrictEqual(legacy.details.scanTargets, { comments: true, summary: false, description: true, attachments: true });
  });
});

describe('trigger skip per target', () => {
  const event = { attachment: { id: '10', issueId: '20', fileName: 'a.csv', mimeType: 'text/csv', size: '100' } };
  const exts = ['.csv'];
  it('queues an attachment when attachments are on', () => {
    const job = attachmentJobFromEvent(event, { settings: { scanTargets: ALL_ON }, supportedExtensions: exts });
    assert.deepStrictEqual(job.body, { attachmentId: '10', issueId: '20', fileName: 'a.csv', mimeType: 'text/csv', size: '100' });
  });
  it('skips attachments when the attachments target is off', () => {
    assert.deepStrictEqual(attachmentJobFromEvent(event, { settings: { scanTargets: { attachments: false } }, supportedExtensions: exts }), { skip: 'target_off' });
  });
  it('turning off text targets does not stop attachment scans', () => {
    const job = attachmentJobFromEvent(event, { settings: { scanTargets: { comments: false, summary: false, description: false } }, supportedExtensions: exts });
    assert.ok(job.body);
  });
  it('still skips unsupported and oversized files', () => {
    assert.strictEqual(attachmentJobFromEvent({ attachment: { ...event.attachment, fileName: 'a.png' } }, { supportedExtensions: exts }).skip, 'unsupported');
    assert.strictEqual(attachmentJobFromEvent({ attachment: { ...event.attachment, size: String(6 * 1024 * 1024) } }, { supportedExtensions: exts }).skip, 'oversized');
  });

  const created = { eventType: 'avi:jira:created:issue', issue: { id: '20' } };
  const updated = (field) => ({ eventType: 'avi:jira:updated:issue', issue: { id: '20' }, changelog: { items: [{ fieldId: field }] } });
  const commented = { eventType: 'avi:jira:commented:issue', issue: { id: '20' }, comment: { id: '5', author: { accountType: 'atlassian' }, body: { type: 'doc', content: [] } } };
  const deleted = { eventType: 'avi:jira:deleted:comment', issue: { id: '20' }, comment: { id: '5' } };
  const job = (ev, targets) => textJobFromEvent(ev, { enabled: enabledSources({ scanTargets: targets }) });

  it('summary off: summary edits are ignored, issue creation scans description only', () => {
    const t = { ...ALL_ON, summary: false };
    assert.strictEqual(job(updated('summary'), t), null);
    assert.deepStrictEqual(job(created, t).changed, ['description']);
    assert.deepStrictEqual(job(updated('description'), t).changed, ['description']);
  });
  it('description off: description edits are ignored', () => {
    const t = { ...ALL_ON, description: false };
    assert.strictEqual(job(updated('description'), t), null);
    assert.deepStrictEqual(job(created, t).changed, ['summary']);
  });
  it('comments off: comment events are ignored', () => {
    const t = { ...ALL_ON, comments: false };
    assert.strictEqual(job(commented, t), null);
    assert.strictEqual(job(deleted, t), null);
    assert.ok(job(updated('summary'), t));
  });
  it('attachments off does not stop text events', () => {
    assert.deepStrictEqual(job(commented, { ...ALL_ON, attachments: false }).changed, ['comment-5']);
  });
  it('enabledSources still reads legacy textSources', () => {
    assert.deepStrictEqual(enabledSources({ textSources: { summary: false } }), ['description', 'comments']);
  });
});

describe('resolver refusal when off', () => {
  it('refuses attachment scans and details when attachments are off', () => {
    assert.deepStrictEqual(refuseIfTargetOff({ scanTargets: { attachments: false } }, 'attachments'), { ok: false, code: 'target_off', target: 'attachments' });
    assert.strictEqual(refuseIfTargetOff({ scanTargets: ALL_ON }, 'attachments'), null);
    assert.strictEqual(refuseIfTargetOff({ textSources: { summary: false } }, 'attachments'), null); // 이전 설정: 첨부파일 켜짐
  });
  it('refuses text scans only when all three text targets are off', () => {
    const allTextOff = { scanTargets: { comments: false, summary: false, description: false } };
    assert.deepStrictEqual(refuseIfTargetOff(allTextOff, 'text', { results: [] }), { ok: false, code: 'target_off', target: 'text', results: [] });
    assert.strictEqual(refuseIfTargetOff({ scanTargets: { comments: false, summary: false } }, 'text'), null); // 설명만 스캔
    assert.strictEqual(refuseIfTargetOff({ scanTargets: { attachments: false } }, 'text'), null);
  });
  it('resolvers and agent use the shared guard', () => {
    const fs = require('node:fs');
    const index = fs.readFileSync(require.resolve('../src/index.js'), 'utf8');
    for (const name of ['scanAttachment', 'getScanDetail', 'scanIssueText', 'scanIssuesText', 'backfillProjectText']) {
      const body = index.slice(index.indexOf(`resolver.define('${name}'`));
      const end = body.indexOf('resolver.define(', 10);
      assert.match(body.slice(0, end), /refuseIfTargetOff\(/, `${name} must refuse when its target is off`);
    }
    const agent = fs.readFileSync(require.resolve('../src/agent.js'), 'utf8');
    assert.match(agent.slice(agent.indexOf('export const scanAttachment')), /refuseIfTargetOff\(/);
  });
});

describe('aggregate excludes off targets', () => {
  const findingsFile = { fileName: 'a.csv', status: 'findings', totalFindings: 3, bySeverity: { high: 3, medium: 0, low: 0 }, byPattern: { 'kr-rrn': { name: 'RRN', count: 3 } } };
  const text = buildTextResult({ summary: src(1, 'email'), description: src(2, 'phone', 'high'), comments: [{ id: '7', result: src(4, 'card', 'high') }], now: new Date(AT) });

  it('counts everything when all targets are on', () => {
    const agg = aggregate({ 1: findingsFile }, text, ALL_ON);
    assert.strictEqual(agg.total, 10);
    assert.strictEqual(agg.textTotal, 7);
    assert.strictEqual(agg.off, undefined);
  });
  it('attachments off: file results are kept but not counted (JQL fields)', () => {
    const agg = aggregate({ 1: findingsFile }, text, { ...ALL_ON, attachments: false });
    assert.strictEqual(agg.total, 7);
    assert.strictEqual(agg.highCount, 6);
    assert.strictEqual(agg.fileTotal, 0);
    assert.ok(!agg.types.includes('RRN'));
    assert.strictEqual(agg.files[1].totalFindings, 3); // 결과는 남는다
    assert.strictEqual(agg.attachmentsOff, true);
    assert.deepStrictEqual(agg.off, ['attachments']);
  });
  it('one text target off: its count is shown but excluded from totals', () => {
    const agg = aggregate({}, text, { ...ALL_ON, comments: false });
    assert.strictEqual(agg.total, 3);
    assert.strictEqual(agg.textTotal, 3);
    assert.deepStrictEqual(agg.types.sort(), ['email', 'phone']);
    assert.strictEqual(agg.text.comments, 4); // 마지막 건수는 화면용으로 남는다
    assert.deepStrictEqual(agg.text.off, ['comments']);
  });
  it('all text targets off: no textStatus/textTotal (piiTextCount does not match)', () => {
    const agg = aggregate({ 1: findingsFile }, text, { ...ALL_ON, comments: false, summary: false, description: false });
    assert.strictEqual(agg.total, 3);
    assert.strictEqual(agg.textStatus, undefined);
    assert.strictEqual(agg.textTotal, undefined);
    assert.strictEqual(agg.text.status, 'off');
  });
  it('everything off: status off, nothing counted (piiStatus = findings does not match)', () => {
    const agg = aggregate({ 1: findingsFile }, text, { comments: false, summary: false, description: false, attachments: false });
    assert.strictEqual(agg.status, 'off');
    assert.strictEqual(agg.total, 0);
    assert.strictEqual(agg.highCount, 0);
    assert.deepStrictEqual(agg.types, []);
  });
  it('issue without results stays clean even when a target is off', () => {
    assert.strictEqual(aggregate({}, null, { ...ALL_ON, attachments: false }).status, 'clean');
  });
  it('turned-on target never scanned yet is not counted as clean', () => {
    const onlySummary = buildTextResult({ summary: src(0), enabled: ['summary'], now: new Date(AT) });
    const s = textSummaryForAggregate(onlySummary, { ...ALL_ON, summary: false });
    assert.strictEqual(s.status, 'unscanned');
    assert.strictEqual(aggregate({}, onlySummary, { ...ALL_ON, summary: false }).textTotal, undefined);
  });
  it('works with stored v1 text results (no groups)', () => {
    const v1 = { v: 1, status: 'findings', total: 7, highCount: 6, bySeverity: { high: 6, medium: 1, low: 0 },
      byPattern: { email: { name: 'email', count: 1 }, phone: { name: 'phone', count: 2 }, card: { name: 'card', count: 4 } },
      sources: { summary: src(1, 'email'), description: src(2, 'phone', 'high'), 'comment-7': src(4, 'card', 'high') },
      enabled: ['summary', 'description', 'comments'], commentsScanned: 1, commentsWithFindings: 1, scannedAt: AT };
    const g = textGroups(v1);
    assert.strictEqual(g.comments.total, 4);
    assert.deepStrictEqual(Object.keys(g.comments.byPattern), ['card']);
    const agg = aggregate({}, v1, { ...ALL_ON, description: false });
    assert.strictEqual(agg.total, 5);
    assert.strictEqual(agg.highCount, 4);
  });
  it('rescanning with a target off keeps its last result (not counted)', () => {
    const next = buildTextResult({ summary: src(0), description: src(0), enabled: ['summary', 'description'], previous: text, now: new Date('2026-12-02T00:00:00.000Z') });
    assert.strictEqual(next.total, 0);              // 합계는 켠 소스만
    assert.strictEqual(next.groups.comments.total, 4); // 끈 댓글 소계는 남는다
    assert.ok(next.sources['comment-7']);
    assert.strictEqual(next.kept.comments, AT);
    // 다시 켜면 집계에 다시 들어간다
    assert.strictEqual(aggregate({}, next, ALL_ON).total, 4);
    assert.strictEqual(aggregate({}, next, { ...ALL_ON, comments: false }).total, 0);
    // 한 번 더 스캔해도 처음 옮긴 시각을 유지한다
    const again = buildTextResult({ summary: src(0), description: src(0), enabled: ['summary', 'description'], previous: next, now: new Date('2026-12-03T00:00:00.000Z') });
    assert.strictEqual(again.kept.comments, AT);
  });
  it('Rovo summary leaves off targets out', () => {
    const t = textSummaryForAggregate(text, { ...ALL_ON, comments: false });
    const s = summarizeIssueText([t], { ...ALL_ON, comments: false });
    assert.deepStrictEqual(s.scanTargetsOff, ['comments']);
    assert.deepStrictEqual(s.findingsBySource, { summary: 1, description: 2 });
    const off = summarizeIssueText([t], { comments: false, summary: false, description: false });
    assert.strictEqual(off.scanTargetOff, true);
  });
  it('reaggregate batches are spaced and capped at 50 per push', () => {
    const ids = Array.from({ length: 120 }, (_, i) => String(1000 + i));
    const batches = buildReaggregateBatches([...ids, 'bad"id'], { gen: AT });
    assert.deepStrictEqual(batches.map((b) => b.length), [50, 50, 20]);
    assert.deepStrictEqual(batches[0][0].body, { type: 'reaggregate', issueId: '1000', gen: AT });
    assert.strictEqual(batches[2][19].delayInSeconds, 25);
  });
});

describe('scan targets in the UI', () => {
  let v;
  let rows;
  before(async () => {
    v = await import('../static/main/src/scanTargetsView.mjs');
    rows = await import('../static/main/src/issueTextRows.mjs');
  });
  const files = [{ id: '1', issueId: '20', scanResult: { status: 'findings', totalFindings: 2 } }];
  const textRows = [{ id: 't:20', _text: true, issueId: '20' }];

  it('hides issue text rows when all text targets are off', () => {
    const out = v.applyTargets(files, textRows, { comments: false, summary: false, description: false });
    assert.strictEqual(out.textRows.length, 0);
    assert.strictEqual(out.files[0].scanResult.status, 'findings');
  });
  it('marks attachment rows off and keeps the last result', () => {
    const out = v.applyTargets(files, textRows, { attachments: false });
    assert.strictEqual(out.textRows.length, 1);
    assert.strictEqual(out.files[0].targetOff, true);
    assert.deepStrictEqual(out.files[0].scanResult, { status: 'off', last: { status: 'findings', totalFindings: 2 } });
  });
  it('all off is detected for the banner', () => {
    assert.strictEqual(v.targetsView({ comments: false, summary: false, description: false, attachments: false }).allOff, true);
    assert.strictEqual(v.targetsView(null).allOff, false);
  });
  it('source line marks off sources', () => {
    const r = rows.textScanResult({ status: 'findings', total: 3, summary: 1, description: 2, comments: 4, off: ['comments'] });
    assert.strictEqual(rows.textSourceLine(r), 'summary 1 · description 2 · comments 4 (off)');
  });
});
