const { describe, it } = require('node:test');
const assert = require('node:assert');
const {
  COMMENT_PROP_KEY, commentRows, commentState, buildFindingsAdf, buildResolvedAdf, planTextComment, commentSignature,
  isTextAlertText, normalizeCommentRecord, decideCommentAction, adoptExistingComment, severityOf, MAX_ROWS,
} = require('../src/commentAdf');
const { toSourceResult, buildTextResult, adfToText, isAppAuthoredComment, humanComments, textJobFromEvent } = require('../src/issueText');
const { startsWithAppMarker } = require('../src/commentText');
const { scanText, formatComment } = require('../src/engine/scanner');

// 가상 데이터 (실존 인물 아님). 주민등록번호는 체크섬이 맞는 테스트 값.
const RRN = '900101-1234568';
const EMAIL = 'hong.gildong@example.com';
const CARD = '4111-1111-1111-1111';
const PHONE = '010-1234-5678';
const AT = '2026-12-15T00:00:00.000Z';
const ALL_ON = { comments: true, summary: true, description: true, attachments: true };

const scan = (text) => scanText(text, { activePacks: ['kr-pipa'] });
const p = (...content) => ({ type: 'paragraph', content });
const txt = (text) => ({ type: 'text', text });
const doc = (...content) => ({ type: 'doc', version: 1, content });
const build = ({ summary = 't', description = 't', comments = [] } = {}) => buildTextResult({
  summary: toSourceResult(scan(summary), AT),
  description: toSourceResult(scan(description), AT),
  comments: comments.map(([id, text]) => ({ id, result: toSourceResult(scan(text), AT) })),
  now: new Date(AT),
});

/** 모든 노드를 돈다 (parent 포함) */
function walk(node, fn, parent = null) {
  if (!node || typeof node !== 'object') return;
  fn(node, parent);
  for (const c of node.content || []) walk(c, fn, node);
}

/**
 * 공식 ADF 규칙 중 이 댓글이 쓰는 부분 확인 (developer.atlassian.com/cloud/jira/platform/apis/document/ ·
 * @atlaskit/adf-schema full.json, 2026-12 확인):
 * - doc: version 1, 최상위에 panel·table·paragraph만
 * - panel: panelType 필수, content는 paragraph·heading·bulletList·orderedList 등 (table 안 됨)
 * - table → tableRow → tableHeader/tableCell → paragraph (1개 이상)
 * - status: attrs.text(빈 문자열 안 됨)·color(neutral|purple|blue|red|yellow|green) 필수, marks 없음
 * - text: 빈 문자열 안 됨
 */
function assertValidAdf(adf) {
  assert.strictEqual(adf.type, 'doc');
  assert.strictEqual(adf.version, 1);
  for (const top of adf.content) assert.ok(['panel', 'table', 'paragraph'].includes(top.type), top.type);
  walk(adf, (n, parent) => {
    switch (n.type) {
      case 'panel':
        assert.strictEqual(parent.type, 'doc');
        assert.ok(['info', 'note', 'warning', 'success', 'error'].includes(n.attrs.panelType));
        assert.ok(n.content.length >= 1);
        for (const c of n.content) assert.ok(['paragraph', 'heading', 'bulletList', 'orderedList'].includes(c.type), `panel > ${c.type}`);
        break;
      case 'table':
        assert.strictEqual(parent.type, 'doc', 'table must be a top-level block');
        assert.ok(n.content.length >= 1);
        for (const r of n.content) assert.strictEqual(r.type, 'tableRow');
        break;
      case 'tableRow':
        for (const c of n.content) assert.ok(['tableHeader', 'tableCell'].includes(c.type));
        break;
      case 'tableHeader':
      case 'tableCell':
        assert.ok(n.content.length >= 1);
        for (const c of n.content) assert.strictEqual(c.type, 'paragraph');
        break;
      case 'status':
        assert.ok(n.attrs.text.length >= 1);
        assert.match(n.attrs.color, /^(neutral|purple|blue|red|yellow|green)$/);
        assert.strictEqual(n.marks, undefined);
        assert.strictEqual(n.content, undefined);
        break;
      case 'text':
        assert.ok(typeof n.text === 'string' && n.text.length >= 1);
        break;
      case 'doc':
      case 'paragraph':
        break;
      default:
        assert.fail(`unexpected node ${n.type}`);
    }
  });
}

