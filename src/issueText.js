/**
 * 이슈 본문(요약·설명·댓글) 스캔 — 순수 함수 (Forge API 없음, node:test로 테스트)
 *
 * 원칙 (결정 1): 탐지된 값은 원문이든 마스킹이든 저장하지 않는다.
 * - 저장용 결과는 허용 필드만 골라 새 객체로 만든다(상태, 유형별·위험도별 건수, 스캔 시각).
 * - 댓글은 탐지가 있는 것만 남기고(32KB 한도), 합계는 모든 댓글로 계산한다.
 */

const { textTargetsOn, normalizeScanTargets } = require('./scanTargets');
const { startsWithAppMarker, jqlTypeValue, APP_COMMENT_MARKERS } = require('./commentText');
const { isFingerprint } = require('./policyFingerprint');
const { toStoredError } = require('./errorCodes');

const TEXT_PROP_KEY = 'pii-scan-text';
const TEXT_SCHEMA_VERSION = 2; // 2: groups(소스별 소계), kept(끈 소스의 이전 결과)
const SOURCES = ['summary', 'description', 'comments'];
const COMMENT_PREFIX = 'comment-';
const MAX_TEXT_CHARS = 500_000;          // 소스 하나에서 스캔할 최대 글자 수
const MAX_PROPERTY_BYTES = 30_000;      // 이슈 속성 한도(32KB)보다 조금 작게
const MAX_STORED_COMMENTS = 150;
const STATUS_RANK = { findings: 0, error: 1, unscannable: 2, clean: 3 };
const SEVERITIES = ['high', 'medium', 'low'];
const PATTERN_ID_RE = /^[A-Za-z0-9:._-]{1,80}$/;
const COMMENT_ID_RE = /^[0-9]{1,19}$/;
/**
 * 이 앱이 쓰는 댓글 첫 줄 표식(지금 기본 영어). 작성자 계정 유형을 모를 때만 쓰는 보조 판별이며,
 * 영어·한국어(이전 댓글 포함) 표식을 모두 알아본다(startsWithAppMarker).
 */
const APP_COMMENT_MARKER = APP_COMMENT_MARKERS[0];

// ─── ADF → 텍스트 ───

// 블록 노드: 앞뒤에 줄바꿈을 둬 문맥 단어(예: "BSN")가 같은 줄·가까운 곳에 남게 한다
const BLOCK_NODES = new Set([
  'doc', 'paragraph', 'heading', 'blockquote', 'codeBlock', 'bulletList', 'orderedList', 'listItem',
  'taskList', 'taskItem', 'decisionList', 'decisionItem', 'panel', 'expand', 'nestedExpand',
  'table', 'tableRow', 'mediaSingle', 'mediaGroup', 'layoutSection', 'layoutColumn', 'bodiedExtension', 'rule',
]);

function linkHref(node) {
  const link = (node.marks || []).find((m) => m && m.type === 'link');
  return link && link.attrs && typeof link.attrs.href === 'string' ? link.attrs.href : null;
}

/** 링크 주소가 글자와 다르면 함께 스캔한다 (예: "담당자" → mailto:hong@example.com) */
function hrefText(href, text) {
  const h = String(href).replace(/^mailto:/i, '').replace(/^tel:/i, '');
  return h && !String(text).includes(h) ? ` (${h})` : '';
}

/**
 * Atlassian Document Format → 일반 텍스트.
 * 문단·목록·표·코드 블록·패널은 줄 단위로, 표 셀은 탭으로 구분한다.
 * 멘션·이모지·상태는 표시 글자, 카드·링크는 URL을 남긴다. 문자열이 오면(이전 형식) 그대로 쓴다.
 */
