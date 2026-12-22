/**
 * 감사 요약의 이슈별 고위험 추이 — 순수 함수 (Forge API 없음, node:test로 테스트). 결정 30.
 *
 * Rovo 액션 get-audit-summary가 "기간 중 고위험(HIGH) 탐지가 늘어난 이슈와 원인"에 근거 있게 답하도록,
 * 감사 이벤트(이미 저장된 필드만)에서 이슈별로 다음을 만든다.
 * - HIGH 건수: 기간 끝 시점과 직전 같은 길이 기간 끝 시점의 "열려 있는" HIGH 건수, 그 증감.
 * - 주요 유형(patternId + 영어 이름 + 위험도), 관련 파일 이름 몇 개.
 * - 원인 단서: 기간 안의 이벤트 종류별 건수(새 업로드 검사, 같은 이름 재업로드, 재검사, 본문·댓글 검사,
 *   백필, 예외 지정·해제·자동 해제, 첨부파일 삭제, 데모 데이터). 해석 문장은 만들지 않는다.
 *
 * 원칙 (결정 1): 탐지 값은 원문이든 마스킹이든 없다. 입력 이벤트에도 없고, 출력은 허용한 필드만 새로 만든다.
 *
 * HIGH 건수 정의 (대상 = 첨부파일 하나, 또는 이슈 본문의 요약·설명·댓글 하나)
 * - 각 대상의 "마지막 스캔" 결과의 high 값을 더한다. 같은 파일을 여러 번 검사해도 한 번만 센다.
 * - 직전 기간 끝 = 직전 기간 이벤트만 본 상태. 기간 끝 = 직전 기간 + 이번 기간 이벤트를 차례로 적용한 상태
 *   (이번 기간에 다시 검사하지 않은 대상은 직전 기간 결과가 그대로 이어진다 → 증감 0).
 * - 두 기간보다 앞서 검사하고 그 뒤로 이벤트가 없는 대상은 보이지 않는다(양쪽 모두 0, 증감 0).
 * - 오류·검사 불가 스캔은 상태를 바꾸지 않는다. 첨부파일 삭제는 그 파일을 0으로. 예외(오탐·허용)가 걸린
 *   대상은 0으로 센다(get-scan-summary와 같은 기준, 결정 17). 처음 보이는 예외 이벤트가 해제·자동 해제면
 *   그 전에는 예외 상태였다고 본다.
 * - 본문 전체 스캔(source 'text', 합계 한 건)은 그 이슈의 본문 부분 결과를 모두 대신한다. 그 뒤의 부분 스캔
 *   (요약·설명·댓글 하나)은 따로 더한다 → 전체 스캔 뒤에 요약·설명을 고치면 그 부분이 두 번 셀 수 있다(근사).
 */
const { typeLabel, severityOf } = require('./agentViews');

const DAY_MS = 24 * 60 * 60 * 1000;
const MAX_TREND_ISSUES = 10;
const MAX_TREND_FILES = 3;
const MAX_TREND_TYPES = 3;
const TEXT_PART_SOURCES = ['summary', 'description', 'comment'];
const RESCAN_TRIGGERS = ['manual', 'bulk', 'retry', 'detail', 'agent'];
const TEXT_SCAN_FIELDS = { summary: 'summaryScans', description: 'descriptionScans', comment: 'commentScans', text: 'fullTextScans' };
const SEVERITY_ORDER ={ high: 0, null: 1, medium: 2, low: 3 };

/** 감사 이벤트 읽기 한도 (결정 30). KVS 쿼리 한 번에 최대 100건. */
const READ_LIMITS = {
  pageSize: 100,
  currentPages: 30,   // 이번 기간 최대 3,000건
  previousPages: 20,  // 직전 기간 최대 2,000건
  budgetMs: 12_000,   // 두 기간 읽기를 합친 시간 (Forge 함수 기본 시간 제한 25초 안쪽)
};

function count(n) {
  const v = Number(n);
  return Number.isFinite(v) && v > 0 ? Math.floor(v) : 0;
}

/** 직전 같은 길이 기간: [from − 길이, from − 1ms] */
function previousPeriod(period) {
  const length = Math.max(0, Number(period.to) - Number(period.from));
  return { from: Number(period.from) - length - 1, to: Number(period.from) - 1 };
}

const byTime = (a, b) => (Number(a && a.timestamp) || 0) - (Number(b && b.timestamp) || 0);

