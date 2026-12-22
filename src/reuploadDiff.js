/**
 * 같은 이름 재업로드 건수 비교 — 순수 함수 (Forge API 없음, node:test로 테스트). 결정 19.
 *
 * - "같은 파일": 같은 이슈 안에서 파일 이름이 완전히 같은(대소문자·공백 포함) 첨부파일. 다른 이슈는 비교하지 않는다.
 * - 새 파일이 스캔되면 같은 이름 중 "직전 파일"(첨부파일 ID가 이 파일보다 작은 것 중 가장 큰 것)의 유형별 건수와 비교한다.
 *   직전 파일이 이미 지워졌어도 비교할 수 있게 이름별 최근 결과(유형별 건수만)를 이슈 속성 'pii-scan-versions'에 남긴다.
 * - 이미 저장 중인 파일별·유형별 건수만 쓴다. 탐지 값·마스킹 값·위치는 저장하지도 비교하지도 않는다(결정 1).
 * - 비교할 수 있는 결과는 'findings'·'clean'뿐이다(오류·검사 안 됨은 건수를 모르므로 비교하지 않는다).
 */

const { strings, patternName } = require('./commentText');

const VERSIONS_PROP_KEY = 'pii-scan-versions'; // 'pii-scan-file-'로 시작하면 파일 결과로 오인되므로 다른 접두사를 쓴다
const MAX_VERSIONS_PER_NAME = 3;
const MAX_NAMES = 60;
const MAX_PROP_BYTES = 24 * 1024; // 이슈 속성 32KB 안쪽
const MAX_FILE_NAME = 255;
const COMPARABLE = ['findings', 'clean'];
const NUMERIC_ID_RE = /^[0-9]{1,19}$/;
const PATTERN_ID_RE = /^[A-Za-z0-9:._-]{1,80}$/;

function count(n) {
  const v = Number(n);
  return Number.isFinite(v) && v > 0 ? Math.floor(v) : 0;
}

const idNum = (id) => (NUMERIC_ID_RE.test(String(id)) ? BigInt(String(id)) : null);
const cmpId = (a, b) => {
  const x = idNum(a); const y = idNum(b);
  if (x === null || y === null) return 0;
  return x < y ? -1 : x > y ? 1 : 0;
};

/** 파일 결과 → { counts: { patternId: n }, names: { patternId: name } } (비교할 수 없으면 null) */
function countsOf(summary) {
  if (!summary || !COMPARABLE.includes(summary.status)) return null;
  const counts = {};
  const names = {};
  for (const [id, p] of Object.entries(summary.byPattern || {})) {
    if (!PATTERN_ID_RE.test(id)) continue;
    const c = count(p && p.count);
    if (!c) continue;
    counts[id] = c;
    names[id] = String((p && p.name) || id).slice(0, 80);
  }
  return { counts, names };
}

/** 저장된 versions 값 정리: { names: { fileName: [{ id, counts, names, total, scannedAt }] } } */
function normalizeVersions(value) {
  const out = { v: 1, names: {} };
  const src = value && typeof value === 'object' && value.names && typeof value.names === 'object' ? value.names : {};
  for (const [name, list] of Object.entries(src)) {
    if (!name || name.length > MAX_FILE_NAME || !Array.isArray(list)) continue;
    const clean = list
      .filter((x) => x && NUMERIC_ID_RE.test(String(x.id)) && x.counts && typeof x.counts === 'object')
      .map((x) => ({
        id: String(x.id),
        counts: Object.fromEntries(Object.entries(x.counts).filter(([k, n]) => PATTERN_ID_RE.test(k) && count(n)).map(([k, n]) => [k, count(n)])),
        names: Object.fromEntries(Object.entries(x.names || {}).filter(([k]) => PATTERN_ID_RE.test(k)).map(([k, n]) => [k, String(n).slice(0, 80)])),
        scannedAt: typeof x.scannedAt === 'string' ? x.scannedAt.slice(0, 40) : null,
      }));
    if (clean.length) out.names[name] = clean;
  }
  return out;
}

/**
 * 직전 파일 찾기.
 * - liveFiles: 지금 집계(pii-scan.files) — { attachmentId: 파일 결과 }. 이 기능 전에 스캔된 파일도 비교된다.
 * - versions: pii-scan-versions 값 — 지운 파일의 결과도 남아 있다.
 * 반환: { attachmentId, scannedAt, counts, names } | null
 */
function findPrevious({ attachmentId, fileName, liveFiles = {}, versions = null }) {
  if (!fileName || !NUMERIC_ID_RE.test(String(attachmentId))) return null;
  const candidates = new Map();
  for (const v of normalizeVersions(versions).names[fileName] || []) {
    candidates.set(v.id, { attachmentId: v.id, scannedAt: v.scannedAt, counts: v.counts, names: v.names });
  }
  for (const [id, f] of Object.entries(liveFiles || {})) {
    if (!f || f.fileName !== fileName || !NUMERIC_ID_RE.test(id)) continue;
    const c = countsOf(f);
    if (c) candidates.set(id, { attachmentId: id, scannedAt: f.scannedAt || null, ...c }); // 살아 있는 파일의 최신 결과가 우선
  }
  let best = null;
  for (const c of candidates.values()) {
    if (cmpId(c.attachmentId, attachmentId) >= 0) continue; // 이 파일보다 나중(또는 같은) 파일은 직전이 아니다
    if (!best || cmpId(c.attachmentId, best.attachmentId) > 0) best = c;
  }
  return best;
}