function adfToText(adf) {
  if (adf === null || adf === undefined) return '';
  if (typeof adf === 'string') return adf.slice(0, MAX_TEXT_CHARS);
  const out = [];
  let size = 0;
  let prefix = ''; // 목록 항목 표시('- ')는 항목 안 첫 글자 앞에 붙인다
  const push = (s) => {
    if (!s || size >= MAX_TEXT_CHARS) return;
    if (prefix && s !== '\n') { s = prefix + s; prefix = ''; }
    out.push(s);
    size += s.length;
  };
  const newline = () => {
    if (out.length && out[out.length - 1] !== '\n') push('\n');
  };

  const walk = (node, depth) => {
    if (!node || typeof node !== 'object' || depth > 100 || size >= MAX_TEXT_CHARS) return;
    if (Array.isArray(node)) { node.forEach((n) => walk(n, depth + 1)); return; }
    const attrs = node.attrs || {};
    switch (node.type) {
      case 'text': {
        const text = typeof node.text === 'string' ? node.text : '';
        const href = linkHref(node);
        push(text + (href ? hrefText(href, text) : ''));
        return;
      }
      case 'hardBreak':
        push('\n');
        return;
      case 'mention':
        push(typeof attrs.text === 'string' ? attrs.text : '');
        return;
      case 'emoji':
        push(typeof attrs.text === 'string' ? attrs.text : (attrs.shortName || ''));
        return;
      case 'status':
        push(typeof attrs.text === 'string' ? attrs.text : '');
        return;
      case 'inlineCard':
        push(typeof attrs.url === 'string' ? ` ${attrs.url} ` : '');
        return;
      case 'blockCard':
      case 'embedCard':
        newline();
        push(typeof attrs.url === 'string' ? attrs.url : '');
        newline();
        return;
      case 'media':
        if (typeof attrs.alt === 'string' && attrs.alt) push(` ${attrs.alt} `);
        return;
      case 'tableCell':
      case 'tableHeader': {
        // 셀 안의 문단 줄바꿈은 공백으로 → 한 행이 한 줄에 남는다 (헤더 문맥 단어와 가까워짐)
        const inner = adfToText({ type: 'doc', content: node.content || [] }).replace(/\s*\n\s*/g, ' ').trim();
        push(inner + '\t');
        return;
      }
      default:
        break;
    }
    const block = BLOCK_NODES.has(node.type);
    if (block) newline();
    const item = node.type === 'listItem' || node.type === 'taskItem';
    if (item) prefix = '- ';
    if (Array.isArray(node.content)) node.content.forEach((n) => walk(n, depth + 1));
    if (item) prefix = '';
    if (block) newline();
  };

  walk(adf, 0);
  return out.join('').replace(/\t\n/g, '\n').replace(/\n{3,}/g, '\n\n').trim().slice(0, MAX_TEXT_CHARS);
}

// ─── 루프 방지 ───

/**
 * 앱이 쓴 댓글인지 (본문 스캔 집계에서 뺀다, 결정 20).
 * - 작성자 계정 유형이 'app'이면 앱 댓글: 이 앱뿐 아니라 다른 Forge·Connect 앱, 봇도 포함.
 *   다른 앱의 탐지 알림 댓글이 사용자 댓글로 다시 집계되어 건수가 부푸는 것을 막는다. 대상은 사람이 쓴 내용이다.
 * - 작성자가 이 앱 계정(appAccountId)이면 앱 댓글
 * - 계정 유형을 모를 때(이벤트에 빠진 경우) 본문이 이 앱 댓글 첫 줄로 시작하면 앱 댓글
 */
function isAppAuthoredComment(comment, { appAccountId = null, text = null } = {}) {
  if (!comment) return false;
  const author = comment.author || {};
  if (author.accountType === 'app') return true;
  if (appAccountId && author.accountId === appAccountId) return true;
  if (author.accountType) return false; // 사람 계정(atlassian·customer)은 표시 문구를 인용해도 검사한다
  const body = text !== null ? text : adfToText(comment.body);
  return startsWithAppMarker(body);
}

/**
 * 본문 스캔 대상 댓글: 앱이 쓴 댓글(isAppAuthoredComment)을 뺀 [{ id, text }].
 * 이벤트 작업과 전체 재스캔, 상세 보기가 모두 이 목록으로 센다.
 */
function humanComments(comments, { appAccountId = null } = {}) {
  const out = [];
  for (const c of Array.isArray(comments) ? comments : []) {
    if (!c || c.id === undefined || c.id === null) continue;
    const text = adfToText(c.body);
    if (isAppAuthoredComment(c, { appAccountId, text })) continue;
    out.push({ id: String(c.id), text });
  }
  return out;
}

/** avi:jira:updated:issue 변경 기록에서 요약·설명이 바뀌었는지. 바뀐 소스 목록. */
function changedTextSources(changelog) {
  const items = Array.isArray(changelog?.items) ? changelog.items : [];
  const changed = new Set();
  for (const it of items) {
    const f = String(it?.fieldId || it?.field || '').toLowerCase();
    if (f === 'summary') changed.add('summary');
    if (f === 'description') changed.add('description');
  }
  return [...changed];
}