const statuses = (adf) => {
  const out = [];
  walk(adf, (n) => { if (n.type === 'status') out.push(n.attrs); });
  return out;
};

describe('alert comment rows', () => {
  it('lists location, type, count and severity, highest risk first', () => {
    const text = build({ summary: `phone ${PHONE}`, description: `주민등록번호 ${RRN} mail ${EMAIL} ${EMAIL.replace('hong', 'kim')}`, comments: [['5', `card ${CARD}`]] });
    const rows = commentRows(text, ALL_ON, 'en');
    assert.deepStrictEqual(rows.map((r) => [r.label, r.name, r.count, r.severity]), [
      ['Description', 'Resident registration no. (KR)', 1, 'high'],
      ['Comment', 'Credit card number', 1, 'high'],
      ['Description', 'Email address', 2, 'low'],
      ['Summary', 'Phone number (KR)', 1, 'low'],
    ]);
  });

  it('labels several comments and uses Korean names', () => {
    const text = build({ comments: [['5', `a ${EMAIL}`], ['6', `b ${EMAIL}`]] });
    assert.deepStrictEqual(commentRows(text, ALL_ON, 'ko').map((r) => [r.label, r.name, r.count]), [['댓글 2개', '이메일', 2]]);
  });

  it('leaves out sources whose scan target is off (decision 15)', () => {
    const text = build({ summary: `phone ${PHONE}`, description: `RRN ${RRN}` });
    const rows = commentRows(text, { ...ALL_ON, description: false }, 'en');
    assert.deepStrictEqual(rows.map((r) => r.location), ['summary']);
  });

  it('falls back to the built-in severity for results stored before severity was kept', () => {
    assert.strictEqual(severityOf('kr-rrn', undefined), 'high');
    assert.strictEqual(severityOf('common-email', undefined), 'low');
    assert.strictEqual(severityOf('custom-1-x', undefined), 'medium');
    assert.strictEqual(severityOf('custom-1-x', 'high'), 'high');
    const old = build({ description: `RRN ${RRN}` });
    delete old.groups.description.byPattern['kr-rrn'].severity;
    assert.strictEqual(commentRows(old, ALL_ON, 'en')[0].severity, 'high');
  });
});

