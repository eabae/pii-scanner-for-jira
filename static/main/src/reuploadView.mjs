// 같은 이름 재업로드 증감 표시 — 순수 함수 (테스트: tests/reuploadDiff.test.js), 결정 19.
// diff: { prevAttachmentId, prevScannedAt, changes: [{ id, name, delta }], unchanged } — 건수만, 값 없음.

const sign = (n) => (n > 0 ? `+${n}` : `−${Math.abs(n)}`);

/**
 * 배지 문구. label(id, name): 유형 이름 번역.
 * 반환: null(직전 파일 없음) | { unchanged, plus, minus, parts: ['주민등록번호 +2', …] }
 */
export function diffView(diff, label = (id, name) => name || id) {
  if (!diff || !diff.prevAttachmentId) return null;
  const changes = Array.isArray(diff.changes) ? diff.changes.filter((c) => c && Number.isInteger(c.delta) && c.delta !== 0) : [];
  const plus = changes.filter((c) => c.delta > 0).reduce((n, c) => n + c.delta, 0);
  const minus = changes.filter((c) => c.delta < 0).reduce((n, c) => n - c.delta, 0);
  return {
    unchanged: changes.length === 0,
    plus,
    minus,
    parts: changes.map((c) => `${label(c.id, c.name)} ${sign(c.delta)}`),
  };
}

/** 짧은 배지: '+2 −1' (늘어난 것·줄어든 것만) */
export function diffShort(view) {
  if (!view || view.unchanged) return '';
  return [view.plus ? `+${view.plus}` : '', view.minus ? `−${view.minus}` : ''].filter(Boolean).join(' ');
}

/** CSV 셀: 'rrn:+2;email:-1' 또는 'unchanged' (직전 파일이 없으면 빈 칸) */
export function diffCsv(diff) {
  if (!diff || !diff.prevAttachmentId) return '';
  const changes = Array.isArray(diff.changes) ? diff.changes : [];
  return changes.length ? changes.map((c) => `${c.id}:${c.delta > 0 ? '+' : ''}${c.delta}`).join(';') : 'unchanged';
}
