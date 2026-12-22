const { describe, it } = require('node:test');
const assert = require('node:assert');
const {
  buildScanEvent,
  buildAttachmentEvent,
  buildSettingsEvent,
  eventKey,
  toErrorCode,
  retentionCutoff,
  retentionDays,
  isExpired,
  canViewProjectAudit,
  normalizeQuery,
  APP_ACTOR,
  SETTINGS_PARTITION,
  DEFAULT_RETENTION_DAYS,
} = require('../src/auditEvent');

const NOW = Date.parse('2026-12-02T00:00:00Z');
const DAY = 24 * 60 * 60 * 1000;

// 실제 스캔 결과처럼 탐지 값(raw, masked)이 섞인 입력 — 이벤트에 하나도 남으면 안 된다
const RRN = '900101-1234567';
const EMAIL = 'hong.gildong@example.com';
const leakySummary = {
  fileName: 'report.xlsx',
  status: 'findings',
  scannedAt: '2026-12-01T10:00:00Z',
  totalFindings: 3,
  bySeverity: { high: 2, medium: 0, low: 1, extra: RRN },
  byPattern: {
    'kr-rrn': { name: '주민등록번호', count: 2, samples: [RRN], masked: ['90****-*******'] },
    'common-email': { name: 'Email', count: 1, value: EMAIL },
  },
  findings: [{ patternId: 'kr-rrn', value: RRN, masked: '90****-*******' }, { patternId: 'common-email', value: EMAIL, masked: 'h***@e***.com' }],
  scanResult: { findings: [{ value: RRN }] },
  warning: 'image_pages:1/4',
};

describe('buildScanEvent — no detected values', () => {
  const ev = buildScanEvent({
    summary: leakySummary,
    projectKey: 'HR',
    issueKey: 'HR-12',
    issueId: '10012',
    attachmentId: '20001',
    fileName: 'report.xlsx',
    actor: '557058:abcd-ef01',
    trigger: 'bulk',
    now: NOW,
  });
  const json = JSON.stringify(ev);

  it('does not contain raw or masked values', () => {
    for (const bad of [RRN, EMAIL, '90****', 'h***@', 'masked', 'samples', 'findings":[', 'scanResult', 'value']) {
      assert.ok(!json.includes(bad), `event leaked ${bad}: ${json}`);
    }
  });

  it('keeps counts per pattern and severity', () => {
    assert.deepStrictEqual(ev.patterns, [
      { id: 'kr-rrn', name: '주민등록번호', count: 2 },
      { id: 'common-email', name: 'Email', count: 1 },
    ]);
    assert.strictEqual(ev.total, 3);
    assert.deepStrictEqual([ev.high, ev.medium, ev.low], [2, 0, 1]);
  });

  it('records identity, trigger, actor and partial flag', () => {
    assert.strictEqual(ev.kind, 'scan');
    assert.strictEqual(ev.projectKey, 'HR');
    assert.strictEqual(ev.issueKey, 'HR-12');
    assert.strictEqual(ev.attachmentId, '20001');
    assert.strictEqual(ev.trigger, 'bulk');
    assert.strictEqual(ev.actor, '557058:abcd-ef01');
    assert.strictEqual(ev.result, 'findings');
    assert.strictEqual(ev.partial, true);
    assert.strictEqual(ev.timestamp, NOW);
    assert.strictEqual(ev.at, '2026-12-02T00:00:00.000Z');
  });

  it('only has whitelisted keys', () => {
    assert.deepStrictEqual(Object.keys(ev).sort(), [
      'actor', 'at', 'attachmentId', 'commentId', 'diff', 'errorCode', 'fileName', 'high', 'issueId', 'issueKey', 'kind', 'low',
      'medium', 'partial', 'patterns', 'projectKey', 'result', 'source', 'timestamp', 'total', 'trigger', 'v', 'warning',
    ]);
  });
});