describe('findings comment ADF', () => {
  const text = build({ summary: `phone ${PHONE}`, description: `주민등록번호 ${RRN} mail ${EMAIL}`, comments: [['5', `card ${CARD}`]] });

  it('never contains detected values, raw or masked', () => {
    for (const lang of ['en', 'ko']) {
      const json = JSON.stringify(planTextComment(text, ALL_ON, lang));
      for (const v of [RRN, EMAIL, CARD, PHONE, '900101', '1234568', 'hong.gildong']) assert.ok(!json.includes(v), `${lang}: ${v}`);
      for (const f of scan(`${RRN} ${EMAIL} ${CARD} ${PHONE}`).findings) assert.ok(!json.includes(f.masked), `${lang}: ${f.masked}`);
    }
  });

  it('follows the ADF node rules (panel, top-level table, status)', () => {
    for (const lang of ['en', 'ko']) {
      assertValidAdf(planTextComment(text, ALL_ON, lang).adf);
      assertValidAdf(buildResolvedAdf(lang));
    }
  });

  it('is a warning panel with a bold title that starts with the app marker (English)', () => {
    const { state, adf } = planTextComment(text, ALL_ON, 'en');
    assert.strictEqual(state, 'warning');
    const [panel, table, action, hint] = adf.content;
    assert.strictEqual(panel.type, 'panel');
    assert.strictEqual(panel.attrs.panelType, 'warning');
    const title = panel.content[0].content[0];
    assert.strictEqual(title.text, '[PII detected] PII Scanner: 4 possible personal data items found');
    assert.deepStrictEqual(title.marks, [{ type: 'strong' }]);
    assert.strictEqual(panel.content[1].content[0].text, 'Detected values are not shown or stored.');
    assert.strictEqual(table.type, 'table');
    assert.deepStrictEqual(table.content[0].content.map((c) => c.content[0].content[0].text), ['Location', 'Type', 'Count', 'Risk']);
    assert.strictEqual(table.content.length, 5);
    assert.ok(action.content[0].text.includes("Jira's change history"));
    assert.ok(hint.content[0].text.includes('exception'));
  });

  it('is Korean when set', () => {
    const { adf } = planTextComment(text, ALL_ON, 'ko');
    assert.strictEqual(adf.content[0].content[0].content[0].text, '[개인정보 탐지] PII Scanner: 개인정보 4건 발견');
    assert.strictEqual(adf.content[0].content[1].content[0].text, '탐지된 값은 표시·저장하지 않습니다.');
    assert.deepStrictEqual(adf.content[1].content[0].content.map((c) => c.content[0].content[0].text), ['위치', '유형', '건수', '위험도']);
    assert.deepStrictEqual(statuses(adf).map((s) => s.text), ['높음', '높음', '낮음', '낮음']);
    assert.ok(adf.content[2].content[0].text.includes('Jira 변경 이력'));
  });

  it('shows risk as status lozenges in order: HIGH red, MEDIUM yellow, LOW neutral', () => {
    const rows = [
      { location: 'summary', label: 'Summary', patternId: 'a', name: 'A', count: 1, severity: 'low' },
      { location: 'summary', label: 'Summary', patternId: 'b', name: 'B', count: 1, severity: 'high' },
      { location: 'summary', label: 'Summary', patternId: 'c', name: 'C', count: 1, severity: 'medium' },
    ];
    // buildFindingsAdf는 받은 순서를 지킨다. 정렬은 commentRows가 한다.
    assert.deepStrictEqual(statuses(buildFindingsAdf(rows, 'en')).map((s) => `${s.text}:${s.color}`), ['LOW:neutral', 'HIGH:red', 'MEDIUM:yellow']);
    const custom = buildTextResult({
      description: { status: 'findings', total: 3, bySeverity: { high: 1, medium: 1, low: 1 }, byPattern: { 'common-email': { name: 'e', count: 1, severity: 'low' }, 'custom-1-x': { name: 'Employee ID', count: 1, severity: 'medium' }, 'kr-rrn': { name: 'r', count: 1, severity: 'high' } } },
      enabled: ['description'], now: new Date(AT),
    });
    assert.deepStrictEqual(statuses(planTextComment(custom, ALL_ON, 'en').adf).map((s) => `${s.text}:${s.color}`), ['HIGH:red', 'MEDIUM:yellow', 'LOW:neutral']);
  });

  it('caps the table and says how many rows were left out', () => {
    const rows = Array.from({ length: MAX_ROWS + 3 }, (_, i) => ({ location: 'comments', label: 'Comment', patternId: `p${i}`, name: `P${i}`, count: 1, severity: 'low' }));
    const adf = buildFindingsAdf(rows, 'en');
    assert.strictEqual(adf.content[1].content.length, MAX_ROWS + 1);
    assert.strictEqual(adf.content[2].content[0].text, '+3');
    assert.ok(adf.content[0].content[0].content[0].text.includes(`${MAX_ROWS + 3} possible`));
    assertValidAdf(adf);
  });
});