/** 이벤트가 가리키는 대상 키 (없으면 null) */
function targetOf(e) {
  if (!e || !e.issueKey) return null;
  if (e.kind === 'scan' || e.kind === 'attachment' || e.kind === 'exception') {
    const src = e.kind === 'attachment' ? 'attachment' : (e.source || 'attachment');
    if (src === 'attachment') {
      if (e.attachmentId) return { type: 'file', key: `att:${e.attachmentId}` };
      if (e.fileName) return { type: 'file', key: `name:${e.fileName}` };
      return null;
    }
    if (src === 'text') return { type: 'text', key: null };
    if (TEXT_PART_SOURCES.includes(src)) {
      return { type: 'text', key: src === 'comment' ? `comment:${e.commentId || '?'}` : src };
    }
  }
  return null; // agent_text, demo, settings
}

/** 이벤트 patterns [{ id, name, count }] → { id: { name, count } } (허용 필드만) */
function patternMap(patterns) {
  const out = {};
  for (const p of Array.isArray(patterns) ? patterns : []) {
    if (!p || typeof p.id !== 'string') continue;
    const c = count(p.count);
    if (!c) continue;
    out[p.id] = { name: typeof p.name === 'string' ? p.name.slice(0, 80) : p.id, count: (out[p.id]?.count || 0) + c };
  }
  return out;
}

function issueState(states, issueKey) {
  if (!states.has(issueKey)) states.set(issueKey, { files: new Map(), text: { whole: null, parts: new Map(), excepted: false } });
  return states.get(issueKey);
}

/**
 * 예외 초기 상태: 대상별로 처음 보이는 예외 이벤트가 해제·자동 해제면 그 전에는 예외였다.
 * 반환: Set('ISSUE-1|att:123' | 'ISSUE-1|text')
 */
function initialExceptions(events) {
  const seen = new Set();
  const excepted = new Set();
  for (const e of events) {
    if (!e || e.kind !== 'exception') continue;
    const t = targetOf(e);
    if (!t) continue;
    const id = `${e.issueKey}|${t.type === 'file' ? t.key : 'text'}`;
    if (seen.has(id)) continue;
    seen.add(id);
    if (e.result === 'exception_cleared' || e.result === 'exception_released') excepted.add(id);
  }
  return excepted;
}

/** 이벤트 하나를 상태에 적용 */
function applyEvent(states, e, initialExcepted) {
  const t = targetOf(e);
  if (!t) return;
  const st = issueState(states, e.issueKey);
  if (t.type === 'file') {
    const prev = st.files.get(t.key);
    const file = prev || { high: 0, patterns: {}, fileName: null, excepted: initialExcepted.has(`${e.issueKey}|${t.key}`), live: false };
    if (e.fileName) file.fileName = String(e.fileName).slice(0, 255);
    if (e.kind === 'scan') {
      if (e.result !== 'findings' && e.result !== 'clean') { st.files.set(t.key, file); return; }
      file.high = e.result === 'findings' ? count(e.high) : 0;
      file.patterns = e.result === 'findings' ? patternMap(e.patterns) : {};
      file.live = true;
    } else if (e.kind === 'attachment') {
      if (e.result === 'deleted') { file.high = 0; file.patterns = {}; file.live = false; }
    } else if (e.kind === 'exception') {
      file.excepted = e.result === 'exception_set';
    }
    st.files.set(t.key, file);
    return;
  }
  // 이슈 본문
  const text = st.text;
  if (!text.init) {
    text.init = true;
    text.excepted = initialExcepted.has(`${e.issueKey}|text`);
  }
  if (e.kind === 'exception') {
    text.excepted = e.result === 'exception_set';
    return;
  }
  if (e.kind !== 'scan' || (e.result !== 'findings' && e.result !== 'clean')) return;
  const value = { high: e.result === 'findings' ? count(e.high) : 0, patterns: e.result === 'findings' ? patternMap(e.patterns) : {} };
  if (t.key === null) {
    text.whole = value;
    text.parts.clear();
  } else {
    text.parts.set(t.key, value);
  }
}

/** 이슈 상태 → { high, patterns: { id: { name, count } }, files: { fileName: high } } (예외 대상은 0) */
function snapshotOf(st) {
  const out = { high: 0, patterns: {}, files: {} };
  const add = (v) => {
    out.high += count(v.high);
    for (const [id, p] of Object.entries(v.patterns || {})) {
      if (!out.patterns[id]) out.patterns[id] = { name: p.name, count: 0 };
      out.patterns[id].count += count(p.count);
    }
  };
  if (!st) return out;
  for (const f of st.files.values()) {
    if (f.excepted || !f.live) continue;
    add(f);
    if (f.fileName) out.files[f.fileName] = (out.files[f.fileName] || 0) + count(f.high);
  }
  if (!st.text.excepted) {
    if (st.text.whole) add(st.text.whole);
    for (const v of st.text.parts.values()) add(v);
  }
  return out;
}

function snapshots(states) {
  const out = new Map();
  for (const [key, st] of states) out.set(key, snapshotOf(st));
  return out;
}