/**
 * Jira 이벤트 → 본문 스캔 작업 { issueId, changed, reason } 또는 null(무시).
 * - 앱이 일으킨 이벤트(selfGenerated)는 무시한다 (트리거 ignoreSelf 필터와 이중 확인).
 * - 수정 이벤트는 요약·설명이 바뀐 경우만.
 * - 댓글 생성·수정(avi:jira:commented:issue): 앱(이 앱·다른 앱·봇)이 쓴 댓글이면 무시.
 * - 댓글 삭제: 그 댓글 결과를 빼기 위해 다시 스캔(changed 없음 → 댓글·감사 로그 없음).
 * - 끈 소스만 바뀐 이벤트는 무시.
 */
function textJobFromEvent(event, { enabled = SOURCES, appAccountId = null } = {}) {
  if (!event || event.selfGenerated === true) return null;
  const issueId = event.issue && event.issue.id ? String(event.issue.id) : null;
  if (!issueId || !/^[0-9]{1,19}$/.test(issueId)) return null;
  const on = new Set(enabled);
  const type = String(event.eventType || '');
  if (type === 'avi:jira:created:issue') {
    const changed = ['summary', 'description'].filter((s) => on.has(s));
    return changed.length ? { issueId, changed, reason: 'created' } : null;
  }
  if (type === 'avi:jira:updated:issue') {
    const changed = changedTextSources(event.changelog).filter((s) => on.has(s));
    return changed.length ? { issueId, changed, reason: 'updated' } : null;
  }
  if (type === 'avi:jira:commented:issue') {
    const c = event.comment || {};
    if (!on.has('comments') || !COMMENT_ID_RE.test(String(c.id || ''))) return null;
    // 본문이 이벤트에 있으면 여기서 바로 거른다. 없으면 스캔할 때 다시 확인한다.
    if (isAppAuthoredComment(c, { appAccountId, text: c.body !== undefined ? adfToText(c.body) : '' })) return null;
    return { issueId, changed: [COMMENT_PREFIX + String(c.id)], reason: 'commented' };
  }
  if (type === 'avi:jira:deleted:comment') {
    if (!on.has('comments')) return null;
    return { issueId, changed: [], reason: 'comment_deleted' };
  }
  return null;
}

// ─── 결과 (건수만) ───

function count(n) {
  const v = Number(n);
  return Number.isFinite(v) && v > 0 ? Math.floor(v) : 0;
}

function safeByPattern(byPattern) {
  const out = {};
  for (const [id, p] of Object.entries(byPattern || {})) {
    if (!PATTERN_ID_RE.test(id)) continue;
    const c = count(p && p.count);
    if (c > 0) {
      out[id] = { name: String((p && p.name) || id).slice(0, 80), count: c };
      if (SEVERITIES.includes(p && p.severity)) out[id].severity = p.severity;
    }
  }
  return out;
}

function safeBySeverity(bySeverity) {
  const out = {};
  for (const s of SEVERITIES) out[s] = count(bySeverity && bySeverity[s]);
  return out;
}

/** 스캔 결과(scanText) → 저장용 소스 결과. findings(마스킹 값)는 버린다. */
function toSourceResult(scanResult, scannedAt) {
  const total = count(scanResult && scanResult.totalFindings);
  const r = { status: total > 0 ? 'findings' : 'clean', total, scannedAt };
  if (total > 0) {
    r.bySeverity = safeBySeverity(scanResult.bySeverity);
    r.byPattern = safeByPattern(scanResult.byPattern);
  }
  return r;
}

function addCounts(into, r) {
  into.total += r.total || 0;
  for (const s of SEVERITIES) into.bySeverity[s] += (r.bySeverity && r.bySeverity[s]) || 0;
  for (const [id, p] of Object.entries(r.byPattern || {})) {
    if (!into.byPattern[id]) into.byPattern[id] = { name: p.name, count: 0, ...(p.severity ? { severity: p.severity } : {}) };
    into.byPattern[id].count += p.count;
  }
}

