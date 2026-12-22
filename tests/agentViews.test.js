const { describe, it } = require('node:test');
const assert = require('node:assert');
const fs = require('node:fs');
const path = require('node:path');
const {
  typeLabel, typeCounts, normalizeCheckText, checkTextResult, checkTextAuditSummary, exceptionsView, auditSummaryView, MAX_CHECK_TEXT,
} = require('../src/agentViews');
const { summarizeIssueText } = require('../src/agentText');
const { normalizeDateInput, normalizeExceptionType } = require('../src/agentInput');
const { scanText } = require('../src/engine/scanner');
const { buildScanEvent, SOURCES } = require('../src/auditEvent');

// 테스트용 가짜 값 (체크섬이 맞는 예시 번호, 실제 개인정보 아님)
const FAKE_RRN = '900101-1234568';
const FAKE_EMAIL = 'test.user@example.com';

describe('Rovo type names: patternId + English name (decision 25)', () => {
  it('maps built-in pattern IDs to the English UI name', () => {
    assert.deepStrictEqual(typeLabel('kr-rrn', '주민등록번호'), { patternId: 'kr-rrn', type: 'Resident registration no. (KR)' });
    assert.deepStrictEqual(typeLabel('common-email', '이메일'), { patternId: 'common-email', type: 'Email address' });
  });

  it('maps old results that only carry a Korean name back to the pattern ID', () => {
    assert.deepStrictEqual(typeLabel('주민등록번호', '주민등록번호'), { patternId: 'kr-rrn', type: 'Resident registration no. (KR)' });
    assert.deepStrictEqual(typeLabel(undefined, '신용카드번호'), { patternId: 'common-card', type: 'Credit card number' });
  });

  it('keeps custom rule names as they are', () => {
    assert.deepStrictEqual(typeLabel('custom-1700000000-ab', '사번'), { patternId: 'custom-1700000000-ab', type: '사번', custom: true });
  });

  it('typeCounts merges keys that resolve to the same pattern and has no Korean built-in names', () => {
    const out = typeCounts({ 'kr-rrn': { name: '주민등록번호', count: 2 }, 주민등록번호: { name: '주민등록번호', count: 1 }, 'common-email': { name: '이메일', count: 5 } });
    assert.deepStrictEqual(out, [
      { patternId: 'common-email', type: 'Email address', count: 5 },
      { patternId: 'kr-rrn', type: 'Resident registration no. (KR)', count: 3 },
    ]);
    assert.ok(!/[가-힣]/.test(JSON.stringify(out)));
  });

  it('issue text summary uses English names with pattern IDs', () => {
    const s = summarizeIssueText([{ status: 'findings', total: 2, summary: 0, description: 2, comments: 0, bySeverity: { high: 1, low: 1 }, byPattern: { 'kr-rrn': { name: '주민등록번호', count: 1 }, 'common-email': { name: '이메일', count: 1 } } }]);
    assert.deepStrictEqual(s.findingsByType.map((t) => [t.patternId, t.type, t.count, t.issues]).sort(), [
      ['common-email', 'Email address', 1, 1],
      ['kr-rrn', 'Resident registration no. (KR)', 1, 1],
    ]);
  });
});

