// 이슈 본문 행 — 순수 함수 (테스트: tests/issueTextRows.test.js)
// 서버 집계(pii-scan.text)에는 건수만 있다. 화면 행도 건수만 쓴다.

/** pii-scan.text 요약 → 표의 scanResult 모양 */
export function textScanResult(text) {
  if (!text || !text.status) return { status: 'unscanned' };
  return {
    status: text.status,
    totalFindings: Number(text.total) || 0,
    bySeverity: text.bySeverity || null,
    byPattern: text.byPattern || {},
    error: text.error || null,
    scannedAt: text.scannedAt || null,
    sources: { summary: text.summary, description: text.description, comments: text.comments },
    commentsWithFindings: Number(text.commentsWithFindings) || 0,
    off: Array.isArray(text.off) ? text.off : [],
    ...(typeof text.policy === 'string' ? { policy: text.policy } : {}),
    ...(text.exception ? { exception: text.exception } : {}),
  };
}

/**
 * '요약 0 · 설명 2 · 댓글 1' — 결과가 있는 소스만(null은 스캔한 적 없음).
 * off: 지금 꺼진 소스 목록(현재 설정). 꺼진 소스는 offLabel로 감싼다(예: '설명 2 (꺼짐)').
 */
export function textSourceLine(scanResult, label = (k) => k, { off = null, offLabel = (s) => `${s} (off)` } = {}) {
  const src = scanResult && scanResult.sources;
  if (!src) return '';
  const offSet = new Set(off || scanResult.off || []);
  return ['summary', 'description', 'comments']
    .filter((k) => src[k] !== null && src[k] !== undefined)
    .map((k) => {
      const part = `${label(k)} ${Number(src[k]) || 0}`;
      return offSet.has(k) ? offLabel(part) : part;
    })
    .join(' · ');
}

/**
 * 이슈 순서대로 [본문 행, 그 이슈의 첨부파일...]. 본문 행이 없는 이슈의 파일은 원래 순서로 뒤에 붙인다.
 * files: { issueId } 행, textRows: { issueId } 행 (이슈 검색 순서)
 */
export function mergeTextRows(files, textRows) {
  const byIssue = new Map();
  for (const f of files || []) {
    const k = String(f.issueId);
    if (!byIssue.has(k)) byIssue.set(k, []);
    byIssue.get(k).push(f);
  }
  const out = [];
  const seen = new Set();
  for (const tr of textRows || []) {
    const k = String(tr.issueId);
    out.push(tr, ...(byIssue.get(k) || []));
    seen.add(k);
  }
  for (const f of files || []) if (!seen.has(String(f.issueId))) out.push(f);
  return out;
}