/**
 * 이슈 본문 스캔 결과 → 이슈 속성(pii-scan-text) 값.
 * @param {object} p
 * @param {object} [p.summary] 소스 결과(toSourceResult) 또는 생략(끈 소스)
 * @param {object} [p.description]
 * @param {Array<{id, result}>} [p.comments] 모든 댓글의 결과 (앱 댓글 제외)
 * @param {string[]} p.enabled 스캔한 소스 (SOURCES 중)
 * @param {string} [p.error] 이슈를 읽지 못했을 때 오류 코드
 * @param {string} [p.policy] 검사 기준 지문(결정 36). 오류 결과에는 넣지 않는다.
 */
function buildTextResult({ summary, description, comments = [], enabled = SOURCES, error = null, trigger = 'manual', now = new Date(), previous = null, policy = null }) {
  const scannedAt = (now instanceof Date ? now : new Date(now)).toISOString();
  const totals = { total: 0, bySeverity: { high: 0, medium: 0, low: 0 }, byPattern: {} };
  const sources = {};
  const on = new Set((enabled || []).filter((s) => SOURCES.includes(s)));
  const t = ['manual', 'bulk', 'auto', 'backfill', 'detail', 'agent'].includes(trigger) ? trigger : 'manual';

  // 끈 소스의 이전 결과는 지우지 않고 그대로 옮긴다(kept). 합계(total 등)에는 넣지 않는다 (결정 15).
  const kept = keptGroups(previous, on);

  if (error) {
    const out = {
      v: TEXT_SCHEMA_VERSION, status: 'error', error: toStoredError(error), total: 0, highCount: 0, types: [],
      bySeverity: totals.bySeverity, byPattern: {}, sources: {}, groups: {}, enabled: SOURCES.filter((s) => on.has(s)), commentsScanned: 0,
      commentsWithFindings: 0, commentsTruncated: false, trigger: t, scannedAt,
    };
    return withKept(out, kept, previous);
  }

  const groups = {};
  for (const key of ['summary', 'description']) {
    const r = key === 'summary' ? summary : description;
    if (!on.has(key) || !r) continue;
    sources[key] = pickSource(r);
    addCounts(totals, sources[key]);
    groups[key] = groupOf(sources[key]);
  }

  let commentsScanned = 0;
  const withFindings = [];
  if (on.has('comments')) {
    const ct = { total: 0, bySeverity: { high: 0, medium: 0, low: 0 }, byPattern: {} };
    for (const c of comments || []) {
      if (!c || !COMMENT_ID_RE.test(String(c.id)) || !c.result) continue;
      commentsScanned++;
      const r = pickSource(c.result);
      addCounts(totals, r);
      addCounts(ct, r);
      if (r.status === 'findings') withFindings.push([COMMENT_PREFIX + String(c.id), r]);
    }
    groups.comments = { ...groupOf({ status: ct.total > 0 ? 'findings' : 'clean', ...ct, scannedAt }), scanned: commentsScanned, withFindings: withFindings.length };
  }
  // 탐지 많은 순 → 한도 안에서만 남긴다
  withFindings.sort((a, b) => b[1].total - a[1].total || a[0].localeCompare(b[0]));
  let commentsTruncated = withFindings.length > MAX_STORED_COMMENTS;
  for (const [k, r] of withFindings.slice(0, MAX_STORED_COMMENTS)) sources[k] = r;

  const status = Object.values(sources).reduce(
    (worst, r) => ((STATUS_RANK[r.status] ?? 9) < (STATUS_RANK[worst] ?? 9) ? r.status : worst),
    'clean'
  );
  const result = {
    v: TEXT_SCHEMA_VERSION,
    status: totals.total > 0 ? 'findings' : status,
    total: totals.total,
    highCount: totals.bySeverity.high,
    types: [...new Set(Object.entries(totals.byPattern).map(([id, p]) => jqlTypeValue(id, p.name)))],
    bySeverity: totals.bySeverity,
    byPattern: totals.byPattern,
    sources,
    groups,
    enabled: SOURCES.filter((s) => on.has(s)),
    commentsScanned,
    commentsWithFindings: withFindings.length,
    commentsTruncated,
    trigger: t,
    scannedAt,
  };
  if (isFingerprint(policy)) result.policy = policy;
  // 32KB 한도: 넘으면 탐지 적은 댓글부터 뺀다 (합계는 그대로)
  const commentKeys = Object.keys(sources).filter((k) => k.startsWith(COMMENT_PREFIX))
    .sort((a, b) => sources[a].total - sources[b].total || b.localeCompare(a));
  withKept(result, kept, previous);
  while (Buffer.byteLength(JSON.stringify(result)) > MAX_PROPERTY_BYTES && commentKeys.length) {
    delete result.sources[commentKeys.shift()];
    result.commentsTruncated = commentsTruncated = true;
  }
  // 그래도 넘으면 옮겨 온 댓글별 결과를 뺀다 (소계 groups는 남는다)
  for (const k of Object.keys(result.sources)) {
    if (Buffer.byteLength(JSON.stringify(result)) <= MAX_PROPERTY_BYTES) break;
    if (k.startsWith(COMMENT_PREFIX) && !on.has('comments')) delete result.sources[k];
  }
  return result;
}