describe('check-text-for-pii', () => {
  it('validates the text input', () => {
    for (const bad of [undefined, null, '', '   ', 42, {}, []]) assert.strictEqual(normalizeCheckText(bad).ok, false);
    assert.strictEqual(normalizeCheckText('x'.repeat(MAX_CHECK_TEXT + 1)).error, 'text_too_long');
    assert.strictEqual(normalizeCheckText('hello').ok, true);
  });

  it('returns counts, types and severity only — never values, masks or offsets', () => {
    const text = `Customer RRN ${FAKE_RRN}, mail ${FAKE_EMAIL}`;
    const raw = scanText(text, { activePacks: ['kr-pipa'] });
    assert.ok(raw.totalFindings >= 2);
    const out = checkTextResult(raw);
    assert.strictEqual(out.status, 'findings');
    assert.strictEqual(out.containsPersonalData, true);
    assert.strictEqual(out.totalFindings, raw.totalFindings);
    const rrn = out.findingsByType.find((t) => t.patternId === 'kr-rrn');
    assert.deepStrictEqual(rrn, { patternId: 'kr-rrn', type: 'Resident registration no. (KR)', count: 1, severity: 'high' });
    const json = JSON.stringify(out);
    for (const leak of [FAKE_RRN, '900101', '1234568', FAKE_EMAIL, 'test.user', 'example.com', '*', 'masked', 'offset', '"findings":']) {
      assert.ok(!json.includes(leak), `must not include ${leak}`);
    }
  });

  it('clean text', () => {
    const out = checkTextResult(scanText('Meeting notes without personal data.', { activePacks: ['kr-pipa'] }));
    assert.deepStrictEqual(out, { status: 'clean', containsPersonalData: false, totalFindings: 0, findingsBySeverity: { high: 0, medium: 0, low: 0 }, findingsByType: [] });
  });

  it('custom rule severity comes from the finding', () => {
    const out = checkTextResult({ totalFindings: 1, bySeverity: { medium: 1 }, byPattern: { 'custom-1-a': { name: 'Employee no.', count: 1 } }, findings: [{ patternId: 'custom-1-a', severity: 'medium', masked: 'EM***' }] });
    assert.deepStrictEqual(out.findingsByType, [{ patternId: 'custom-1-a', type: 'Employee no.', custom: true, count: 1, severity: 'medium' }]);
    assert.ok(!JSON.stringify(out).includes('EM***'));
  });

  it('audit event: trigger agent, source agent_text, counts only', () => {
    assert.ok(SOURCES.includes('agent_text'));
    const raw = scanText(`RRN ${FAKE_RRN}`, { activePacks: ['kr-pipa'] });
    const e = buildScanEvent({ summary: checkTextAuditSummary(raw), projectKey: 'HR', actor: 'abc-123', trigger: 'agent', source: 'agent_text', now: 0 });
    assert.strictEqual(e.trigger, 'agent');
    assert.strictEqual(e.source, 'agent_text');
    assert.strictEqual(e.result, 'findings');
    assert.strictEqual(e.total, 1);
    assert.strictEqual(e.attachmentId, null);
    assert.strictEqual(e.fileName, null);
    assert.ok(!JSON.stringify(e).includes('900101'));
  });
});

describe('date and type inputs', () => {
  it('parses ISO dates and rejects anything else', () => {
    assert.deepStrictEqual(normalizeDateInput(undefined), { ok: true, ms: null });
    assert.strictEqual(normalizeDateInput('2026-12-01').ms, Date.parse('2026-12-01T00:00:00Z'));
    assert.strictEqual(normalizeDateInput('2026-12-01', { endOfDay: true }).ms, Date.parse('2026-12-02T00:00:00Z') - 1);
    assert.strictEqual(normalizeDateInput('2026-12-01T09:00:00Z').ms, Date.parse('2026-12-01T09:00:00Z'));
    for (const bad of ['this month', '12/01/2026', '2026-13-01', '2026-12-01; DROP', {}, 'x']) {
      assert.strictEqual(normalizeDateInput(bad).ok, false, `should reject ${JSON.stringify(bad)}`);
    }
  });

  it('normalizes exception types', () => {
    assert.strictEqual(normalizeExceptionType('false positive'), 'false_positive');
    assert.strictEqual(normalizeExceptionType('Accepted-Risk'), 'accepted_risk');
    assert.strictEqual(normalizeExceptionType('ignored'), null);
  });
});

