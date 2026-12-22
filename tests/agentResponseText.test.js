// Rovo 액션(= rovo:mcp 도구) 응답에 원문 텍스트 필드가 없는지 확인한다 (결정 11·25·37).
// 이슈 요약·설명·댓글은 스캔 대상 본문이라, 탐지 값이 아니어도 그 안에 개인정보가 있을 수 있다.
// 응답에는 키·ID·파일 이름·상태·건수만 넣는다. 가짜 값만 쓴다(실제 개인정보 아님).
const { describe, it } = require('node:test');
const assert = require('node:assert');
const fs = require('fs');
const path = require('path');
const {
  attachmentListItem, checkTextResult, exceptionsView, auditSummaryView,
} = require('../src/agentViews');
const { summarizeIssueText } = require('../src/agentText');

const FAKE_RRN = '900101-1234568';
const FAKE_MASKED = '90****-*******';
const FAKE_EMAIL = 'test@example.com';

// 응답에 있으면 안 되는 키: 이슈 본문·댓글·파일 내용·탐지 값
const TEXT_KEYS = new Set([
  'issueSummary', 'summary', 'description', 'comment', 'comments', 'body', 'text', 'content',
  'snippet', 'excerpt', 'masked', 'value', 'values', 'match', 'matches', 'findings', 'raw',
]);

/** 응답 객체 안에 원문 텍스트 키·값이 없음을 확인한다 */
function assertNoText(obj, where) {
  const json = JSON.stringify(obj);
  for (const leak of [FAKE_RRN, FAKE_MASKED, FAKE_EMAIL, 'Customer list']) {
    assert.ok(!json.includes(leak), `${where}: response contains "${leak}"`);
  }
  (function walk(v, p) {
    if (Array.isArray(v)) return v.forEach((x, i) => walk(x, `${p}[${i}]`));
    if (v && typeof v === 'object') {
      for (const [k, x] of Object.entries(v)) {
        // 건수(숫자)는 괜찮다(예: findingsBySource.summary = 2). 문자열·배열·객체면 원문일 수 있다
        if (k === 'issueSummary' || (TEXT_KEYS.has(k) && typeof x !== 'number')) {
          assert.fail(`${where}: text field "${p}.${k}"`);
        }
        walk(x, `${p}.${k}`);
      }
    }
    return undefined;
  })(obj, where);
}

const leakyIssue = {
  id: '10001',
  key: 'TEST-1',
  fields: {
    summary: `Customer list ${FAKE_RRN}`,
    description: `Contact ${FAKE_EMAIL}`,
    comment: { comments: [{ body: FAKE_RRN }] },
  },
};
const att = { id: 20001, filename: 'list.xlsx', mimeType: 'application/vnd.ms-excel', size: 1234, created: '2026-12-01T00:00:00.000Z' };
const fileSummary = {
  status: 'findings',
  totalFindings: 2,
  bySeverity: { high: 1, medium: 0, low: 1 },
  byPattern: { 'kr-rrn': { name: '주민등록번호', count: 1 }, 'common-email': { name: '이메일', count: 1 } },
  scannedAt: '2026-12-01T00:01:00.000Z',
};

describe('Rovo action responses carry no source text (decision 37)', () => {
  it('get-project-attachments rows have the issue key, never the issue summary', () => {
    const row = attachmentListItem(leakyIssue, att, fileSummary, true);
    assert.strictEqual(row.issueKey, 'TEST-1');
    assert.strictEqual(row.attachmentId, '20001');
    assert.strictEqual(row.totalFindings, 2);
    assert.ok(!('issueSummary' in row));
    assertNoText(row, 'attachmentListItem');
    // 끈 대상·예외·미검사도 같다
    assertNoText(attachmentListItem(leakyIssue, att, { ...fileSummary, exception: { type: 'false_positive', reason: FAKE_RRN } }, true), 'excepted row');
    assertNoText(attachmentListItem(leakyIssue, att, fileSummary, false), 'target off row');
    assertNoText(attachmentListItem(leakyIssue, att, null, true), 'unscanned row');
  });

  it('check-text-for-pii drops findings (masked values, offsets)', () => {
    const view = checkTextResult({
      totalFindings: 1,
      bySeverity: { high: 1 },
      byPattern: { 'kr-rrn': { name: '주민등록번호', count: 1 } },
      findings: [{ patternId: 'kr-rrn', severity: 'high', masked: FAKE_MASKED, value: FAKE_RRN, start: 3, end: 17 }],
    });
    assert.strictEqual(view.totalFindings, 1);
    assertNoText(view, 'checkTextResult');
  });

  it('get-exceptions rows keep no reason for non-admins and no issue text', () => {
    const list = [{ issueKey: 'TEST-1', target: 'attachment', attachmentId: '20001', fileName: 'list.xlsx', type: 'accepted_risk', reason: FAKE_RRN, by: 'acc-1', at: '2026-12-01T00:00:00.000Z', total: 2, summary: FAKE_RRN }];
    assertNoText(exceptionsView(list, { includeReason: false }), 'exceptionsView');
    const admin = exceptionsView(list, { includeReason: true, reasonHasPii: (r) => r.includes(FAKE_RRN) });
    assert.strictEqual(admin.exceptions[0].reasonWithheld, 'contains_personal_data');
    assertNoText(admin, 'exceptionsView admin');
  });

  it('get-audit-summary and issue text summary are counts only', () => {
    assertNoText(auditSummaryView([{ kind: 'scan', result: 'findings', total: 1, high: 1, issueKey: 'TEST-1', summary: FAKE_RRN }]), 'auditSummaryView');
    assertNoText(summarizeIssueText([{ status: 'findings', totalFindings: 1, sources: { summary: { status: 'findings', totalFindings: 1 } } }], { comments: true, summary: true, description: true, attachments: true }), 'summarizeIssueText');
  });

  it('agent.js never requests or returns issue summary, description or comment text', () => {
    const src = fs.readFileSync(path.join(__dirname, '..', 'src', 'agent.js'), 'utf8');
    // 검색에서 요청하는 필드는 attachment뿐
    for (const m of src.matchAll(/searchIssuesWithAttachments\(projectKey,\s*'([^']*)'/g)) {
      assert.deepStrictEqual(m[1].split(','), ['attachment'], `search fields: ${m[1]}`);
    }
    assert.doesNotMatch(src, /issueSummary/);
    assert.doesNotMatch(src, /fields\?*\.(summary|description|comment)\b/);
    assert.doesNotMatch(src, /\.body\b/);
    // 단일 이슈 조회도 attachment 필드만
    for (const m of src.matchAll(/\?fields=([a-z,]+)/g)) assert.strictEqual(m[1], 'attachment');
  });
});