describe('buildScanEvent — other outcomes', () => {
  it('auto scan without actor becomes app/auto', () => {
    const ev = buildScanEvent({ summary: { status: 'clean' }, projectKey: 'HR', attachmentId: '1', trigger: 'auto', now: NOW });
    assert.strictEqual(ev.actor, APP_ACTOR);
    assert.strictEqual(ev.result, 'clean');
    assert.strictEqual(ev.total, 0);
    assert.deepStrictEqual(ev.patterns, []);
  });

  it('error keeps only a code, never the exception message', () => {
    const ev = buildScanEvent({
      summary: { status: 'error', error: `Unexpected token in "${RRN}" at line 3` },
      projectKey: 'HR', attachmentId: '1', trigger: 'retry', now: NOW,
    });
    assert.strictEqual(ev.result, 'error');
    assert.strictEqual(ev.errorCode, 'exception');
    assert.ok(!JSON.stringify(ev).includes(RRN));
  });

  it('unscannable keeps the parser code', () => {
    const ev = buildScanEvent({ summary: { status: 'unscannable', error: 'no_text_layer' }, projectKey: 'HR', attachmentId: '1', now: NOW });
    assert.strictEqual(ev.errorCode, 'no_text_layer');
  });

  it('unknown trigger/status and invalid ids are normalised', () => {
    const ev = buildScanEvent({
      summary: { status: 'weird' }, projectKey: 'hr" OR 1=1', issueKey: 'x', attachmentId: '../1', actor: 'a b', trigger: 'hack', now: NOW,
    });
    assert.strictEqual(ev.result, 'error');
    assert.strictEqual(ev.trigger, 'manual');
    assert.strictEqual(ev.projectKey, null);
    assert.strictEqual(ev.issueKey, null);
    assert.strictEqual(ev.attachmentId, null);
    assert.strictEqual(ev.actor, APP_ACTOR);
  });
});

describe('toErrorCode', () => {
  it('extracts code and http status', () => {
    assert.strictEqual(toErrorCode('download_failed (403)'), 'download_failed:403');
    assert.strictEqual(toErrorCode('encrypted'), 'encrypted');
    assert.strictEqual(toErrorCode('archive_limit'), 'archive_limit');
    assert.strictEqual(toErrorCode('property_write_failed (500)'), 'property_write_failed:500');
    assert.strictEqual(toErrorCode('Cannot read properties of undefined'), 'exception');
    assert.strictEqual(toErrorCode(null), null);
  });
});

describe('buildAttachmentEvent (for the delete feature)', () => {
  it('records a deleted event without values', () => {
    const ev = buildAttachmentEvent({ action: 'deleted', projectKey: 'HR', issueKey: 'HR-1', attachmentId: '5', fileName: 'a.pdf', actor: 'acc-1', now: NOW });
    assert.strictEqual(ev.kind, 'attachment');
    assert.strictEqual(ev.result, 'deleted');
    assert.strictEqual(ev.trigger, 'delete');
    assert.strictEqual(ev.total, 0);
  });
  it('rejects unknown actions', () => {
    assert.throws(() => buildAttachmentEvent({ action: 'renamed', projectKey: 'HR' }));
  });
});

describe('buildSettingsEvent', () => {
  it('rule events never contain the pattern', () => {
    const ev = buildSettingsEvent({
      action: 'rule.add', actor: 'acc-1', now: NOW,
      details: { ruleId: 'custom-1-abc', ruleName: 'Employee name', ruleType: 'keyword', severity: 'high', pattern: '홍길동', regex: '.*' },
    });
    const json = JSON.stringify(ev);
    assert.ok(!json.includes('홍길동'));
    assert.ok(!json.includes('pattern'));
    assert.strictEqual(ev.projectKey, SETTINGS_PARTITION);
    assert.deepStrictEqual(ev.details, { ruleId: 'custom-1-abc', ruleName: 'Employee name', ruleType: 'keyword', severity: 'high' });
  });
  it('settings.update keeps ids and flag only', () => {
    const ev = buildSettingsEvent({
      action: 'settings.update', actor: 'acc-1', now: NOW,
      details: { activePacks: ['kr-pipa', 'bad id!'], disabledPatterns: ['kr-rrn'], commentOnFindings: false, secret: 'x' },
    });
    assert.deepStrictEqual(ev.details, {
      activePacks: ['kr-pipa'], disabledPatterns: ['kr-rrn'], commentOnFindings: false, commentLanguage: 'en',
      textSources: { summary: true, description: true, comments: true },
      scanTargets: { comments: true, summary: true, description: true, attachments: true },
      fileActionGroups: [],
    });
  });
  it('rejects unknown actions', () => {
    assert.throws(() => buildSettingsEvent({ action: 'drop' }));
  });
});