/**
 * 직전 파일과 새 파일의 유형별 증감.
 * 반환: { prevAttachmentId, prevScannedAt, changes: [{ id, name, delta }], unchanged } | null
 */
function buildDiff(previous, summary) {
  const next = countsOf(summary);
  if (!previous || !next) return null;
  const ids = new Set([...Object.keys(previous.counts || {}), ...Object.keys(next.counts)]);
  const changes = [];
  for (const id of ids) {
    const delta = count(next.counts[id]) - count(previous.counts?.[id]);
    if (delta !== 0) changes.push({ id, name: next.names[id] || previous.names?.[id] || id, delta });
  }
  changes.sort((a, b) => Math.abs(b.delta) - Math.abs(a.delta) || b.delta - a.delta || a.id.localeCompare(b.id));
  return {
    prevAttachmentId: String(previous.attachmentId),
    prevScannedAt: previous.scannedAt || null,
    changes,
    unchanged: changes.length === 0,
  };
}

/** 새 결과를 이름별 기록에 넣는다(이름마다 최근 3개, 최대 60개 이름, 24KB 안쪽). 비교할 수 없는 결과는 넣지 않는다. */
function updateVersions(versions, { attachmentId, fileName, summary }) {
  const out = normalizeVersions(versions);
  const c = countsOf(summary);
  if (!c || !fileName || fileName.length > MAX_FILE_NAME || !NUMERIC_ID_RE.test(String(attachmentId))) return out;
  const list = (out.names[fileName] || []).filter((x) => x.id !== String(attachmentId));
  list.push({ id: String(attachmentId), counts: c.counts, names: c.names, scannedAt: summary.scannedAt || null });
  list.sort((a, b) => cmpId(b.id, a.id));
  out.names[fileName] = list.slice(0, MAX_VERSIONS_PER_NAME);
  // 오래된 이름부터 뺀다(가장 최근 첨부파일 ID 기준)
  const newest = (name) => out.names[name][0].id;
  let names = Object.keys(out.names).sort((a, b) => cmpId(newest(b), newest(a)));
  if (names.length > MAX_NAMES) {
    for (const n of names.slice(MAX_NAMES)) delete out.names[n];
    names = names.slice(0, MAX_NAMES);
  }
  while (JSON.stringify(out).length > MAX_PROP_BYTES && names.length > 1) delete out.names[names.pop()];
  return out;
}

/** 증감 문구 조각: '주민등록번호 +2, 이메일 −1' (빼기는 U+2212) */
function formatChanges(diff, nameOf = (c) => c.name) {
  if (!diff) return '';
  return diff.changes.map((c) => `${nameOf(c)} ${c.delta > 0 ? '+' : '−'}${Math.abs(c.delta)}`).join(', ');
}

/**
 * 앱 알림 댓글 한 줄. 패턴 이름은 댓글 언어로(ID 기준).
 * en: 'New version of a.xlsx (vs. previous file with the same name): Email address +2' / '… no change'
 * ko: '계약서.xlsx 새 버전(같은 이름의 직전 파일 대비): 주민등록번호 +2, 이메일 −1' / '… 변화 없음'
 */
function formatDiffCommentLine(fileName, diff, lang) {
  if (!diff) return null;
  const s = strings(lang);
  return s.diffLine(fileName, diff.unchanged ? s.unchanged : formatChanges(diff, (c) => patternName(c.id, c.name, lang)));
}

/** 감사 로그용: 유형 ID와 증감만 */
function diffForAudit(diff) {
  if (!diff || !NUMERIC_ID_RE.test(String(diff.prevAttachmentId || ''))) return null;
  return {
    prevAttachmentId: String(diff.prevAttachmentId),
    unchanged: Boolean(diff.unchanged),
    changes: (Array.isArray(diff.changes) ? diff.changes : [])
      .filter((c) => c && PATTERN_ID_RE.test(String(c.id)) && Number.isInteger(c.delta) && c.delta !== 0)
      .slice(0, 60)
      .map((c) => ({ id: String(c.id), name: String(c.name || c.id).slice(0, 80), delta: c.delta })),
  };
}

module.exports = {
  VERSIONS_PROP_KEY,
  MAX_VERSIONS_PER_NAME,
  MAX_NAMES,
  countsOf,
  normalizeVersions,
  findPrevious,
  buildDiff,
  updateVersions,
  formatChanges,
  formatDiffCommentLine,
  diffForAudit,
};