describe('resolved comment', () => {
  it('is a success panel that keeps the marker', () => {
    const en = buildResolvedAdf('en');
    assert.strictEqual(en.content.length, 1);
    assert.strictEqual(en.content[0].attrs.panelType, 'success');
    assert.strictEqual(en.content[0].content[0].content[0].text, '[PII detected] ✅ PII Scanner: personal data is no longer found');
    assert.strictEqual(buildResolvedAdf('ko').content[0].content[0].content[0].text, '[개인정보 탐지] ✅ PII Scanner: 개인정보가 더 이상 발견되지 않습니다');
  });

  it('is planned when every enabled source is clean, and nothing is planned on errors', () => {
    const plan = planTextComment(build(), ALL_ON, 'en');
    assert.strictEqual(plan.state, 'resolved');
    assert.strictEqual(plan.adf.content[0].attrs.panelType, 'success');
    assert.strictEqual(planTextComment(buildTextResult({ error: 'issue_read_failed (500)', now: new Date(AT) }), ALL_ON, 'en'), null);
    assert.strictEqual(commentState(build({ description: `RRN ${RRN}` }), ALL_ON), 'warning');
    // 탐지가 있는 소스를 끄면 남은 켠 소스 기준으로 해결
    assert.strictEqual(commentState(build({ description: `RRN ${RRN}` }), { ...ALL_ON, description: false }), 'resolved');
  });
});

describe('one comment per issue: create, update, resolve, detect again', () => {
  const warn = planTextComment(build({ description: `RRN ${RRN}` }), ALL_ON, 'en');
  const warn2 = planTextComment(build({ description: `RRN ${RRN} ${EMAIL}` }), ALL_ON, 'en');
  const clean = planTextComment(build(), ALL_ON, 'en');

  it('never comments on an issue that was clean from the start', () => {
    assert.deepStrictEqual(decideCommentAction(clean, null), { action: 'none' });
  });

  it('creates the first comment only when findings appear and creation is allowed', () => {
    assert.deepStrictEqual(decideCommentAction(warn, null), { action: 'create' });
    assert.deepStrictEqual(decideCommentAction(warn, null, { allowCreate: false }), { action: 'none' });
  });

  it('rewrites the same comment when counts change, and leaves it alone when they do not', () => {
    const rec = { id: '100', state: 'warning', sig: warn.sig };
    assert.deepStrictEqual(decideCommentAction(warn, rec), { action: 'none' });
    assert.deepStrictEqual(decideCommentAction(warn2, rec), { action: 'update', id: '100' });
    // 만들기가 막힌 작업(일괄 스캔·댓글 삭제 후 재스캔)도 기존 댓글은 고쳐 쓴다
    assert.deepStrictEqual(decideCommentAction(warn2, rec, { allowCreate: false }), { action: 'update', id: '100' });
  });

  it('resolves the warning comment, then turns it back into a warning on new findings', () => {
    assert.deepStrictEqual(decideCommentAction(clean, { id: '100', state: 'warning', sig: warn.sig }), { action: 'update', id: '100' });
    const resolved = { id: '100', state: 'resolved', sig: clean.sig };
    assert.deepStrictEqual(decideCommentAction(clean, resolved), { action: 'none' });
    assert.deepStrictEqual(decideCommentAction(warn, resolved), { action: 'update', id: '100' });
  });

  it('signature changes with language and counts, never with values', () => {
    const ko = planTextComment(build({ description: `RRN ${RRN}` }), ALL_ON, 'ko');
    assert.notStrictEqual(ko.sig, warn.sig);
    assert.notStrictEqual(warn2.sig, warn.sig);
    const a = planTextComment(build({ description: 'mail a.person@example.com' }), ALL_ON, 'en');
    const b = planTextComment(build({ description: 'mail other.person@example.org' }), ALL_ON, 'en');
    assert.strictEqual(a.sig, b.sig);
    assert.ok(!a.sig.includes('example'));
    assert.ok(commentSignature('warning', [], 'en').length <= 40);
  });

  it('normalizes the stored record', () => {
    assert.strictEqual(COMMENT_PROP_KEY, 'pii-scan-comment');
    assert.strictEqual(normalizeCommentRecord(null), null);
    assert.strictEqual(normalizeCommentRecord({ id: 'abc' }), null);
    assert.deepStrictEqual(normalizeCommentRecord({ id: 12, state: 'resolved', sig: 's' }), { id: '12', state: 'resolved', sig: 's' });
    assert.deepStrictEqual(normalizeCommentRecord({ id: '12', state: 'weird' }), { id: '12', state: 'warning', sig: '' });
  });
});