describe('eventKey', () => {
  it('is sortable by time and uses allowed characters', () => {
    const k1 = eventKey({ timestamp: NOW }, () => 0.5);
    const k2 = eventKey({ timestamp: NOW + 1 }, () => 0.1);
    assert.match(k1, /^ev-[0-9]{14}-[a-z0-9]{8}$/);
    assert.ok(k1 < k2);
  });
});

describe('retention', () => {
  it('defaults to 180 days', () => {
    assert.strictEqual(DEFAULT_RETENTION_DAYS, 180);
    assert.strictEqual(retentionDays(undefined), 180);
    assert.strictEqual(retentionDays('abc'), 180);
    assert.strictEqual(retentionDays('0'), 180);
    assert.strictEqual(retentionDays('30'), 30);
    assert.strictEqual(retentionCutoff(NOW), NOW - 180 * DAY);
  });
  it('isExpired is strict at the boundary', () => {
    assert.strictEqual(isExpired({ timestamp: NOW - 180 * DAY - 1 }, NOW), true);
    assert.strictEqual(isExpired({ timestamp: NOW - 180 * DAY }, NOW), false);
    assert.strictEqual(isExpired({ timestamp: NOW - 31 * DAY }, NOW, 30), true);
  });
});

describe('canViewProjectAudit', () => {
  const p = (browse, admin, projAdmin) => ({
    BROWSE_PROJECTS: { havePermission: browse },
    ADMINISTER: { havePermission: admin },
    ADMINISTER_PROJECTS: { havePermission: projAdmin },
  });
  it('requires browse plus Jira admin or project admin', () => {
    assert.strictEqual(canViewProjectAudit(p(true, true, false)), true);
    assert.strictEqual(canViewProjectAudit(p(true, false, true)), true);
    assert.strictEqual(canViewProjectAudit(p(true, false, false)), false);
    assert.strictEqual(canViewProjectAudit(p(false, true, true)), false);
    assert.strictEqual(canViewProjectAudit(undefined), false);
    assert.strictEqual(canViewProjectAudit({}), false);
  });
});

describe('normalizeQuery', () => {
  it('drops invalid filters and orders the date range', () => {
    const q = normalizeQuery({ from: '2026-12-01', to: '2026-11-01', result: 'drop table', trigger: 'auto', actor: 'x y' }, NOW);
    assert.ok(q.from < q.to);
    assert.strictEqual(q.result, null);
    assert.strictEqual(q.trigger, 'auto');
    assert.strictEqual(q.actor, null);
  });
  it('defaults to all time up to now+1 day', () => {
    const q = normalizeQuery({}, NOW);
    assert.strictEqual(q.from, 0);
    assert.strictEqual(q.to, NOW + DAY);
    assert.strictEqual(q.cursor, null);
  });
  it('accepts partial and app/auto', () => {
    const q = normalizeQuery({ result: 'partial', actor: 'app/auto' }, NOW);
    assert.strictEqual(q.result, 'partial');
    assert.strictEqual(q.actor, 'app/auto');
  });
});

// ─── 저장 모양: Forge 커스텀 엔티티 제약 (결정 16) ───
// 3.43.0에서 감사 로그가 하나도 남지 않았다:
//  - 쓰기: "Value for attribute attachmentId cannot be null" (null 필드 거절)
//  - 쓰기·조회: "Data type for range attribute timestamp is defined as integer" (ms 시각 > 32비트)
const fs = require('node:fs');
const path = require('node:path');
const {
  toStoredEvent, fromStoredEvent, storedEventProblems, storedEventShape, tsString, AUDIT_ATTRIBUTES, INDEX_ATTRIBUTES,
} = require('../src/auditEvent');

const MANIFEST = fs.readFileSync(path.join(__dirname, '..', 'manifest.yml'), 'utf8');
const AUDIT_SRC = fs.readFileSync(path.join(__dirname, '..', 'src', 'audit.js'), 'utf8');

