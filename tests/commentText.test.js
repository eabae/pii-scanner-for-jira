const { describe, it } = require('node:test');
const assert = require('node:assert');
const {
  commentLanguage, patternName, jqlTypeValue, startsWithAppMarker, PATTERN_NAMES, APP_COMMENT_MARKERS, DEFAULT_COMMENT_LANGUAGE,
} = require('../src/commentText');
const { scanText, formatComment } = require('../src/engine/scanner');
const { formatDiffCommentLine, buildDiff } = require('../src/reuploadDiff');
const { toSourceResult, buildTextResult, isAppAuthoredComment, textJobFromEvent } = require('../src/issueText');
const { aggregate } = require('../src/attachmentActions');
const { listPatterns } = require('../src/patterns');
const en = require('../static/main/src/en.json');
const ko = require('../static/main/src/ko.json');

// 가상 데이터 (실존 인물 아님). 주민등록번호는 체크섬이 맞는 테스트 값.
const RRN = '900101-1234568';
const EMAIL = 'test@example.com';
const CARD = '4111-1111-1111-1111';
const AT = '2026-12-07T00:00:00.000Z';
const scan = (text) => scanText(text, { activePacks: ['kr-pipa'] });
const p = (...content) => ({ type: 'paragraph', content });
const txt = (text) => ({ type: 'text', text });
const doc = (...content) => ({ type: 'doc', version: 1, content });

describe('comment language setting', () => {
  it('defaults to English when missing or unknown (existing installs)', () => {
    assert.strictEqual(DEFAULT_COMMENT_LANGUAGE, 'en');
    assert.strictEqual(commentLanguage(undefined), 'en');
    assert.strictEqual(commentLanguage(null), 'en');
    assert.strictEqual(commentLanguage('fr'), 'en');
    assert.strictEqual(commentLanguage('ko'), 'ko');
  });
});

describe('pattern display names by id', () => {
  it('match the UI strings (en.json / ko.json patterns)', () => {
    assert.deepStrictEqual(PATTERN_NAMES.en, en.patterns);
    assert.deepStrictEqual(PATTERN_NAMES.ko, ko.patterns);
  });

  it('cover every built-in pattern', () => {
    for (const pt of listPatterns()) {
      assert.ok(PATTERN_NAMES.en[pt.id], `missing en name for ${pt.id}`);
      assert.ok(PATTERN_NAMES.ko[pt.id], `missing ko name for ${pt.id}`);
    }
  });

  it('falls back to the stored name for custom rules', () => {
    assert.strictEqual(patternName('kr-rrn', '주민등록번호', 'en'), 'Resident registration no. (KR)');
    assert.strictEqual(patternName('kr-rrn', 'x', 'ko'), '주민등록번호');
    assert.strictEqual(patternName('custom-1-abc', 'Employee ID', 'en'), 'Employee ID');
  });
});

describe('attachment findings comment', () => {
  const result = scan(`mail ${EMAIL}, other ${EMAIL.replace('test', 'qa')}, card ${CARD}`);

  it('is English by default', () => {
    assert.strictEqual(formatComment(result, 'customers.csv'), [
      '[PII detected] Possible personal data was found in attachment `customers.csv`.',
      'Email address 2, Credit card number 1 (values are not shown)',
      'Review the file and delete or replace it if needed.',
    ].join('\n'));
  });

  it('is Korean when set', () => {
    assert.strictEqual(formatComment(result, 'customers.csv', 'ko'), [
      '[개인정보 탐지] 첨부파일 `customers.csv`에서 개인정보로 의심되는 항목이 발견되었습니다.',
      '이메일 2건, 신용카드번호 1건 (원문은 표시하지 않습니다)',
      '확인 후 필요하면 파일을 삭제하거나 교체해 주세요.',
    ].join('\n'));
  });

  it('never contains values or masked values', () => {
    for (const lang of ['en', 'ko']) {
      const msg = formatComment(result, 'a.txt', lang);
      assert.ok(!msg.includes(EMAIL) && !msg.includes(CARD));
      for (const f of result.findings) assert.ok(!msg.includes(f.masked));
    }
  });
});

describe('re-upload comparison line', () => {
  const prev = { attachmentId: '105', counts: { 'common-email': 1 }, names: { 'common-email': '이메일' } };
  const next = { fileName: 'reupload-test.txt', status: 'findings', totalFindings: 3, byPattern: { 'common-email': { name: '이메일', count: 3 } } };
  const diff = buildDiff(prev, next);

  it('is English by default, with English pattern names', () => {
    assert.strictEqual(formatDiffCommentLine('reupload-test.txt', diff),
      'New version of reupload-test.txt (vs. previous file with the same name): Email address +2');
    assert.strictEqual(formatDiffCommentLine('reupload-test.txt', { ...diff, changes: [], unchanged: true }),
      'New version of reupload-test.txt (vs. previous file with the same name): no change');
  });

  it('uses Korean pattern names by id in Korean', () => {
    assert.strictEqual(formatDiffCommentLine('reupload-test.txt', diff, 'ko'),
      'reupload-test.txt 새 버전(같은 이름의 직전 파일 대비): 이메일 +2');
  });
});

describe('recognizing our own comments after the wording change', () => {
  const lines = (msg) => doc(...msg.split('\n').map((l) => p(txt(l))));
  const en1 = formatComment(scan(`RRN ${RRN}`), 'a.txt', 'en');
  const ko1 = formatComment(scan(`RRN ${RRN}`), 'a.txt', 'ko');

  it('both markers are recognized', () => {
    assert.ok(startsWithAppMarker(en1));
    assert.ok(startsWithAppMarker(ko1));
    assert.deepStrictEqual(APP_COMMENT_MARKERS, ['[PII detected]', '[개인정보 탐지]']);
  });

  it('app account type alone is enough, whatever the language', () => {
    const c = { id: '1', author: { accountId: 'x', accountType: 'app' }, body: lines('anything') };
    assert.strictEqual(isAppAuthoredComment(c), true);
  });

  it('falls back to the English or Korean marker when the account type is missing', () => {
    for (const msg of [en1, ko1]) {
      const event = { eventType: 'avi:jira:commented:issue', issue: { id: '1' }, comment: { id: '9', author: { accountId: 'x' }, body: lines(msg) } };
      assert.strictEqual(textJobFromEvent(event), null);
    }
  });

  it('still scans people who quote the English marker', () => {
    const c = { id: '2', author: { accountId: 'u1', accountType: 'atlassian' }, body: lines(en1) };
    assert.strictEqual(isAppAuthoredComment(c), false);
  });
});

describe('JQL piiType values', () => {
  it('uses pattern ids for built-in patterns and rule names for custom rules', () => {
    assert.strictEqual(jqlTypeValue('kr-rrn', '주민등록번호'), 'kr-rrn');
    assert.strictEqual(jqlTypeValue('custom-1-abc', 'Employee ID'), 'Employee ID');
  });

  it('aggregate types are language-independent ids', () => {
    const file = {
      fileName: 'a.txt', status: 'findings', totalFindings: 3, bySeverity: { high: 1, medium: 0, low: 2 },
      byPattern: { 'kr-rrn': { name: '주민등록번호', count: 1 }, 'common-email': { name: '이메일', count: 1 }, 'custom-1-abc': { name: 'Employee ID', count: 1 } },
    };
    assert.deepStrictEqual(aggregate({ 1: file }).types.sort(), ['Employee ID', 'common-email', 'kr-rrn']);
  });
});
