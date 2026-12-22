const { describe, it } = require('node:test');
const assert = require('node:assert');
const fs = require('fs');
const path = require('path');
const {
  DEMO_LABEL,
  DEMO_PREFIX,
  DEMO_ISSUES,
  demoFileNames,
  demoStoreKey,
  issueCreateBody,
  commentBody,
  pickIssueType,
  demoPermissionProblem,
  demoJql,
  normalizeDemoRecord,
  removableDemoIssues,
  buildMultipart,
  demoTextJobs,
} = require('../src/demoData');
const { DEMO_FILES } = require('../src/demoFiles');
const { render } = require('../scripts/make-demo-bundle');
const { scanText } = require('../src/engine/scanner');
const { extractText } = require('../src/parsers');
const { buildDemoEvent, toStoredEvent, storedEventProblems, fromStoredEvent, TRIGGERS, FILTER_RESULTS } = require('../src/auditEvent');

const DEMO_DIR = path.join(__dirname, '..', 'samples', 'demo');
const EXPECTED = JSON.parse(fs.readFileSync(path.join(DEMO_DIR, 'expected.json'), 'utf8'));
const perm = (...keys) => Object.fromEntries(keys.map((k) => [k, { havePermission: true }]));
const countsOf = (r) => Object.fromEntries(Object.entries(r.byPattern).map(([id, p]) => [id, p.count]));

describe('demo data: sample file bundle', () => {
  it('src/demoFiles.js is up to date with the generator', () => {
    const onDisk = fs.readFileSync(path.join(__dirname, '..', 'src', 'demoFiles.js'), 'utf8');
    assert.strictEqual(onDisk, render(), 'run node scripts/make-demo-bundle.js');
  });

  it('every demo file is bundled byte for byte from samples/demo and listed in expected.json', () => {
    for (const name of demoFileNames()) {
      assert.ok(DEMO_FILES[name], `${name} missing from bundle`);
      assert.ok(Buffer.from(DEMO_FILES[name], 'base64').equals(fs.readFileSync(path.join(DEMO_DIR, name))), name);
      assert.ok(EXPECTED[name], `${name} has no expected counts`);
    }
    assert.deepStrictEqual(Object.keys(DEMO_FILES).sort(), demoFileNames().sort());
  });

  it('bundle stays small (function bundle size)', () => {
    const total = Object.values(DEMO_FILES).reduce((n, b) => n + b.length, 0);
    assert.ok(total < 64 * 1024, `bundle is ${total} bytes`);
  });

  it('demo issues use only files the default (PIPA) pack can show without settings changes', () => {
    for (const name of demoFileNames()) {
      const packs = EXPECTED[name].packs || [];
      assert.deepStrictEqual(packs, ['kr-pipa'], `${name} needs packs ${packs.join(',')}`);
      assert.ok(!EXPECTED[name].optIn, `${name} needs an opt-in pattern`);
    }
  });
});