/** 매니페스트에서 audit-event 블록만 잘라 속성·인덱스를 읽는다 (간단한 들여쓰기 파서) */
function auditEntityFromManifest() {
  const start = MANIFEST.indexOf('- name: audit-event');
  assert.ok(start >= 0, 'audit-event entity missing in manifest');
  const lines = MANIFEST.slice(start).split('\n').slice(1);
  const block = [];
  for (const l of lines) {
    if (/^\s{0,6}-\s+name:/.test(l) || (/^\S/.test(l) && l.trim())) break;
    block.push(l);
  }
  const text = block.join('\n');
  const attrs = {};
  for (const m of text.matchAll(/^\s{10}([A-Za-z]+):\s*\n\s{12}type:\s*(\w+)/gm)) attrs[m[1]] = m[2];
  const indexes = {};
  for (const m of text.matchAll(/- name: ([\w-]+)\n((?:\s{12}.*\n?)*)/g)) {
    const body = m[2];
    const range = /range:\s*\n\s*-\s*(\w+)/.exec(body)?.[1];
    const partition = /partition:\s*\n\s*-\s*(\w+)/.exec(body)?.[1] || null;
    indexes[m[1]] = { range, partition };
  }
  return { attrs, indexes };
}

const allEvents = () => [
  buildScanEvent({ summary: leakySummary, projectKey: 'HR', issueKey: 'HR-1', attachmentId: '10001', fileName: 'a.xlsx', trigger: 'auto', now: NOW }),
  buildScanEvent({ summary: { status: 'clean' }, projectKey: 'HR', issueKey: 'HR-1', issueId: '100', trigger: 'auto', source: 'comment', commentId: '555', now: NOW }),
  buildScanEvent({ summary: { status: 'error', error: 'download_failed (403)' }, projectKey: 'HR', issueId: '100', attachmentId: '10001', trigger: 'agent', now: NOW }),
  buildScanEvent({ summary: { status: 'findings', totalFindings: 1, bySeverity: { high: 1 }, byPattern: { rrn: { count: 1 } } }, projectKey: 'HR', issueKey: 'HR-2', trigger: 'manual', source: 'text', now: NOW }),
  buildAttachmentEvent({ action: 'deleted', projectKey: 'HR', issueKey: 'HR-1', attachmentId: '10001', fileName: 'a.xlsx', actor: 'acc-1', now: NOW }),
  buildAttachmentEvent({ action: 'delete_failed', projectKey: 'HR', issueKey: 'HR-1', attachmentId: '10001', error: 'delete_forbidden', now: NOW }),
  buildSettingsEvent({ action: 'settings.update', actor: 'acc-1', details: { activePacks: ['pipa'], scanTargets: { attachments: false } }, now: NOW }),
  buildSettingsEvent({ action: 'rule.add', actor: 'acc-1', details: { ruleName: 'x' }, now: NOW }),
  buildSettingsEvent({ action: 'rule.toggle', actor: 'acc-1', details: {}, now: NOW }),
];

