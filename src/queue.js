/**
 * 비동기 스캔 큐 핸들러
 * - 첨부파일 작업(type 없음): 다운로드 → 텍스트 추출 → PII 스캔 → 이슈 속성에 건수만 저장 → 탐지 시 댓글(건수만)
 * - 본문 작업(type: 'text'): 이슈 요약·설명·댓글을 다시 스캔 → pii-scan-text + 집계 (건수만)
 * - 집계 작업(type: 'reaggregate'): 스캔 대상 설정이 바뀐 뒤 이슈 집계(pii-scan)만 다시 쓴다 (다시 스캔하지 않음)
 * - 집계 검색 작업(type: 'reaggregate_scan'): 결과가 있는 이슈를 한 쪽(100개)씩 찾아 집계 작업을 넣고 다음 쪽을 넣는다
 * 끈 스캔 대상의 작업은 큐에서 한 번 더 건너뛴다(트리거 뒤에 설정이 바뀌었을 수 있음, 결정 15).
 * 이벤트에는 사용자 컨텍스트가 없으므로 앱 권한(asApp)으로 실행한다.
 * Jira가 429(요청 한도)를 돌려주면 InvocationError로 나중에 다시 시도한다.
 */
import api, { route } from '@forge/api';
import { InvocationError, InvocationErrorCode, Queue } from '@forge/events';
import { toStoredError } from './errorCodes';
import { scanAndRecord, saveFileSummary, rebuildAggregateWithRetry } from './scanService';
import { getSettings } from './settings';
import { isTargetOn, buildReaggregateBatches, MAX_REAGGREGATE_PAGES, REAGGREGATE_JQL } from './scanTargets';
import { scanIssueText } from './textScanService';
import { recordScanEvent } from './audit';
import { APP_ACTOR } from './auditEvent';

const scanQueue = new Queue({ key: 'pii-scan-queue' });

function isRateLimited(err) {
  return /\(429\)|status=429|rate.?limit/i.test(String(err?.message || err));
}

async function handleText(body, retryCount) {
  const { issueId, changed, reason } = body;
  const trigger = body.trigger === 'backfill' ? 'backfill' : 'auto';
  try {
    const res = await scanIssueText({
      issueIdOrKey: issueId,
      changed: Array.isArray(changed) ? changed : null,
      // 백필(프로젝트 전체)은 댓글을 쓰지 않는다
      comment: trigger === 'auto',
      // 데모 데이터 작업: 데모 이슈에 새 알림 댓글을 다는 유일한 작업 (결정 41)
      demoJob: reason === 'demo',
      audit: { trigger, actor: body.actor || APP_ACTOR },
    });
    console.log(`[PII Scanner] Text scan done: issue=${issueId} reason=${reason || trigger} → ${res.ok ? `${res.result.status} (${res.result.total})` : res.code}`);
  } catch (err) {
    console.error(`[PII Scanner] Text scan error: issue=${issueId}`, err.message);
    if (isRateLimited(err) && retryCount < 4) {
      return new InvocationError({
        retryAfter: 30 * (retryCount + 1),
        retryReason: InvocationErrorCode.FUNCTION_UPSTREAM_RATE_LIMITED,
        retryData: { issueId },
      });
    }
  }
  return undefined;
}

/** 설정이 또 바뀌었으면(gen이 다르면) 이 작업은 멈춘다. 새 설정 저장이 새 작업을 넣었다. */
async function isCurrentGen(gen) {
  if (!gen) return true;
  return (await getSettings()).updatedAt === gen;
}

async function handleReaggregate(body, retryCount) {
  const issueId = String(body.issueId || '');
  if (!/^[0-9]{1,19}$/.test(issueId)) return undefined;
  try {
    await rebuildAggregateWithRetry(issueId);
  } catch (err) {
    console.error(`[PII Scanner] Reaggregate failed: issue=${issueId}`, err.message);
    if (isRateLimited(err) && retryCount < 4) {
      return new InvocationError({ retryAfter: 30 * (retryCount + 1), retryReason: InvocationErrorCode.FUNCTION_UPSTREAM_RATE_LIMITED, retryData: { issueId } });
    }
  }
  return undefined;
}