describe('get-exceptions view', () => {
  const list = [
    { issueKey: 'HR-1', target: 'attachment', attachmentId: '10', fileName: 'a.pdf', type: 'false_positive', reason: 'test data', by: 'acc-1', at: '2026-12-03T00:00:00.000Z', total: 2 },
    { issueKey: 'HR-2', target: 'text', attachmentId: null, fileName: null, type: 'accepted_risk', reason: `contact ${FAKE_EMAIL}`, by: 'acc-2', at: '2026-11-20T00:00:00.000Z', total: 1 },
  ];
  const hasPii = (r) => scanText(r, { activePacks: ['kr-pipa'] }).totalFindings > 0;

  it('lists target, type, who and when; no reasons for non-admins', () => {
    const v = exceptionsView(list, { names: { 'acc-1': 'Privacy Officer' } });
    assert.strictEqual(v.total, 2);
    assert.deepStrictEqual(v.byType, { false_positive: 1, accepted_risk: 1 });
    assert.deepStrictEqual(v.exceptions[0], {
      issueKey: 'HR-1', target: 'attachment', attachmentId: '10', fileName: 'a.pdf', exceptionType: 'false_positive',
      designatedBy: { accountId: 'acc-1', displayName: 'Privacy Officer' }, designatedAt: '2026-12-03T00:00:00.000Z', findingsWhenDesignated: 2,
    });
    assert.strictEqual(v.exceptions[1].target, 'issue_text');
    assert.ok(!JSON.stringify(v).includes('reason"'));
  });

  it('admins get reasons, but a reason with personal data is withheld', () => {
    const v = exceptionsView(list, { includeReason: true, reasonHasPii: hasPii });
    assert.strictEqual(v.exceptions[0].reason, 'test data');
    assert.strictEqual(v.exceptions[1].reasonWithheld, 'contains_personal_data');
    assert.ok(!JSON.stringify(v).includes(FAKE_EMAIL));
  });

  it('filters by period and type', () => {
    const dec = exceptionsView(list, { from: Date.parse('2026-12-01T00:00:00Z'), to: Date.parse('2026-12-31T23:59:59Z') });
    assert.deepStrictEqual(dec.exceptions.map((x) => x.issueKey), ['HR-1']);
    const ar = exceptionsView(list, { exceptionType: 'accepted_risk' });
    assert.deepStrictEqual(ar.exceptions.map((x) => x.issueKey), ['HR-2']);
  });
});

describe('get-audit-summary view', () => {
  it('counts scans, findings, deletions and exceptions; no rows', () => {
    const events = [
      { kind: 'scan', source: 'attachment', trigger: 'auto', result: 'findings', total: 3, high: 1, medium: 0, low: 2, fileName: 'x.xlsx', issueKey: 'HR-1' },
      { kind: 'scan', source: 'agent_text', trigger: 'agent', result: 'clean', total: 0 },
      { kind: 'scan', source: 'text', trigger: 'auto', result: 'error', total: 0 },
      { kind: 'attachment', trigger: 'delete', result: 'deleted' },
      { kind: 'exception', trigger: 'exception', result: 'exception_set' },
      { kind: 'exception', trigger: 'exception', result: 'exception_cleared' },
      { kind: 'exception', trigger: 'exception', result: 'exception_released' },
      { kind: 'settings', trigger: 'settings', result: 'changed' },
    ];
    const v = auditSummaryView(events);
    assert.deepStrictEqual(v, {
      scans: 3, scansWithFindings: 1, scanErrors: 1, findingsDetected: 3, findingsBySeverity: { high: 1, medium: 0, low: 2 },
      scansBySource: { attachment: 1, agent_text: 1, text: 1 }, rovoTextChecks: 1,
      attachmentsDeleted: 1, deleteFailures: 0, exceptionsSet: 1, exceptionsCleared: 1, exceptionsAutoReleased: 1,
      eventsByTrigger: { auto: 2, agent: 1, delete: 1, exception: 3 },
    });
    assert.ok(!JSON.stringify(v).includes('x.xlsx'));
  });
});