describe('stored audit event (KVS entity constraints)', () => {
  it('stores only declared, typed attributes with every index attribute filled', () => {
    for (const ev of allEvents()) {
      const stored = toStoredEvent(ev);
      assert.deepStrictEqual(storedEventProblems(stored), [], JSON.stringify(stored));
      assert.deepStrictEqual(Object.keys(stored).sort(), Object.keys(AUDIT_ATTRIBUTES).sort());
      assert.strictEqual(stored.ts, tsString(NOW));
      assert.strictEqual(stored.timestamp, Math.floor(NOW / 1000));
      assert.ok(stored.timestamp <= 2 ** 31 - 1);
      // 나머지 필드는 문자열 하나에 (중첩 객체·배열·null이 최상위에 없다)
      assert.strictEqual(typeof stored.payload, 'string');
      for (const v of Object.values(stored)) assert.ok(['string', 'number', 'boolean'].includes(typeof v));
    }
  });

  it('flags the values that broke 3.43.0 and 3.44.0', () => {
    const ok = toStoredEvent(allEvents()[0]);
    // 3.43.0: null 값, ms 시각을 integer에
    assert.ok(storedEventProblems({ ...ok, attachmentId: null }).length > 0);
    assert.ok(storedEventProblems({ ...ok, timestamp: NOW }).some((p) => /32-bit/.test(p)));
    // 3.44.0: 선언하지 않은 속성(중첩 객체·배열 포함), 빠진 인덱스 속성
    assert.ok(storedEventProblems({ ...ok, patterns: [] }).some((p) => /not a declared attribute/.test(p)));
    assert.ok(storedEventProblems({ ...ok, details: {} }).some((p) => /not a declared attribute/.test(p)));
    const { timestamp, ...noTs } = ok;
    assert.ok(storedEventProblems(noTs).some((p) => /index attribute/.test(p)));
    assert.ok(storedEventProblems({ ...ok, partial: 'yes' }).length > 0);
    assert.ok(storedEventProblems({ ...ok, kind: '' }).length > 0);
  });

  it('logs only the shape of a stored value, never the values', () => {
    const stored = toStoredEvent(allEvents()[0]);
    const shape = storedEventShape(stored);
    assert.match(shape, /timestamp:number\(int\)/);
    assert.match(shape, /payload:string\(\d+\)/);
    assert.ok(!shape.includes('a.xlsx') && !shape.includes('HR'));
    assert.match(storedEventShape({ timestamp: NOW }), />int32/);
  });

  it('round-trips to the shape the screen and CSV expect', () => {
    for (const ev of allEvents()) {
      const back = fromStoredEvent(toStoredEvent(ev));
      assert.strictEqual(back.timestamp, NOW);
      assert.strictEqual(back.at, ev.at);
      for (const [k, v] of Object.entries(ev)) {
        if (k === 'details') continue; // 설정 이벤트의 null 하위 필드는 빠진 채로 읽힌다
        assert.deepStrictEqual(back[k], v, `${ev.kind}.${k}`);
      }
    }
  });

  it('keeps no detected values after storage conversion', () => {
    const s = JSON.stringify(toStoredEvent(allEvents()[0]));
    assert.ok(!s.includes(RRN) && !s.includes(EMAIL));
  });

  it('ts strings sort like time', () => {
    const times = [0, 999, NOW - DAY, NOW, NOW + 1, 4102444800000];
    const strs = times.map(tsString);
    assert.deepStrictEqual([...strs].sort(), strs);
    assert.ok(strs.every((s) => s.length === 15));
    // 조회 범위: 기본 from=0, to=now+1일
    const q = normalizeQuery({}, NOW);
    assert.ok(tsString(q.from) <= tsString(NOW) && tsString(NOW) <= tsString(q.to));
  });

  it('manifest declares exactly the stored attributes, and every index attribute is always stored', () => {
    const { attrs, indexes } = auditEntityFromManifest();
    assert.deepStrictEqual(attrs, AUDIT_ATTRIBUTES);
    const indexAttrs = new Set(Object.values(indexes).flatMap((i) => [i.range, i.partition]).filter(Boolean));
    assert.deepStrictEqual([...indexAttrs].sort(), [...INDEX_ATTRIBUTES].sort());
    const used = [...AUDIT_SRC.matchAll(/const INDEX_\w+ = '([\w-]+)'/g)].map((m) => m[1]);
    assert.ok(used.length >= 2);
    for (const name of used) {
      assert.ok(indexes[name], `index ${name} missing in manifest`);
      assert.strictEqual(indexes[name].range, 'ts', `index ${name} must range on ts`);
      // 범위 속성은 32비트 integer면 안 된다 (ms 시각)
      assert.notStrictEqual(attrs[indexes[name].range], 'integer');
    }
    assert.strictEqual(indexes['by-project-ts'].partition, 'projectKey');
  });

  it('audit.js stores only converted values and queries with ts strings', () => {
    assert.match(AUDIT_SRC, /set\(key, stored/);
    assert.doesNotMatch(AUDIT_SRC, /set\(key, event/);
    assert.doesNotMatch(AUDIT_SRC, /WhereConditions\.\w+\((?!tsString)/);
  });
});

describe('buildScanEvent — zip archive warning', () => {
  const base = { fileName: 'pack.zip', status: 'clean', totalFindings: 0, bySeverity: { high: 0, medium: 0, low: 0 }, byPattern: {} };
  const make = (warning) => buildScanEvent({ summary: { ...base, warning }, projectKey: 'HR', issueKey: 'HR-1', issueId: '1', attachmentId: '2', fileName: 'pack.zip', trigger: 'bulk', now: NOW });

  it('keeps archive_skipped counts and marks the scan partial', () => {
    const ev = make('archive_skipped:1/3');
    assert.strictEqual(ev.warning, 'archive_skipped:1/3');
    assert.strictEqual(ev.partial, true);
  });

  it('drops warnings that are not a known count format', () => {
    assert.strictEqual(make('archive_skipped:secret.txt').warning, null);
  });
});