describe('demo data: issue content', () => {
  it('summaries start with the prefix and descriptions say the data is fake', () => {
    for (const d of DEMO_ISSUES) {
      assert.ok(d.summary.startsWith(DEMO_PREFIX), d.summary);
      assert.match(d.description[0], /FAKE TEST DATA/);
      assert.ok(d.files.length > 0);
    }
  });

  it('issue text (summary + description + comments) gives the expected counts with the default pack', () => {
    for (const d of DEMO_ISSUES) {
      const got = {};
      for (const text of [d.summary, d.description.join('\n'), ...d.comments]) {
        for (const [id, c] of Object.entries(countsOf(scanText(text, { activePacks: ['kr-pipa'] })))) got[id] = (got[id] || 0) + c;
      }
      assert.deepStrictEqual(got, d.expectText, d.id);
    }
  });

  it('uses only well-known fake values (no real-looking personal data)', () => {
    const text = DEMO_ISSUES.map((d) => [d.summary, ...d.description, ...d.comments].join('\n')).join('\n');
    const allowed = ['900101-1234568', '4111-1111-1111-1111', 'test@example.com', '010-0000-0000'];
    const found = scanText(text, { activePacks: ['kr-pipa', 'eu-gdpr', 'us-ccpa', 'jp-appi'] }).findings.length;
    assert.strictEqual(found, 5); // 4 values above (email twice)
    for (const v of allowed) assert.ok(text.includes(v), v);
  });

  it('attachments of the first demo issue produce findings with the real parsers', async () => {
    const name = DEMO_ISSUES[0].files[0];
    const ex = await extractText(Buffer.from(DEMO_FILES[name], 'base64'), name);
    assert.ok(ex.ok, ex.error);
    assert.deepStrictEqual(countsOf(scanText(ex.text, { activePacks: ['kr-pipa'] })), EXPECTED[name].expected);
  });

  it('builds the create body with label, prefix and ADF description', () => {
    const body = issueCreateBody(DEMO_ISSUES[0], 'DEMO', '10001');
    assert.deepStrictEqual(body.fields.project, { key: 'DEMO' });
    assert.deepStrictEqual(body.fields.issuetype, { id: '10001' });
    assert.deepStrictEqual(body.fields.labels, [DEMO_LABEL]);
    assert.ok(!/\s/.test(DEMO_LABEL), 'Jira labels cannot contain spaces');
    assert.strictEqual(body.fields.description.type, 'doc');
    assert.strictEqual(body.fields.description.content.length, DEMO_ISSUES[0].description.length);
    assert.strictEqual(commentBody('hi').body.content[0].content[0].text, 'hi');
  });
});

describe('demo data: rules', () => {
  it('picks a standard issue type, preferring Task', () => {
    assert.strictEqual(pickIssueType([{ id: '1', name: 'Epic', hierarchyLevel: 1 }, { id: '2', name: 'Bug', hierarchyLevel: 0 }, { id: '3', name: 'Task', hierarchyLevel: 0 }, { id: '4', name: 'Sub-task', subtask: true, hierarchyLevel: -1 }]), '3');
    assert.strictEqual(pickIssueType([{ id: '2', name: 'Bug', hierarchyLevel: 0 }]), '2');
    assert.strictEqual(pickIssueType([{ id: '4', name: 'Sub-task', subtask: true }]), null);
    assert.strictEqual(pickIssueType(undefined), null);
  });

  it('only project admins or Jira admins, with create/delete permissions', () => {
    const create = ['CREATE_ISSUES', 'CREATE_ATTACHMENTS', 'ADD_COMMENTS'];
    assert.strictEqual(demoPermissionProblem(perm('BROWSE_PROJECTS', ...create), 'create'), 'demo_forbidden');
    assert.strictEqual(demoPermissionProblem(perm('ADMINISTER_PROJECTS', ...create), 'create'), 'demo_forbidden');
    assert.strictEqual(demoPermissionProblem(perm('BROWSE_PROJECTS', 'ADMINISTER_PROJECTS', ...create), 'create'), null);
    assert.strictEqual(demoPermissionProblem(perm('BROWSE_PROJECTS', 'ADMINISTER'), 'create'), 'demo_missing_permission');
    assert.strictEqual(demoPermissionProblem(perm('BROWSE_PROJECTS', 'ADMINISTER'), 'remove'), 'demo_missing_permission');
    assert.strictEqual(demoPermissionProblem(perm('BROWSE_PROJECTS', 'ADMINISTER', 'DELETE_ISSUES'), 'remove'), null);
    assert.strictEqual(demoPermissionProblem(perm('BROWSE_PROJECTS', 'ADMINISTER'), 'status'), null);
    assert.strictEqual(demoPermissionProblem(undefined, 'status'), 'demo_forbidden');
  });

  it('JQL and storage keys only take valid project keys', () => {
    assert.strictEqual(demoJql('demo'), `project = "DEMO" AND labels = "${DEMO_LABEL}" ORDER BY created ASC`);
    assert.strictEqual(demoJql('X" OR 1=1'), null);
    assert.strictEqual(demoStoreKey('demo'), 'demo-issues:DEMO');
    assert.strictEqual(demoStoreKey('../x'), null);
  });

  it('removes only issues with the label, the prefix and a record from this app', () => {
    const record = { issues: [{ id: '1', key: 'D-1' }, { id: '2', key: 'D-2' }, { id: '3', key: 'D-3' }, { id: 'x' }] };
    const search = [
      { id: '1', key: 'D-1', fields: { summary: `${DEMO_PREFIX} a`, labels: [DEMO_LABEL] } },
      { id: '2', key: 'D-2', fields: { summary: 'Real customer issue', labels: [DEMO_LABEL] } }, // 요약이 바뀜
      { id: '3', key: 'D-3', fields: { summary: `${DEMO_PREFIX} c`, labels: [] } },             // 라벨이 빠짐
      { id: '9', key: 'D-9', fields: { summary: `${DEMO_PREFIX} copy`, labels: [DEMO_LABEL] } }, // 이 앱이 만들지 않음
    ];
    assert.deepStrictEqual(removableDemoIssues(search, record), [{ id: '1', key: 'D-1' }]);
    assert.deepStrictEqual(removableDemoIssues(search, null), []);
    assert.deepStrictEqual(normalizeDemoRecord(record).issues.map((i) => i.id), ['1', '2', '3']);
  });

  it('builds a multipart body with the file field and exact bytes', () => {
    const bytes = Buffer.from([0, 1, 2, 255, 13, 10]);
    const { body, contentType } = buildMultipart('suspect-ko.pdf', bytes, 'b0undary');
    assert.strictEqual(contentType, 'multipart/form-data; boundary=b0undary');
    const s = body.toString('latin1');
    assert.ok(s.startsWith('--b0undary\r\nContent-Disposition: form-data; name="file"; filename="suspect-ko.pdf"\r\n'));
    assert.ok(s.endsWith('\r\n--b0undary--\r\n'));
    const start = body.indexOf('\r\n\r\n') + 4;
    assert.ok(body.subarray(start, start + bytes.length).equals(bytes));
    assert.throws(() => buildMultipart('../evil"name', bytes, 'b'), /invalid_file_name/);
    assert.throws(() => buildMultipart('a.txt', bytes, 'bad\r\nboundary'), /invalid_boundary/);
  });

  it('queues one text scan per created issue', () => {
    const jobs = demoTextJobs(['10', 'bad', '11']);
    assert.deepStrictEqual(jobs.map((j) => j.body.issueId), ['10', '11']);
    assert.ok(jobs.every((j) => j.body.type === 'text' && j.body.changed === null && j.body.trigger === 'auto'));
  });
});