describe('manifest: Rovo agent, reusable actions and skills', () => {
  const manifest = fs.readFileSync(path.join(__dirname, '..', 'manifest.yml'), 'utf8');
  const section = (name) => {
    const m = new RegExp(`\\n  ${name.replace(':', '\\:')}:\\n([\\s\\S]*?)(?=\\n  [a-zA-Z][\\w:]*:\\n|\\npermissions:)`).exec(manifest);
    return m ? m[1] : '';
  };
  const ACTIONS = ['get-scan-summary', 'get-project-attachments', 'scan-attachment', 'check-text-for-pii', 'get-exceptions', 'get-audit-summary'];
  const actionKeys = [...section('action').matchAll(/^    - key: (\S+)$/gm)].map((m) => m[1]);
  const functionKeys = [...section('function').matchAll(/^    - key: (\S+)$/gm)].map((m) => m[1]);

  it('declares every action, its function, and lists them on the agent and the MCP server', () => {
    assert.deepStrictEqual(actionKeys, ACTIONS);
    for (const fn of [...section('action').matchAll(/^      function: (\S+)$/gm)].map((m) => m[1])) assert.ok(functionKeys.includes(fn), fn);
    const agent = section('rovo:agent');
    const mcp = section('rovo:mcp');
    for (const a of ACTIONS) {
      assert.ok(new RegExp(`^        - ${a}$`, 'm').test(agent), `agent lists ${a}`);
      assert.ok(new RegExp(`^        - ${a}$`, 'm').test(mcp), `mcp lists ${a}`);
    }
    assert.ok(/name: PII Scanner tools/.test(mcp));
  });

  it('action descriptions fit the 255-character limit', () => {
    for (const m of section('action').matchAll(/^      description: "(.*)"$/gm)) assert.ok(m[1].length <= 255, m[1]);
    assert.strictEqual([...section('action').matchAll(/^      description: /gm)].length, ACTIONS.length);
  });

  it('each skill has SKILL.md whose name matches its directory and lists its tools', () => {
    const skills = [...section('rovo:skill').matchAll(/- key: (\S+)\n\s+source:\n\s+dir: (\S+)\n\s+dependencies:\n\s+tools:\n((?:\s+- \S+\n)+)/g)];
    assert.strictEqual(skills.length, 2);
    for (const [, key, dir, toolsBlock] of skills) {
      const tools = [...toolsBlock.matchAll(/- (\S+)/g)].map((m) => m[1]);
      const md = fs.readFileSync(path.join(__dirname, '..', dir, 'SKILL.md'), 'utf8');
      const front = /^---\n([\s\S]*?)\n---\n/.exec(md)[1];
      const name = /^name: (.+)$/m.exec(front)[1];
      assert.strictEqual(name, path.basename(dir));
      assert.ok(/^[a-z0-9]+(-[a-z0-9]+)*$/.test(name) && name.length <= 55);
      const desc = /^description: (.+)$/m.exec(front)[1];
      assert.ok(desc.length >= 50 && desc.length <= 1024);
      const allowed = /^allowed-tools: (.+)$/m.exec(front)[1].split(' ');
      for (const t of tools) {
        assert.ok(ACTIONS.includes(t), `${key}: ${t} is an action`);
        assert.ok(allowed.includes(t), `${key}: allowed-tools includes ${t}`);
      }
      assert.ok(new RegExp(`^        - ${key}$`, 'm').test(section('rovo:agent')), `agent uses skill ${key}`);
    }
  });

  it('agent prompt tells the agent to translate type names; no old agent name', () => {
    assert.ok(/Translate type names into the\s+user's language/.test(manifest));
    assert.ok(!/Compliance Advisor/.test(manifest));
    assert.ok(/^    - key: pii-scanner\n      name: PII Scanner$/m.test(section('rovo:agent')), 'agent key pii-scanner, name PII Scanner');
    assert.ok(!/compliance-advisor/.test(manifest));
  });
});