/** 소계 (저장용, 건수만) */
function groupOf(r) {
  const total = count(r.total);
  const g = { status: total > 0 ? 'findings' : (['clean', 'error'].includes(r.status) ? r.status : 'clean'), total, scannedAt: r.scannedAt || null };
  if (total > 0) {
    g.bySeverity = safeBySeverity(r.bySeverity);
    g.byPattern = safeByPattern(r.byPattern);
  }
  return g;
}

/**
 * 이전 결과에서 끈 소스의 소계·소스별 결과를 꺼낸다 → { groups, sources }
 * on: 이번에 스캔한 소스(Set)
 */
function keptGroups(previous, on) {
  const out = { groups: {}, sources: {} };
  if (!previous || typeof previous !== 'object') return out;
  const prevGroups = textGroups(previous);
  for (const s of SOURCES) {
    if (on.has(s) || !prevGroups[s]) continue;
    const g = prevGroups[s];
    out.groups[s] = s === 'comments'
      ? { ...groupOf(g), scanned: count(g.scanned), withFindings: count(g.withFindings) }
      : groupOf(g);
  }
  for (const [k, r] of Object.entries(previous.sources || {})) {
    const s = k.startsWith(COMMENT_PREFIX) ? 'comments' : k;
    if (out.groups[s] && (s !== 'comments' || COMMENT_ID_RE.test(k.slice(COMMENT_PREFIX.length)))) out.sources[k] = pickSource(r);
  }
  return out;
}

function withKept(result, kept, previous) {
  const names = Object.keys(kept.groups);
  if (!names.length) return result;
  Object.assign(result.groups, kept.groups);
  Object.assign(result.sources, kept.sources);
  // 이전 결과에서 처음 옮긴 시각이 있으면 유지 (끈 뒤로 몇 번을 다시 스캔해도 같은 '마지막 결과')
  const prevKept = (previous && previous.kept) || {};
  result.kept = {};
  for (const s of names) result.kept[s] = typeof prevKept[s] === 'string' ? prevKept[s] : (kept.groups[s].scannedAt || previous.scannedAt || null);
  return result;
}

/**
 * pii-scan-text → 소스별 소계 { summary?, description?, comments? }.
 * v1(groups 없음)은 sources와 합계로 계산한다: 댓글 = 합계 - 요약 - 설명.
 */
function textGroups(text) {
  if (!text || typeof text !== 'object') return {};
  if (text.groups && typeof text.groups === 'object') {
    const out = {};
    for (const s of SOURCES) if (text.groups[s]) out[s] = text.groups[s];
    return out;
  }
  if (text.status === 'error') return {};
  const src = text.sources || {};
  const enabled = Array.isArray(text.enabled) ? text.enabled : SOURCES;
  const out = {};
  const rest = { total: count(text.total), bySeverity: safeBySeverity(text.bySeverity), byPattern: safeByPattern(text.byPattern) };
  for (const s of ['summary', 'description']) {
    if (!src[s]) continue;
    out[s] = groupOf(src[s]);
    rest.total -= out[s].total;
    for (const sev of SEVERITIES) rest.bySeverity[sev] -= (out[s].bySeverity && out[s].bySeverity[sev]) || 0;
    for (const [id, p] of Object.entries(out[s].byPattern || {})) {
      if (rest.byPattern[id]) rest.byPattern[id].count -= p.count;
    }
  }
  if (enabled.includes('comments')) {
    for (const [id, p] of Object.entries(rest.byPattern)) if (p.count <= 0) delete rest.byPattern[id];
    out.comments = {
      ...groupOf({ ...rest, status: rest.total > 0 ? 'findings' : 'clean', scannedAt: text.scannedAt }),
      scanned: count(text.commentsScanned),
      withFindings: count(text.commentsWithFindings),
    };
  }
  return out;
}