describe('recognizing the panel comment as our own', () => {
  const panel = planTextComment(build({ description: `RRN ${RRN}` }), ALL_ON, 'en').adf;
  const panelKo = planTextComment(build({ description: `RRN ${RRN}` }), ALL_ON, 'ko').adf;

  it('text of the panel comment starts with the marker (both states, both languages)', () => {
    for (const adf of [panel, panelKo, buildResolvedAdf('en'), buildResolvedAdf('ko')]) {
      const t = adfToText(adf);
      assert.ok(startsWithAppMarker(t), t.split('\n')[0]);
      assert.ok(isTextAlertText(t));
    }
  });

  it('app comment without account type is still skipped by the marker (no loop)', () => {
    const c = { id: '9', author: { accountId: 'x' }, body: panel };
    assert.strictEqual(isAppAuthoredComment(c), true);
    assert.deepStrictEqual(humanComments([c]), []);
    const event = { eventType: 'avi:jira:commented:issue', issue: { id: '1' }, comment: { id: '9', author: { accountType: 'app' }, body: panel } };
    assert.strictEqual(textJobFromEvent(event), null);
  });

  it('old plain-text comments are still recognized', () => {
    const legacyEn = doc(p(txt('[PII detected] Possible personal data was found in the issue text.')), p(txt('Description: Resident registration no. (KR) 1 (values are not shown)')));
    const legacyKo = doc(p(txt('[개인정보 탐지] 이슈 본문에서 개인정보로 의심되는 항목이 발견되었습니다.')));
    for (const body of [legacyEn, legacyKo]) {
      assert.ok(isTextAlertText(adfToText(body)));
      assert.strictEqual(isAppAuthoredComment({ id: '1', author: {}, body }), true);
    }
  });

  it('attachment comments are not mistaken for the issue-text comment', () => {
    assert.strictEqual(isTextAlertText(formatComment(scan(`RRN ${RRN}`), 'a.txt', 'en')), false);
    assert.strictEqual(isTextAlertText(formatComment(scan(`RRN ${RRN}`), 'a.txt', 'ko')), false);
    assert.strictEqual(isTextAlertText('PII Scanner: quoted by a person'), false);
  });

  it('adopts the latest old issue-text comment written by this app', () => {
    const legacy = (id, accountId, accountType = 'app') => ({ id, author: { accountId, accountType }, body: doc(p(txt('[PII detected] Possible personal data was found in the issue text.'))) });
    const attach = { id: '30', author: { accountId: 'app-1', accountType: 'app' }, body: doc(p(txt(formatComment(scan(`RRN ${RRN}`), 'a.txt', 'en').split('\n')[0]))) };
    const human = { id: '40', author: { accountId: 'u1', accountType: 'atlassian' }, body: doc(p(txt('[PII detected] Possible personal data was found in the issue text.'))) };
    const list = [legacy('10', 'app-1'), legacy('20', 'app-1'), legacy('25', 'other-app'), attach, human];
    assert.deepStrictEqual(adoptExistingComment(list, 'app-1'), { id: '20', state: 'warning', sig: '' });
    assert.strictEqual(adoptExistingComment([attach, human], 'app-1'), null);
    // 앱 계정 ID를 모르면 계정 유형 app만
    assert.strictEqual(adoptExistingComment(list, null).id, '25');
    // 이어받은 댓글은 서명이 없어 새 모양으로 고쳐 쓴다
    const warn = planTextComment(build({ description: `RRN ${RRN}` }), ALL_ON, 'en');
    assert.deepStrictEqual(decideCommentAction(warn, adoptExistingComment(list, 'app-1')), { action: 'update', id: '20' });
  });
});
