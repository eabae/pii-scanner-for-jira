const { describe, it, before } = require('node:test');
const assert = require('node:assert');
const {
  ENGINE_VERSION, policyFingerprint, fingerprintInput, isFingerprint, isStale, resultFingerprint, policyChanged, normalizePolicyState,
} = require('../src/policyFingerprint');
const { buildReport, statusSummary, pickUnscanned, coverageSummary } = require('../src/report');
const { buildMultiReport } = require('../src/multiReport');
const { buildTextResult, toSourceResult, textSummaryForAggregate } = require('../src/issueText');
const { aggregate } = require('../src/attachmentActions');

// 검사 기준 지문 (결정 36). 가짜 값만 쓴다(실존 인물·번호 아님). 지문·보고서·CSV 어디에도 나오면 안 된다.
const RRN = '900101-1234567';
const MASKED = '900101-*******';
const SECRET_KEYWORD = '홍길동';
const ALL_ON = { comments: true, summary: true, description: true, attachments: true };
const NOW = Date.parse('2026-12-15T00:00:00Z');
const PERIOD = { from: Date.parse('2026-11-15T00:00:00Z'), to: NOW };

const BASE_SETTINGS = {
  activePacks: ['kr-pipa', 'eu-gdpr'],
  disabledPatterns: ['kr-phone', 'email'],
  enabledPatterns: [],
  commentOnFindings: true,
  commentLanguage: 'ko',
  scanTargets: ALL_ON,
};
const RULES = [
  { id: 'custom-1', name: '사내 키워드', type: 'keyword', pattern: SECRET_KEYWORD, severity: 'high', enabled: true },
  { id: 'custom-2', name: '사번', type: 'regex', pattern: 'EMP-[0-9]{6}', severity: 'medium', enabled: true },
];

let view;
let fmt;
before(async () => {
  view = await import('../static/main/src/policyView.mjs');
  fmt = await import('../static/main/src/reportFormat.mjs');
});

describe('policyFingerprint — 결정성·정렬 무관', () => {
  it('같은 설정이면 같은 12자리 16진수', () => {
    const a = policyFingerprint(BASE_SETTINGS, RULES);
    assert.ok(isFingerprint(a));
    assert.strictEqual(a, policyFingerprint({ ...BASE_SETTINGS }, RULES.map((r) => ({ ...r }))));
  });

  it('팩·패턴·룰 순서와 중복은 지문을 바꾸지 않는다', () => {
    const a = policyFingerprint(BASE_SETTINGS, RULES);
    const b = policyFingerprint(
      { ...BASE_SETTINGS, activePacks: ['eu-gdpr', 'kr-pipa', 'kr-pipa'], disabledPatterns: ['email', 'kr-phone'] },
      [...RULES].reverse(),
    );
    assert.strictEqual(a, b);
  });

  it('룰 ID·생성 시각은 지문에 넣지 않는다(내용이 같으면 같은 기준)', () => {
    const a = policyFingerprint(BASE_SETTINGS, RULES);
    const b = policyFingerprint(BASE_SETTINGS, RULES.map((r, i) => ({ ...r, id: `custom-x${i}`, createdAt: '2026-12-01' })));
    assert.strictEqual(a, b);
  });
});

describe('policyFingerprint — 설정 변화 감지', () => {
  const base = policyFingerprint(BASE_SETTINGS, RULES);
  const cases = {
    '규정 팩 추가': [{ ...BASE_SETTINGS, activePacks: [...BASE_SETTINGS.activePacks, 'jp-appi'] }, RULES],
    '패턴 끄기': [{ ...BASE_SETTINGS, disabledPatterns: ['kr-phone'] }, RULES],
    '기본 꺼짐 패턴 켜기': [{ ...BASE_SETTINGS, enabledPatterns: ['jp-corporate-number'] }, RULES],
    '룰 패턴 변경': [BASE_SETTINGS, [RULES[0], { ...RULES[1], pattern: 'EMP-[0-9]{7}' }]],
    '룰 이름 변경': [BASE_SETTINGS, [RULES[0], { ...RULES[1], name: '직원번호' }]],
    '룰 위험도 변경': [BASE_SETTINGS, [RULES[0], { ...RULES[1], severity: 'low' }]],
    '룰 끄기': [BASE_SETTINGS, [RULES[0], { ...RULES[1], enabled: false }]],
    '룰 삭제': [BASE_SETTINGS, [RULES[0]]],
  };
  for (const [name, [s, r]] of Object.entries(cases)) {
    it(`${name} → 지문이 바뀐다`, () => {
      const fp = policyFingerprint(s, r);
      assert.notStrictEqual(fp, base);
      assert.strictEqual(policyChanged(base, fp), true);
    });
  }

  it('엔진 버전이 입력에 들어간다', () => {
    assert.strictEqual(fingerprintInput(BASE_SETTINGS, RULES).engine, ENGINE_VERSION);
  });
});