function pickSource(r) {
  const total = count(r.total);
  const out = { status: ['findings', 'clean', 'error'].includes(r.status) ? r.status : 'clean', total, scannedAt: r.scannedAt || null };
  if (total > 0) {
    out.status = 'findings';
    out.bySeverity = safeBySeverity(r.bySeverity);
    out.byPattern = safeByPattern(r.byPattern);
  }
  return out;
}

/**
 * 이슈 집계(pii-scan)에 넣을 본문 요약 — 화면·JQL용, 건수만.
 * targets: 현재 스캔 대상(settings.scanTargets). 끈 소스는 합계(status, total, highCount, byPattern)에서 뺀다.
 * 끈 소스의 마지막 건수는 summary/description/comments에 그대로 두고 off 목록에 이름을 넣는다(화면에서 흐리게 표시).
 * 본문 대상이 모두 꺼져 있으면 status 'off' (집계·JQL에 넣지 않음).
 */
function textSummaryForAggregate(text, targets = null) {
  if (!text || !text.status) return null;
  const t = normalizeScanTargets(targets || {});
  const groups = textGroups(text);
  const off = SOURCES.filter((s) => !t[s]);
  const onGroups = SOURCES.filter((s) => t[s] && groups[s]).map((s) => groups[s]);
  const totals = { total: 0, bySeverity: { high: 0, medium: 0, low: 0 }, byPattern: {} };
  for (const g of onGroups) addCounts(totals, g);
  const anyOn = off.length < SOURCES.length;
  let status;
  if (!anyOn) status = 'off';
  else if (text.status === 'error') status = 'error';
  else if (totals.total > 0) status = 'findings';
  else if (onGroups.length) status = onGroups.some((g) => g.status === 'error') ? 'error' : 'clean';
  else status = 'unscanned'; // 켠 소스는 아직 스캔한 적 없음 (끈 소스 결과만 남아 있음)
  const kept = text.kept && typeof text.kept === 'object' ? text.kept : {};
  return {
    status,
    total: count(totals.total),
    highCount: count(totals.bySeverity.high),
    bySeverity: safeBySeverity(totals.bySeverity),
    byPattern: safeByPattern(totals.byPattern),
    summary: groups.summary ? count(groups.summary.total) : null,
    description: groups.description ? count(groups.description.total) : null,
    comments: groups.comments ? count(groups.comments.total) : null,
    commentsWithFindings: groups.comments ? count(groups.comments.withFindings) : 0,
    off,
    keptAt: Object.fromEntries(SOURCES.filter((s) => kept[s]).map((s) => [s, String(kept[s]).slice(0, 30)])),
    error: text.error || null,
    scannedAt: text.scannedAt || null,
    // 검사 기준 지문(결정 36). 없으면(이전 결과) 화면·보고서가 기준선으로 본다
    policy: isFingerprint(text.policy) ? text.policy : null,
  };
}

// 이슈 본문 알림 댓글(ADF)은 src/commentAdf.js (결정 29)

/** 감사 로그용: 소스 키 → 감사 source ('summary' | 'description' | 'comment') */
function auditSourceOf(key) {
  if (key === 'summary' || key === 'description') return key;
  if (String(key).startsWith(COMMENT_PREFIX)) return 'comment';
  return 'text';
}

/** 설정의 스캔 대상(scanTargets, 이전 설정은 textSources) → 스캔할 본문 소스 목록 (기본 모두 켜짐) */
function enabledSources(settings) {
  return textTargetsOn(settings || {});
}

module.exports = {
  TEXT_PROP_KEY,
  SOURCES,
  COMMENT_PREFIX,
  APP_COMMENT_MARKER,
  MAX_PROPERTY_BYTES,
  MAX_STORED_COMMENTS,
  adfToText,
  isAppAuthoredComment,
  humanComments,
  changedTextSources,
  textJobFromEvent,
  toSourceResult,
  buildTextResult,
  textSummaryForAggregate,
  textGroups,
  auditSourceOf,
  enabledSources,
};
