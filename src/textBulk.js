/**
 * 본문 스캔 일괄·백필 도우미 — 순수 함수 (node:test로 테스트)
 */
const { normalizeProjectKey } = require('./agentInput');

const MAX_TEXT_BULK = 10;          // 리졸버 한 번에 이슈 10개
const TEXT_BULK_CONCURRENCY = 2;   // 동시 2개 (Jira 요청 한도 고려)
const QUEUE_BATCH = 50;            // Queue.push 한 번에 최대 50건
const BACKFILL_SPACING = { perIssues: 10, seconds: 5 }; // 이슈 10개마다 5초씩 늦게 시작
const MAX_DELAY_SECONDS = 900;     // Forge 큐 지연 한도

/**
 * 프로젝트 목록 화면 JQL. withText면 본문 스캔 결과(pii-scan.textTotal 인덱스)가 있는 이슈도 포함한다.
 * projectKey는 normalizeProjectKey를 통과한 값만 넣는다(따옴표·연산자 주입 방지). 통과 못 하면 null.
 */
function projectListJql(projectKey, { withText = true } = {}) {
  const key = normalizeProjectKey(projectKey);
  if (!key) return null;
  const cond = withText
    ? '(attachments IS NOT EMPTY OR issue.property[pii-scan].textTotal > 0)'
    : 'attachments IS NOT EMPTY';
  return `project = "${key}" AND ${cond} ORDER BY updated DESC`;
}

/**
 * 백필 큐 이벤트 묶음. 이슈마다 { body: { type:'text', issueId, changed:null, trigger:'backfill', actor }, delayInSeconds }.
 * 시작 시각을 나눠 Jira 요청 한도를 넘지 않게 한다(최대 900초 지연, 그 뒤로는 같은 지연).
 */
function buildBackfillBatches(issueIds, { actor } = {}) {
  const ids = [...new Set((issueIds || []).map(String).filter((id) => /^[0-9]{1,19}$/.test(id)))];
  const events = ids.map((issueId, i) => ({
    body: { type: 'text', issueId, changed: null, trigger: 'backfill', reason: 'backfill', ...(actor ? { actor } : {}) },
    delayInSeconds: Math.min(MAX_DELAY_SECONDS, Math.floor(i / BACKFILL_SPACING.perIssues) * BACKFILL_SPACING.seconds),
  }));
  const batches = [];
  for (let i = 0; i < events.length; i += QUEUE_BATCH) batches.push(events.slice(i, i + QUEUE_BATCH));
  return batches;
}

// ─── 보고서의 "미검사 항목 먼저 검사" (결정 34) ───
const MAX_QUEUE_FILES = 200;        // 한 번에 대기열에 넣는 미검사 첨부파일 상한
const MAX_QUEUE_TEXT = 2000;        // 미검사 이슈 본문 상한 (프로젝트 검색 상한과 같다)
const FILE_SPACING = { perFiles: 5, seconds: 10 }; // 파일 5개마다 10초씩 늦게 시작 (다운로드·추출이 본문보다 무겁다)

/**
 * 미검사 첨부파일 큐 이벤트 묶음. 기존 첨부파일 큐 작업(type 없음)과 같은 모양에 trigger·actor만 더한다.
 * trigger 'backfill' 작업은 댓글을 쓰지 않고, 감사 로그에 누른 사람(actor)·'backfill'로 남는다.
 */
function buildAttachmentScanBatches(files, { actor } = {}) {
  const seen = new Set();
  const list = [];
  for (const f of files || []) {
    const attachmentId = String((f && f.attachmentId) || '');
    const issueId = String((f && f.issueId) || '');
    if (!/^[0-9]{1,19}$/.test(attachmentId) || !/^[0-9]{1,19}$/.test(issueId) || seen.has(attachmentId)) continue;
    seen.add(attachmentId);
    const size = Number(f && f.size);
    list.push({
      attachmentId, issueId, fileName: String((f && f.fileName) || '').slice(0, 255),
      ...(f && f.size !== undefined && f.size !== null && Number.isFinite(size) && size >= 0 ? { size } : {}),
    });
  }
  const events = list.map((f, i) => ({
    body: { ...f, trigger: 'backfill', reason: 'report_unscanned', ...(actor ? { actor } : {}) },
    delayInSeconds: Math.min(MAX_DELAY_SECONDS, Math.floor(i / FILE_SPACING.perFiles) * FILE_SPACING.seconds),
  }));
  const batches = [];
  for (let i = 0; i < events.length; i += QUEUE_BATCH) batches.push(events.slice(i, i + QUEUE_BATCH));
  return batches;
}

module.exports = { MAX_QUEUE_FILES, MAX_QUEUE_TEXT, buildAttachmentScanBatches, MAX_TEXT_BULK, TEXT_BULK_CONCURRENCY, QUEUE_BATCH, MAX_DELAY_SECONDS, projectListJql, buildBackfillBatches };