describe('demo data: audit event', () => {
  const NOW = Date.parse('2026-12-14T00:00:00Z');

  it('records issue key and file count only, and fits the stored shape', () => {
    const e = buildDemoEvent({ action: 'created', projectKey: 'DEMO', issueKey: 'DEMO-1', issueId: '100', actor: 'abc:123', files: 3, now: NOW });
    assert.strictEqual(e.kind, 'demo');
    assert.strictEqual(e.trigger, 'demo');
    assert.strictEqual(e.result, 'demo_created');
    assert.strictEqual(e.total, 3);
    assert.strictEqual(e.fileName, null);
    const stored = toStoredEvent(e);
    assert.deepStrictEqual(storedEventProblems(stored), []);
    assert.strictEqual(fromStoredEvent(stored).result, 'demo_created');
    assert.ok(TRIGGERS.includes('demo') && FILTER_RESULTS.includes('demo_removed'));
  });

  it('remove failure keeps an error code, not the message', () => {
    const e = buildDemoEvent({ action: 'remove_failed', projectKey: 'DEMO', issueKey: 'DEMO-1', error: 'demo_remove_failed (403)', now: NOW });
    assert.strictEqual(e.result, 'error');
    assert.strictEqual(e.errorCode, 'demo_remove_failed:403');
    assert.strictEqual(buildDemoEvent({ action: 'removed', projectKey: 'DEMO', issueKey: 'DEMO-1', now: NOW }).total, 0);
    assert.throws(() => buildDemoEvent({ action: 'nope' }), /unknown_demo_action/);
  });
});
