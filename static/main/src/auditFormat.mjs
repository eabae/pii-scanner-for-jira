// 감사 로그 화면용 순수 함수 (테스트: tests/auditFormat.test.js)
import { diffCsv } from './reuploadView.mjs';
// 이벤트에는 건수만 있다. CSV도 건수만 내보낸다.

/** 'RRN 2, Email 1' — label(id, name)으로 번역한 이름 + 건수, 많은 순 */
export function findingsSummary(patterns, label = (id, name) => name || id, max = 3) {
  const list = (Array.isArray(patterns) ? patterns : [])
    .filter((p) => p && Number(p.count) > 0)
    .slice()
    .sort((a, b) => Number(b.count) - Number(a.count));
  const head = list.slice(0, max).map((p) => `${label(p.id, p.name)} ${Number(p.count)}`);
  const rest = list.length - head.length;
  return rest > 0 ? `${head.join(', ')} +${rest}` : head.join(', ');
}

/** 위험도 요약: 'H2 M0 L1' 대신 번역 라벨을 받아 'High 2, Low 1' (0은 생략) */
export function severitySummary(ev, label = (s) => s) {
  return ['high', 'medium', 'low']
    .filter((s) => Number(ev?.[s]) > 0)
    .map((s) => `${label(s)} ${Number(ev[s])}`)
    .join(', ');
}

/** CSV 셀: 따옴표·쉼표·줄바꿈 처리 + 스프레드시트 수식 주입 방지(=,+,-,@로 시작하면 ' 붙임) */
export function csvCell(value) {
  if (value === null || value === undefined) return '';
  let s = String(value);
  if (/^[=+\-@\t\r]/.test(s)) s = `'${s}`;
  return /[",\r\n]/.test(s) ? `"${s.replace(/"/g, '""')}"` : s;
}

export const CSV_COLUMNS = [
  'time', 'projectKey', 'issueKey', 'source', 'commentId', 'attachmentId', 'fileName', 'actorId', 'actorName', 'trigger', 'result',
  'partial', 'errorCode', 'total', 'high', 'medium', 'low', 'patterns', 'action', 'exceptionType', 'previousTotal', 'reuploadDiff',
];

/**
 * 이벤트 → CSV 문자열 (UTF-8 BOM 포함: 엑셀 한글 깨짐 방지)
 * patterns 열은 'id:count;id:count' — 값은 없다.
 */
export function toCsv(events, { actorNames = {} } = {}) {
  const rows = [CSV_COLUMNS.join(',')];
  for (const e of events || []) {
    const patterns = (e.patterns || []).map((p) => `${p.id}:${Number(p.count) || 0}`).join(';');
    rows.push([
      e.at, e.projectKey, e.issueKey, e.source || 'attachment', e.commentId, e.attachmentId, e.fileName, e.actor, actorNames[e.actor] || '',
      e.trigger, e.result, e.partial ? 'true' : 'false', e.errorCode, e.total ?? 0, e.high ?? 0, e.medium ?? 0, e.low ?? 0,
      patterns, e.action || '', e.exceptionType || '', e.previousTotal ?? '', diffCsv(e.diff),
    ].map(csvCell).join(','));
  }
  return '﻿' + rows.join('\r\n') + '\r\n';
}

/** 날짜 입력(YYYY-MM-DD, 로컬 시간) → 그날 0시 / 다음날 0시 - 1ms (ms) */
export function dayStart(dateStr) {
  if (!/^\d{4}-\d{2}-\d{2}$/.test(dateStr || '')) return null;
  const [y, m, d] = dateStr.split('-').map(Number);
  return new Date(y, m - 1, d).getTime();
}
export function dayEnd(dateStr) {
  const s = dayStart(dateStr);
  return s === null ? null : s + 24 * 60 * 60 * 1000 - 1;
}
