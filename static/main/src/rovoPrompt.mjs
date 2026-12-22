// "Ask Rovo" 버튼: Rovo 채팅을 이 앱의 PII Scanner 에이전트와 미리 채운 질문으로 연다 (decisions.md 28).
// - 질문에는 프로젝트 키·이슈 키·파일 이름·유형 이름·건수·기간만 넣는다. 탐지 값(원문·마스킹)은 넣지 않는다(결정 1).
//   이 모듈의 함수는 마스킹 값 필드(masked)를 읽지도 않는다.
// - 문구는 en.json/ko.json의 rovo.prompt.*에 있고, 여기서는 넣을 값만 만든다(i18n의 t를 받아 쓴다).
// React·DOM·bridge 의존이 없어 .mjs로 두고 node:test에서 바로 import한다 (tests/rovoPrompt.test.js).

// manifest.yml rovo:agent의 key·name과 같아야 한다. bridge가 둘 다 30자 넘으면 거절한다.
export const ROVO_AGENT_KEY = 'pii-scanner';
export const ROVO_AGENT_NAME = 'PII Scanner';

const PROJECT_KEY_RE = /^[A-Z][A-Z0-9_]{0,99}$/;
const ISSUE_KEY_RE = /^[A-Z][A-Z0-9_]{0,99}-[1-9][0-9]*$/;
const DATE_RE = /^\d{4}-\d{2}-\d{2}$/;
const MAX_FILE_NAME = 120;
const MAX_TYPES = 10;

const projectKeyOf = (v) => (typeof v === 'string' && PROJECT_KEY_RE.test(v) ? v : null);
const issueKeyOf = (v) => (typeof v === 'string' && ISSUE_KEY_RE.test(v) ? v : null);
const dateOf = (v) => (typeof v === 'string' && DATE_RE.test(v) ? v : null);

/** rovo.open()에 넘길 값 (ForgeAgentPayload) */
export function rovoOpenPayload(prompt) {
  return { type: 'forge', agentKey: ROVO_AGENT_KEY, agentName: ROVO_AGENT_NAME, prompt: String(prompt || '') };
}

/** 줄바꿈·제어 문자를 공백으로, 길면 자른다 (파일 이름은 사용자가 정한 값이라 질문 한 줄을 깨지 않게) */
function oneLine(s, max) {
  const v = String(s ?? '').replace(/[\u0000-\u001f\u007f]+/g, ' ').replace(/\s+/g, ' ').trim();
  return v.length > max ? `${v.slice(0, max - 1)}…` : v;
}

/** 기간 문구. 둘 다 있으면 "from – to", 아니면 빈 문자열 */
function periodOf(t, from, to) {
  const f = dateOf(from);
  const e = dateOf(to);
  if (f && e) return t('rovo.period', { from: f, to: e });
  return '';
}

/** 준수 보고서: 프로젝트 보고서 요약 + 먼저 처리할 위험 3가지 */
export function reportPrompt(t, { projectKey, from, to } = {}) {
  const key = projectKeyOf(projectKey);
  if (!key) return null;
  const period = periodOf(t, from, to);
  return period ? t('rovo.prompt.report', { projectKey: key, period }) : t('rovo.prompt.reportNoPeriod', { projectKey: key });
}

/**
 * 여러 프로젝트 준수 보고서: 고른 프로젝트들 가운데 어디부터 처리할지와 이유 (결정 33).
 * 프로젝트 키만 넣는다(형식이 틀린 키는 버리고, 최대 MAX_PROMPT_PROJECTS개). 키가 없으면 null.
 */
export const MAX_PROMPT_PROJECTS = 20;
export function multiReportPrompt(t, { projectKeys, from, to } = {}) {
  const keys = [...new Set((Array.isArray(projectKeys) ? projectKeys : []).map(projectKeyOf).filter(Boolean))].slice(0, MAX_PROMPT_PROJECTS);
  if (keys.length === 0) return null;
  const list = keys.join(', ');
  const period = periodOf(t, from, to);
  return period ? t('rovo.prompt.multiReport', { projectKeys: list, period }) : t('rovo.prompt.multiReportNoPeriod', { projectKeys: list });
}

/** 감사 로그: 기간 중 고위험 탐지가 늘어난 이슈와 원인 */
export function auditPrompt(t, { projectKey, from, to } = {}) {
  const key = projectKeyOf(projectKey);
  if (!key) return null;
  const period = periodOf(t, from, to);
  return period ? t('rovo.prompt.audit', { projectKey: key, period }) : t('rovo.prompt.auditRecent', { projectKey: key });
}

/**
 * 탐지 목록 → "유형 ×건수" 목록 (건수 많은 순, 최대 10개). 값(masked)은 읽지 않는다.
 * typeLabel(patternId, patternName): 화면 언어의 유형 이름
 */
export function typeCountList(findings, typeLabel) {
  const counts = new Map();
  for (const f of findings || []) {
    if (!f) continue;
    const id = String(f.patternId || f.patternName || '');
    if (!id) continue;
    const cur = counts.get(id) || { id, name: f.patternName, count: 0 };
    cur.count += 1;
    counts.set(id, cur);
  }
  return [...counts.values()]
    .sort((a, b) => b.count - a.count || a.id.localeCompare(b.id))
    .slice(0, MAX_TYPES)
    .map((c) => `${oneLine(typeLabel ? typeLabel(c.id, c.name) : (c.name || c.id), 60)} ×${c.count}`);
}

/**
 * 파일 상세: 탐지된 유형이 PIPA/GDPR/CCPA/APPI상 어떤 의무와 관련되는지.
 * isText면 파일이 아니라 이슈 본문(요약·설명·댓글)이다.
 */
export function detailPrompt(t, { issueKey, fileName, isText = false, findings, typeLabel } = {}) {
  const key = issueKeyOf(issueKey);
  const types = typeCountList(findings, typeLabel);
  if (!key || types.length === 0) return null;
  const list = types.join(', ');
  if (isText) return t('rovo.prompt.detailText', { issueKey: key, types: list });
  const name = oneLine(fileName, MAX_FILE_NAME);
  if (!name) return null;
  return t('rovo.prompt.detailFile', { issueKey: key, fileName: name, types: list });
}