describe('policyFingerprint — 탐지와 무관한 설정은 무시', () => {
  const base = policyFingerprint(BASE_SETTINGS, RULES);
  it('검사 대상 스위치·알림·댓글 언어·저장 시각은 지문을 바꾸지 않는다', () => {
    const s = {
      ...BASE_SETTINGS,
      scanTargets: { comments: false, summary: true, description: false, attachments: false },
      textSources: { summary: true, description: false, comments: false },
      commentOnFindings: false,
      commentLanguage: 'en',
      updatedAt: '2026-12-15T01:02:03.000Z',
    };
    assert.strictEqual(policyFingerprint(s, RULES), base);
    assert.strictEqual(policyChanged(base, policyFingerprint(s, RULES)), false);
  });

  it('끈 룰의 내용이 바뀌어도 지문은 같다(탐지에 쓰지 않음)', () => {
    const off = [RULES[0], { ...RULES[1], enabled: false }];
    const offEdited = [RULES[0], { ...RULES[1], enabled: false, pattern: 'X-[0-9]+' }];
    assert.strictEqual(policyFingerprint(BASE_SETTINGS, off), policyFingerprint(BASE_SETTINGS, offEdited));
  });
});

describe('policyFingerprint — 값 미포함', () => {
  it('지문에는 룰 내용·키워드가 드러나지 않는다', () => {
    const fp = policyFingerprint(BASE_SETTINGS, RULES);
    assert.ok(/^[0-9a-f]{12}$/.test(fp));
    for (const secret of [SECRET_KEYWORD, 'EMP-', '사번', 'kr-pipa']) assert.ok(!fp.includes(secret));
  });
});

describe('isStale — 판정과 지문 없는 결과', () => {
  const OLD = 'aaaaaaaaaaaa';
  const CUR = 'bbbbbbbbbbbb';

  it('저장 지문 ≠ 현재 지문이면 이전 기준', () => {
    assert.strictEqual(isStale({ status: 'findings', policy: OLD }, { current: CUR, baseline: CUR }), true);
    assert.strictEqual(isStale({ status: 'clean', policy: CUR }, { current: CUR, baseline: OLD }), false);
  });

  it('지문 없는 결과는 기준선으로 본다: 첫 배포(기준선 = 현재)는 현재 기준', () => {
    assert.strictEqual(isStale({ status: 'findings' }, { current: CUR, baseline: CUR }), false);
    assert.strictEqual(isStale({ status: 'clean' }, { current: CUR }), false); // 기준선이 아직 없으면 현재로
    assert.strictEqual(resultFingerprint({ status: 'clean' }, { current: CUR, baseline: OLD }), OLD);
  });

  it('기준이 바뀐 뒤에는 지문 없는 결과도 이전 기준', () => {
    assert.strictEqual(isStale({ status: 'clean' }, { current: CUR, baseline: OLD }), true);
  });

  it('오류·검사 불가·미검사·예외·꺼짐은 이전 기준으로 보지 않는다', () => {
    for (const status of ['error', 'unscannable', 'unscanned', 'excepted', 'off', undefined]) {
      assert.strictEqual(isStale({ status, policy: OLD }, { current: CUR, baseline: CUR }), false, String(status));
    }
  });

  it('현재 지문을 모르거나 잘못된 값이면 경고하지 않는다', () => {
    assert.strictEqual(isStale({ status: 'clean', policy: OLD }, null), false);
    assert.strictEqual(isStale({ status: 'clean', policy: OLD }, { current: 'not-a-hash' }), false);
    assert.deepStrictEqual(normalizePolicyState({ current: CUR, baseline: 'x' }), { current: CUR, baseline: CUR });
  });

  it('화면 판정(policyView)도 같은 규칙', () => {
    const state = { current: CUR, baseline: OLD };
    for (const r of [{ status: 'findings', policy: OLD }, { status: 'clean' }, { status: 'clean', policy: CUR }, { status: 'error', policy: OLD }]) {
      assert.strictEqual(view.isStaleResult(r, state), isStale(r, state), JSON.stringify(r));
    }
    assert.strictEqual(view.isStaleResult({ status: 'clean' }, { current: CUR, baseline: CUR }), false);
    assert.strictEqual(view.isStaleResult({ status: 'clean', policy: OLD }, null), false);
  });
});