async function handleReaggregateScan(body) {
  const page = Number(body.page) || 0;
  if (page >= MAX_REAGGREGATE_PAGES || !(await isCurrentGen(body.gen))) return undefined;
  const jql = REAGGREGATE_JQL;
  const token = typeof body.nextPageToken === 'string' ? body.nextPageToken : null;
  const response = token
    ? await api.asApp().requestJira(route`/rest/api/3/search/jql?jql=${jql}&maxResults=100&fields=id&nextPageToken=${token}`, { headers: { Accept: 'application/json' } })
    : await api.asApp().requestJira(route`/rest/api/3/search/jql?jql=${jql}&maxResults=100&fields=id`, { headers: { Accept: 'application/json' } });
  if (!response.ok) {
    console.error(`[PII Scanner] Reaggregate search failed: page=${page} status=${response.status}`);
    return undefined;
  }
  const data = await response.json();
  const ids = (data.issues || []).map((i) => String(i.id));
  for (const batch of buildReaggregateBatches(ids, { gen: body.gen })) await scanQueue.push(batch);
  const next = data.isLast ? null : data.nextPageToken;
  if (next && page + 1 < MAX_REAGGREGATE_PAGES) {
    // 다음 쪽은 이번 쪽 작업이 대부분 끝난 뒤 시작하게 늦춘다 (이슈 100개 ≈ 25초)
    await scanQueue.push({ body: { type: 'reaggregate_scan', gen: body.gen, nextPageToken: next, page: page + 1 }, delayInSeconds: 30 });
  }
  console.log(`[PII Scanner] Reaggregate page ${page}: queued ${ids.length} issues${next ? ', more pages' : ''}`);
  return undefined;
}

export const handler = async (event) => {
  const body = event.body || {};
  const retryCount = event.retryContext?.retryCount || 0;
  if (body.type === 'text') return handleText(body, retryCount);
  if (body.type === 'reaggregate') return handleReaggregate(body, retryCount);
  if (body.type === 'reaggregate_scan') return handleReaggregateScan(body);

  const { attachmentId, issueId, fileName, size } = body;
  // 보고서의 "미검사 항목 먼저 검사"(결정 34)는 trigger 'backfill' + 누른 사람 actor. 댓글은 쓰지 않는다(본문 백필과 같다).
  const backfill = body.trigger === 'backfill';
  const trigger = backfill ? 'backfill' : 'auto';
  const actor = (backfill && typeof body.actor === 'string' && body.actor) || APP_ACTOR;
  console.log(`[PII Scanner] Queue processing: ${fileName} (attachment ${attachmentId}, issue ${issueId})`);
  if (!isTargetOn(await getSettings(), 'attachments')) {
    console.log(`[PII Scanner] Attachment scan target is off, skipping queued job for ${attachmentId}`);
    return undefined;
  }

  try {
    const { summary, skipped } = await scanAndRecord({
      attachmentId,
      fileName,
      size, // 이벤트·보고서 작업에 실린 Jira 메타데이터 크기. 5MB를 넘으면 받지 않는다 (결정 38)
      issueIdOrKey: issueId,
      asUser: false,
      comment: !backfill,
      audit: { trigger, actor },
    });
    if (skipped) return undefined; // 그 사이 첨부파일 대상이 꺼졌다
    console.log(`[PII Scanner] Queue done: ${fileName} → ${summary.status} (${summary.totalFindings || 0} findings)`);
  } catch (err) {
    console.error(`[PII Scanner] Queue error for ${fileName}:`, err.message, err.stack);
    // 예외 원문은 이슈 속성에 저장하지 않는다 — 허용 목록의 코드만, 나머지는 scan_failed (결정 40)
    const errorSummary = {
      fileName,
      status: 'error',
      error: toStoredError(err && err.message),
      scannedAt: new Date().toISOString(),
    };
    await saveFileSummary(issueId, attachmentId, errorSummary)
      .catch((e) => console.error('[PII Scanner] Failed to record error state:', e.message));
    // 감사 로그에도 오류 코드만 남는다 (auditEvent.toErrorCode)
    await recordScanEvent({ summary: errorSummary, issueIdOrKey: issueId, attachmentId, fileName, actor, trigger });
  }
  return undefined;
};