/** 이번 기간 이벤트 → 이슈별 원인 단서 건수 (0인 항목은 뺀다) */
function activityOf(events) {
  const acc = new Map();
  const inc = (issueKey, name, n = 1) => {
    if (!acc.has(issueKey)) acc.set(issueKey, {});
    const a = acc.get(issueKey);
    a[name] = (a[name] || 0) + n;
  };
  for (const e of events) {
    if (!e || !e.issueKey) continue;
    if (e.kind === 'scan') {
      const src = e.source || 'attachment';
      if (src === 'agent_text') continue;
      if (src === 'attachment') {
        if (e.diff && e.diff.prevAttachmentId) {
          inc(e.issueKey, 'reuploadScans');
          const changes = Array.isArray(e.diff.changes) ? e.diff.changes : [];
          if (changes.some((c) => Number(c && c.delta) > 0)) inc(e.issueKey, 'reuploadsWithMoreFindings');
        } else if (e.trigger === 'auto') {
          inc(e.issueKey, 'newAttachmentScans');
        } else if (RESCAN_TRIGGERS.includes(e.trigger)) {
          inc(e.issueKey, 'attachmentRescans');
        }
      } else {
        inc(e.issueKey, 'issueTextScans');
        const part = TEXT_SCAN_FIELDS[src];
        if (part) inc(e.issueKey, part);
        if (e.trigger === 'backfill') inc(e.issueKey, 'backfillScans');
      }
      if (e.result === 'error' || e.result === 'unscannable') inc(e.issueKey, 'scanErrors');
    } else if (e.kind === 'attachment') {
      if (e.result === 'deleted') inc(e.issueKey, 'attachmentsDeleted');
    } else if (e.kind === 'exception') {
      const name = { exception_set: 'exceptionsSet', exception_cleared: 'exceptionsCleared', exception_released: 'exceptionsAutoReleased' }[e.result];
      if (name) inc(e.issueKey, name);
    } else if (e.kind === 'demo') {
      if (e.result === 'demo_created') inc(e.issueKey, 'demoDataCreated');
    }
  }
  for (const a of acc.values()) for (const k of Object.keys(a)) if (!a[k]) delete a[k];
  return acc;
}

/** 이슈의 주요 유형: HIGH 위험도 유형 먼저, 그다음 건수 많은 순. 증감은 직전 기간 끝 대비. */
function topTypes(now, before, max) {
  const ids = new Set([...Object.keys(now.patterns), ...Object.keys(before.patterns)]);
  const rows = [];
  for (const id of ids) {
    const n = count(now.patterns[id]?.count);
    const b = count(before.patterns[id]?.count);
    if (!n && !b) continue;
    const label = typeLabel(id, now.patterns[id]?.name || before.patterns[id]?.name);
    const sev = severityOf(label.patternId);
    rows.push({ ...label, severity: sev || null, count: n, change: n - b });
  }
  rows.sort((a, b) => (SEVERITY_ORDER[a.severity] ?? 9) - (SEVERITY_ORDER[b.severity] ?? 9)
    || b.count - a.count || b.change - a.change || a.patternId.localeCompare(b.patternId));
  return rows.slice(0, max);
}

/** 관련 파일 이름: 지금 HIGH가 있거나 직전 기간과 HIGH가 달라진 파일 (HIGH 많은 순) */
function relatedFiles(now, before, max) {
  const names = new Set([...Object.keys(now.files), ...Object.keys(before.files)]);
  return [...names]
    .map((name) => ({ name, high: count(now.files[name]), change: count(now.files[name]) - count(before.files[name]) }))
    .filter((f) => f.high > 0 || f.change !== 0)
    .sort((a, b) => b.high - a.high || b.change - a.change || a.name.localeCompare(b.name))
    .slice(0, max)
    .map((f) => f.name);
}

/**
 * 이슈별 고위험 추이.
 * @param {Array} currentEvents   기간 [from, to] 이벤트 (순서 무관)
 * @param {Array} previousEvents  직전 같은 길이 기간 이벤트
 * @param {object} [o] maxIssues·maxFiles·maxTypes, truncated: { currentPeriod, previousPeriod }
 */