describe('저장 위치에 지문 포함 (값 없음)', () => {
  const FP = policyFingerprint(BASE_SETTINGS, RULES);
  const scan = (n) => ({
    totalFindings: n, bySeverity: { high: n, medium: 0, low: 0 },
    byPattern: n ? { 'kr-rrn': { name: 'RRN', count: n } } : {},
    findings: n ? [{ patternId: 'kr-rrn', value: RRN, masked: MASKED }] : [],
  });

  it('본문 결과(pii-scan-text)와 집계 요약에 지문이 들어가고 값은 없다', () => {
    const at = '2026-12-15T00:00:00.000Z';
    const result = buildTextResult({
      summary: toSourceResult(scan(1), at), description: toSourceResult(scan(0), at), comments: [], enabled: ['summary', 'description'], policy: FP,
    });
    assert.strictEqual(result.policy, FP);
    const agg = textSummaryForAggregate(result, ALL_ON);
    assert.strictEqual(agg.policy, FP);
    const json = JSON.stringify([result, agg]);
    assert.ok(!json.includes(RRN) && !json.includes(MASKED));
  });

  it('오류 결과·잘못된 지문은 저장하지 않는다, 이전 결과는 null', () => {
    assert.strictEqual(buildTextResult({ error: 'issue_read_failed (500)', policy: FP }).policy, undefined);
    assert.strictEqual(buildTextResult({ summary: toSourceResult(scan(0), 'x'), enabled: ['summary'], policy: 'bad' }).policy, undefined);
    assert.strictEqual(textSummaryForAggregate({ status: 'clean', total: 0 }, ALL_ON).policy, null);
  });

  it('파일 요약의 지문은 이슈 집계(pii-scan.files)에 그대로 남는다', () => {
    const agg = aggregate({ 1: { fileName: 'a.pdf', status: 'clean', totalFindings: 0, policy: FP } }, null, ALL_ON);
    assert.strictEqual(agg.files['1'].policy, FP);
  });
});

// ─── 보고서·CSV·여러 프로젝트 ───
const OLD = 'aaaaaaaaaaaa';
const CUR = 'bbbbbbbbbbbb';
const POLICY = { current: CUR, baseline: OLD };

/**
 * 첨부: 현재 기준 깨끗 1, 이전 기준 탐지 1(지문 OLD), 지문 없는 깨끗 1(기준선 OLD → 이전 기준), 미검사 1, 오류(OLD) 1, 예외(OLD) 1
 * 본문: 현재 기준 1, 지문 없음 1(이전 기준), 미검사 1
 */
