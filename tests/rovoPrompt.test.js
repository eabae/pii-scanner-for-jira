const { describe, it, before } = require('node:test');
const assert = require('node:assert');
const fs = require('node:fs');
const path = require('node:path');

// "Ask Rovo" 질문 문구 (decisions.md 28). 화면 코드(ESM .mjs)를 동적 import로 불러 테스트한다.
let r;
before(async () => {
  r = await import('../static/main/src/rovoPrompt.mjs');
});

const en = JSON.parse(fs.readFileSync(path.join(__dirname, '../static/main/src/en.json'), 'utf8'));
const ko = JSON.parse(fs.readFileSync(path.join(__dirname, '../static/main/src/ko.json'), 'utf8'));

// i18next와 같은 {{name}} 치환만 하는 작은 t
function tFor(dict) {
  return (key, vars = {}) => {
    const s = key.split('.').reduce((o, k) => (o ? o[k] : undefined), dict);
    if (typeof s !== 'string') throw new Error(`missing ${key}`);
    return s.replace(/\{\{(\w+)\}\}/g, (_, k) => String(vars[k]));
  };
}
const tEn = tFor(en);
const tKo = tFor(ko);

// 가짜 값만 쓴다. masked에 든 문자열이 질문에 나오면 안 된다.
const FAKE_MASKED = '90****-*******';
const findings = [
  { patternId: 'kr-rrn', patternName: 'Resident registration no. (KR)', severity: 'high', masked: FAKE_MASKED },
  { patternId: 'kr-rrn', patternName: 'Resident registration no. (KR)', severity: 'high', masked: FAKE_MASKED },
  { patternId: 'email', patternName: 'Email', severity: 'medium', masked: 't***@e***.com' },
];

describe('rovoOpenPayload', () => {
  it('opens the app\'s own Forge agent (manifest key, under 30 chars)', () => {
    const p = r.rovoOpenPayload('hi');
    assert.deepStrictEqual(p, { type: 'forge', agentKey: 'pii-scanner', agentName: 'PII Scanner', prompt: 'hi' });
    assert.ok(p.agentKey.length <= 30 && p.agentName.length <= 30);
    const manifest = fs.readFileSync(path.join(__dirname, '../manifest.yml'), 'utf8');
    assert.match(manifest, /rovo:agent:\n\s+- key: pii-scanner\n\s+name: PII Scanner\n/);
  });
});

describe('reportPrompt / auditPrompt', () => {
  it('includes the project key and period in the user language', () => {
    const q = r.reportPrompt(tEn, { projectKey: 'HR', from: '2026-12-01', to: '2026-12-14' });
    assert.match(q, /Jira project HR for 2026-12-01 to 2026-12-14/);
    assert.match(q, /3 risks/);
    const k = r.auditPrompt(tKo, { projectKey: 'HR', from: '2026-12-01', to: '2026-12-14' });
    assert.match(k, /HR에서 2026-12-01부터 2026-12-14까지 고위험/);
  });

  it('falls back without a period and rejects bad keys', () => {
    assert.match(r.auditPrompt(tEn, { projectKey: 'HR' }), /last 30 days/);
    assert.match(r.reportPrompt(tKo, { projectKey: 'HR', from: 'x', to: '' }), /준수 현황/);
    assert.strictEqual(r.reportPrompt(tEn, { projectKey: 'hr"; drop' }), null);
    assert.strictEqual(r.auditPrompt(tEn, {}), null);
  });
});

describe('detailPrompt', () => {
  it('lists types with counts, never masked values', () => {
    const q = r.detailPrompt(tEn, { issueKey: 'HR-12', fileName: 'customers.xlsx', findings });
    assert.match(q, /"customers\.xlsx" on issue HR-12/);
    assert.match(q, /Resident registration no\. \(KR\) ×2, Email ×1/);
    assert.match(q, /PIPA, GDPR, CCPA and APPI/);
    assert.ok(!q.includes(FAKE_MASKED) && !q.includes('t***'));
  });

  it('uses the screen language type names and the issue text wording', () => {
    const label = (id, name) => (ko.patterns && ko.patterns[id]) || name;
    const q = r.detailPrompt(tKo, { issueKey: 'HR-3', isText: true, findings, typeLabel: label });
    assert.match(q, /HR-3의 본문/);
    assert.match(q, new RegExp(`${ko.patterns['kr-rrn']} ×2`));
  });

  it('keeps file names on one line and short', () => {
    const q = r.detailPrompt(tEn, { issueKey: 'HR-1', fileName: `a\nb\t${'x'.repeat(300)}.csv`, findings });
    assert.ok(!q.includes('\n'));
    assert.match(q, /"a b x+…"/);
  });

  it('returns null without findings or keys', () => {
    assert.strictEqual(r.detailPrompt(tEn, { issueKey: 'HR-1', fileName: 'a.csv', findings: [] }), null);
    assert.strictEqual(r.detailPrompt(tEn, { issueKey: 'bad', fileName: 'a.csv', findings }), null);
    assert.strictEqual(r.detailPrompt(tEn, { issueKey: 'HR-1', fileName: '', findings }), null);
  });
});

describe('rovo strings', () => {
  it('en and ko have the same keys', () => {
    const keys = (o, p = '') => Object.entries(o).flatMap(([k, v]) => (typeof v === 'object' ? keys(v, `${p}${k}.`) : [`${p}${k}`])).sort();
    assert.deepStrictEqual(keys(ko.rovo), keys(en.rovo));
  });
});
