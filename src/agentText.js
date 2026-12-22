/**
 * Rovo 에이전트 요약용 — 이슈 본문 탐지 집계 (순수 함수, 건수만)
 * texts: 이슈마다 pii-scan 집계의 text 요약(textSummaryForAggregate) 또는 null
 * findingsByType: [{ patternId, type(영어 이름·커스텀 룰은 룰 이름), count, issues }] (결정 25)
 * targets: 현재 스캔 대상. 끈 소스는 건수에서 빼고 scanTargetsOff에 이름을 넣는다(결정 15).
 */
const { normalizeScanTargets, TEXT_TARGETS } = require('./scanTargets');
const { addTypeCounts, sortedTypes } = require('./agentViews');

function summarizeIssueText(texts, targets = null) {
  const on = normalizeScanTargets(targets || {});
  const off = TEXT_TARGETS.filter((k) => !on[k]);
  if (off.length === TEXT_TARGETS.length) {
    return { scanTargetOff: true, scanTargetsOff: off, note: 'Issue text scanning (summary, description, comments) is turned off by a Jira admin. Stored results are not counted.' };
  }
  let issuesScanned = 0;
  let issuesWithFindings = 0;
  let issuesWithErrors = 0;
  let issuesExcepted = 0;
  const bySource = { summary: 0, description: 0, comments: 0 };
  const bySeverity = { high: 0, medium: 0, low: 0 };
  const byType = {};
  for (const t of texts || []) {
    if (!t || !t.status || t.status === 'off' || t.status === 'unscanned') continue;
    issuesScanned++;
    if (t.exception) { issuesExcepted++; continue; } // 예외(오탐·허용): 건수에 넣지 않는다 (결정 17)
    if (t.status === 'error') { issuesWithErrors++; continue; }
    if (t.status !== 'findings') continue;
    issuesWithFindings++;
    for (const k of Object.keys(bySource)) if (on[k]) bySource[k] += Number(t[k]) || 0;
    for (const k of Object.keys(bySeverity)) bySeverity[k] += Number(t.bySeverity?.[k]) || 0;
    addTypeCounts(byType, t.byPattern, 'issues'); // 패턴 ID + 영어 이름 (결정 25)
  }
  for (const k of off) delete bySource[k];
  return {
    ...(off.length ? { scanTargetsOff: off } : {}),
    issuesScanned,
    issuesWithFindings,
    issuesWithErrors,
    issuesExcepted,
    findingsBySource: bySource,
    findingsBySeverity: bySeverity,
    findingsByType: sortedTypes(byType),
  };
}

module.exports = { summarizeIssueText };