function issueTrendView(currentEvents, previousEvents, { maxIssues = MAX_TREND_ISSUES, maxFiles = MAX_TREND_FILES, maxTypes = MAX_TREND_TYPES, truncated = {} } = {}) {
  const prev = (previousEvents || []).filter(Boolean).slice().sort(byTime);
  const cur = (currentEvents || []).filter(Boolean).slice().sort(byTime);
  const initial = initialExceptions([...prev, ...cur]);

  const states = new Map();
  for (const e of prev) applyEvent(states, e, initial);
  const before = snapshots(states);
  for (const e of cur) applyEvent(states, e, initial);
  const after = snapshots(states);
  const activity = activityOf(cur);

  const empty = { high: 0, patterns: {}, files: {} };
  const rows = [];
  let increased = 0;
  let decreased = 0;
  for (const issueKey of activity.keys()) {
    const now = after.get(issueKey) || empty;
    const was = before.get(issueKey) || empty;
    const change = now.high - was.high;
    if (change > 0) increased++;
    if (change < 0) decreased++;
    if (now.high === 0 && change === 0) continue;
    rows.push({ issueKey, now, was, change });
  }
  rows.sort((a, b) => b.now.high - a.now.high || b.change - a.change || a.issueKey.localeCompare(b.issueKey));
  const top = rows.slice(0, Math.max(0, maxIssues));
  const shownIncreased = top.filter((r) => r.change > 0).length;

  return {
    definition: 'highFindings.period = HIGH findings open at the end of the period: the latest scan of each attachment and issue-text part, excluding deleted attachments and items under an exception. previousPeriod = the same at the end of the previous period of equal length, from that period\'s events only. change = period - previousPeriod.',
    issuesWithActivity: activity.size,
    issuesWithHighIncrease: increased,
    issuesWithHighDecrease: decreased,
    issuesWithHighIncreaseNotListed: increased - shownIncreased,
    topIssues: top.map((r) => ({
      issueKey: r.issueKey,
      highFindings: { period: r.now.high, previousPeriod: r.was.high, change: r.change },
      topTypes: topTypes(r.now, r.was, maxTypes),
      files: relatedFiles(r.now, r.was, maxFiles),
      activityInPeriod: activity.get(r.issueKey) || {},
    })),
    truncated: Boolean(truncated.currentPeriod || truncated.previousPeriod),
    ...(truncated.currentPeriod || truncated.previousPeriod ? {
      truncatedPeriods: [...(truncated.currentPeriod ? ['period'] : []), ...(truncated.previousPeriod ? ['previousPeriod'] : [])],
    } : {}),
  };
}

/**
 * 기간 하나의 이벤트를 한도 안에서 읽는다(최신순). read(cursor) → { events, nextCursor }.
 * 한도: 페이지 수, 마감 시각(now() 기준). 남은 페이지가 있는데 멈추면 truncated.
 */
async function readPeriodEvents(read, { maxPages, deadline, now = Date.now }) {
  const events = [];
  let cursor = null;
  for (let i = 0; i < maxPages; i++) {
    if (i > 0 && now() >= deadline) return { events, truncated: true };
    const page = await read(cursor);
    events.push(...(page.events || []));
    cursor = page.nextCursor || null;
    if (!cursor) return { events, truncated: false };
  }
  return { events, truncated: Boolean(cursor) };
}

/**
 * 감사 요약 + 이슈별 추이. 권한 확인 → 두 기간 읽기 → 집계. Forge 호출은 deps로 받는다(테스트에서 가짜로).
 * @param {object} deps canView(projectKey) → bool, query(projectKey, { from, to, cursor }) → { events, nextCursor },
 *                      summarize(events) → 기존 건수 요약, retentionDays, now() ms
 * 반환: { forbidden: true } | { period, previousPeriod, summary, issueTrend, eventLimitReached, ... }
 */
async function buildAuditSummary({ projectKey, period }, { canView, query, summarize, retentionDays, now = Date.now, limits = READ_LIMITS }) {
  if (!(await canView(projectKey))) return { forbidden: true };
  const prevPeriod = previousPeriod(period);
  const deadline = now() + limits.budgetMs;
  const readOf = (p) => (cursor) => query(projectKey, { from: p.from, to: p.to, cursor });
  const current = await readPeriodEvents(readOf(period), { maxPages: limits.currentPages, deadline, now });
  const previous = now() >= deadline
    ? { events: [], truncated: true }
    : await readPeriodEvents(readOf(prevPeriod), { maxPages: limits.previousPages, deadline, now });
  const retentionStart = now() - (Number(retentionDays) || 0) * DAY_MS;
  return {
    period,
    previousPeriod: prevPeriod,
    summary: summarize(current.events),
    eventLimitReached: current.truncated,
    previousPeriodBeforeRetention: Number(retentionDays) > 0 && prevPeriod.from < retentionStart,
    issueTrend: issueTrendView(current.events, previous.events, { truncated: { currentPeriod: current.truncated, previousPeriod: previous.truncated } }),
  };
}

module.exports = {
  MAX_TREND_ISSUES,
  READ_LIMITS,
  previousPeriod,
  issueTrendView,
  readPeriodEvents,
  buildAuditSummary,
};