function issues() {
  return [
    {
      id: '100', key: 'HR-1',
      attachments: [{ id: '1', filename: 'a.pdf' }, { id: '2', filename: 'b.xlsx' }, { id: '3', filename: 'c.csv' }, { id: '4', filename: 'd.pdf' }],
      scan: {
        files: {
          1: { fileName: 'a.pdf', status: 'clean', totalFindings: 0, policy: CUR },
          2: { fileName: 'b.xlsx', status: 'findings', totalFindings: 2, bySeverity: { high: 2 }, byPattern: { 'kr-rrn': { name: 'RRN', count: 2 } }, policy: OLD },
          3: { fileName: 'c.csv', status: 'clean', totalFindings: 0 },
        },
        text: { status: 'clean', total: 0, policy: CUR },
      },
    },
    {
      id: '200', key: 'HR-2',
      attachments: [{ id: '5', filename: 'e.pdf' }, { id: '6', filename: 'f.pdf' }],
      scan: {
        files: {
          5: { fileName: 'e.pdf', status: 'error', error: 'download_failed (500)', policy: OLD },
          6: { fileName: 'f.pdf', status: 'findings', totalFindings: 1, policy: OLD, exception: { type: 'false_positive', reason: '테스트', total: 1 } },
        },
        text: { status: 'findings', total: 1, bySeverity: { high: 1 }, byPattern: { 'kr-rrn': { name: 'RRN', count: 1 } } },
      },
    },
    { id: '300', key: 'HR-3', attachments: [], scan: null },
  ];
}

describe('보고서 — 이전 기준 건수', () => {
  it('statusSummary: 상태별 건수는 그대로, 이전 기준은 따로 센다', () => {
    const { status } = statusSummary(issues(), { scanTargets: ALL_ON, supportedExtensions: ['.pdf', '.xlsx', '.csv'], policy: POLICY });
    assert.strictEqual(status.files.byStatus.clean, 2);
    assert.strictEqual(status.files.byStatus.findings, 1);
    assert.strictEqual(status.files.byStatus.unscanned, 1);
    assert.strictEqual(status.files.stale, 2); // b.xlsx(OLD), c.csv(지문 없음 → 기준선 OLD)
    assert.strictEqual(status.text.stale, 1); // HR-2(지문 없음)
    assert.strictEqual(status.stale, 3);
    assert.strictEqual(status.unscanned, 2);
  });

  it('지문 정보가 없으면 이전 기준 0 (기존 동작)', () => {
    const { status } = statusSummary(issues(), { scanTargets: ALL_ON });
    assert.strictEqual(status.stale, 0);
  });

  it('첫 배포(기준선 = 현재): 지문 없는 결과는 이전 기준이 아니다', () => {
    const { status } = statusSummary(issues(), { scanTargets: ALL_ON, policy: { current: CUR, baseline: CUR } });
    assert.strictEqual(status.files.stale, 1); // 지문 OLD가 붙은 b.xlsx만
    assert.strictEqual(status.text.stale, 0);
  });

  it('coverage: 미완료에 이전 기준 포함, 비율은 그대로', () => {
    const r = buildReport({ projectKey: 'HR', period: PERIOD, settings: BASE_SETTINGS, rules: RULES, issues: issues(), events: [], supportedExtensions: ['.pdf', '.xlsx', '.csv'], policyState: POLICY, now: NOW });
    const without = buildReport({ projectKey: 'HR', period: PERIOD, settings: BASE_SETTINGS, rules: RULES, issues: issues(), events: [], supportedExtensions: ['.pdf', '.xlsx', '.csv'], now: NOW });
    assert.strictEqual(r.coverage.pct, without.coverage.pct);
    assert.strictEqual(r.coverage.staleFiles, 2);
    assert.strictEqual(r.coverage.staleText, 1);
    assert.strictEqual(r.coverage.incomplete, true);
    assert.strictEqual(r.policy.fingerprint, CUR);
    const onlyStale = coverageSummary({ files: { total: 1, byStatus: { clean: 1 }, stale: 1 }, text: { issues: 0, byStatus: {} } });
    assert.strictEqual(onlyStale.incomplete, true);
    assert.deepStrictEqual(fmt.coverageNotice(onlyStale), { pct: '100%', files: 0, text: 0, staleFiles: 1, staleText: 0, unscanned: 0, stale: 1 });
  });

  it('CSV: 이전 기준 건수·지문 필드, 값·룰 내용 없음', () => {
    const r = buildReport({ projectKey: 'HR', period: PERIOD, settings: BASE_SETTINGS, rules: RULES, issues: issues(), events: [], supportedExtensions: ['.pdf', '.xlsx', '.csv'], policyState: POLICY, now: NOW });
    const csv = fmt.reportToCsv(r);
    assert.ok(csv.includes('staleFiles,2'));
    assert.ok(csv.includes('staleText,1'));
    assert.ok(csv.includes('staleTotal,3'));
    assert.ok(csv.includes(`fingerprint,${CUR}`));
    for (const secret of [RRN, MASKED, SECRET_KEYWORD, 'EMP-[0-9]']) assert.ok(!csv.includes(secret), secret);
  });

  it('여러 프로젝트: 프로젝트별·합계 이전 기준, CSV 열', () => {
    const mk = (key) => buildReport({ projectKey: key, period: PERIOD, settings: BASE_SETTINGS, rules: RULES, issues: issues(), events: [], supportedExtensions: ['.pdf', '.xlsx', '.csv'], policyState: POLICY, now: NOW });
    const multi = buildMultiReport({ reports: [mk('HR'), mk('FIN')], period: PERIOD, requested: 2, now: NOW });
    assert.strictEqual(multi.projects[0].stale, 3);
    assert.strictEqual(multi.totals.stale, 6);
    assert.strictEqual(multi.totals.coverage.staleFiles, 4);
    const idx = fmt.MULTI_PROJECT_COLUMNS.indexOf('stale');
    assert.ok(idx > 0);
    assert.strictEqual(fmt.multiProjectCells(multi.projects[0])[idx], 3);
    const csv = fmt.multiReportToCsv(multi);
    assert.ok(csv.includes('stale,6'));
    assert.ok(!csv.includes(RRN) && !csv.includes(SECRET_KEYWORD));
  });
});

describe('다시 검사 대상 — 미검사 먼저, 이전 기준 포함', () => {
  it('pickUnscanned: 미검사 → 이전 기준 순서, 오류·예외 제외', () => {
    const p = pickUnscanned(issues(), { scanTargets: ALL_ON, supportedExtensions: ['.pdf', '.xlsx', '.csv'], policy: POLICY });
    assert.deepStrictEqual(p.files.map((f) => f.attachmentId), ['4', '2', '3']);
    assert.deepStrictEqual(p.textIssueIds, ['300', '200']);
    assert.deepStrictEqual(p.found, { files: 3, text: 2 });
    assert.deepStrictEqual(p.stale, { files: 2, text: 1 });
  });

  it('상한은 미검사부터 채운다', () => {
    const p = pickUnscanned(issues(), { scanTargets: ALL_ON, policy: POLICY, maxFiles: 1, maxText: 1 });
    assert.deepStrictEqual(p.files.map((f) => f.attachmentId), ['4']);
    assert.deepStrictEqual(p.textIssueIds, ['300']);
    assert.deepStrictEqual(p.truncated, { files: true, text: true });
  });

  it('지문 정보가 없으면 미검사만 (기존 동작)', () => {
    const p = pickUnscanned(issues(), { scanTargets: ALL_ON });
    assert.deepStrictEqual(p.files.map((f) => f.attachmentId), ['4']);
    assert.deepStrictEqual(p.stale, { files: 0, text: 0 });
  });

  it('대상이 꺼진 쪽은 이전 기준이어도 넣지 않는다', () => {
    const p = pickUnscanned(issues(), { scanTargets: { ...ALL_ON, attachments: false }, policy: POLICY });
    assert.strictEqual(p.files.length, 0);
  });
});

describe('설정 저장 안내 (policyView.policyNotice)', () => {
  it('지문이 바뀌면 추정 건수, 모르면 일부', () => {
    assert.strictEqual(view.policyNotice({ ok: true }), null);
    assert.deepStrictEqual(view.policyNotice({ policyChanged: true, staleEstimate: 12 }), { key: 'settings.policy.changed', count: 12 });
    assert.deepStrictEqual(view.policyNotice({ policyChanged: true, staleEstimate: null }), { key: 'settings.policy.changedUnknown' });
  });
});
