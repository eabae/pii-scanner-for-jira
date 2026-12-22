/**
 * 감사 로그 — Forge KVS 커스텀 엔티티 'audit-event' (@forge/kvs)
 *
 * - 추가만 한다(append-only). 앱 코드에 이벤트를 고치는 경로는 없고, 보관 기간이 지난 것만 지운다.
 * - 탐지된 값은 넣지 않는다. 이벤트는 auditEvent.js의 build* 함수로만 만든다 (허용 필드만, 건수만).
 * - 인덱스 (manifest app.storage.entities):
 *     by-project-ts  partition [projectKey], range [ts]  → 프로젝트별 최신순 조회
 *     by-ts          range [ts]                          → 보관 기간 정리
 *   ts는 15자리 0채움 ms 문자열이다. integer 속성은 32비트라 ms 시각이 들어가지 않는다(결정 16).
 *   저장 값은 선언한 타입 속성만 담고, 나머지 필드는 JSON 문자열 payload 하나로 넣는다(toStoredEvent/fromStoredEvent).
 * - 보관 기간: 쓸 때 TTL(기본 180일)을 붙이고, 하루 한 번 scheduledTrigger가 기간이 지난 것을 한 번 더 지운다.
 * - 기록 실패는 스캔을 막지 않는다 (로그만 남김).
 *
 * 다른 기능에서 쓰는 법 (예: 첨부파일 삭제):
 *   import { recordEvent } from './audit';
 *   await recordEvent('attachment', { action: 'deleted', projectKey, issueKey, issueId, attachmentId, fileName, actor: accountId });
 */
import api, { route } from '@forge/api';
import { kvs, WhereConditions, FilterConditions, Filter, Sort } from '@forge/kvs';
import {
  APP_ACTOR,
  SETTINGS_PARTITION,
  buildScanEvent,
  buildAttachmentEvent,
  buildSettingsEvent,
  buildExceptionEvent,
  buildDemoEvent,
  eventKey,
  retentionCutoff,
  retentionDays,
  canViewProjectAudit,
  normalizeQuery,
  tsString,
  toStoredEvent,
  fromStoredEvent,
  storedEventProblems,
  storedEventShape,
} from './auditEvent';

export const AUDIT_ENTITY = 'audit-event';
const INDEX_BY_PROJECT = 'by-project-ts';
const INDEX_BY_TIME = 'by-ts';
const PAGE_LIMIT = 50;
const MAX_SCAN_PAGES = 5;          // 필터 때문에 빈 페이지가 와도 이 만큼까지 이어 읽는다
const PURGE_BATCH = 50;
const PURGE_TIME_BUDGET_MS = 20_000;

const entity = () => kvs.entity(AUDIT_ENTITY);

/** 보관 기간(일). Forge 환경 변수 AUDIT_RETENTION_DAYS 로 바꿀 수 있다 (1~3650, 기본 180). */
export function getRetentionDays() {
  return retentionDays(process.env.AUDIT_RETENTION_DAYS);
}

async function put(event) {
  const key = eventKey(event);
  const stored = toStoredEvent(event);
  const problems = storedEventProblems(stored);
  if (problems.length) throw new Error(`invalid_audit_event: ${problems.join(', ')} [${storedEventShape(stored)}]`);
  try {
    // 덮어쓰기 금지(추가만) + 보관 기간 TTL
    await entity().set(key, stored, { keyPolicy: 'FAIL_IF_EXISTS', ttl: { value: getRetentionDays(), unit: 'DAYS' } });
  } catch (e) {
    // 거절 이유를 남긴다: KVS 오류 코드·context와 저장 값의 모양(키:타입·길이, 값은 남기지 않음)
    console.warn(`[PII Scanner] Audit set with options failed (${kvsErrorDetail(e)}) shape=[${storedEventShape(stored)}]; retrying without options`);
    // 옵션(keyPolicy·TTL) 없이 다시 쓴다. 키는 시각+무작위라 겹치지 않는다. 정리는 매일 도는 purgeExpiredEvents가 맡는다.
    try {
      await entity().set(key, stored);
    } catch (e2) {
      throw new Error(`${e2.message} (${kvsErrorDetail(e2)}) shape=[${storedEventShape(stored)}]`);
    }
  }
  return event;
}

/** ForgeKvsAPIError → 'code=… status=… context=…' (메시지만으로는 원인을 알 수 없다: "semantic errors") */
function kvsErrorDetail(e) {
  const parts = [];
  if (e?.code) parts.push(`code=${e.code}`);
  if (e?.responseDetails?.status) parts.push(`status=${e.responseDetails.status}`);
  if (e?.context && Object.keys(e.context).length) parts.push(`context=${JSON.stringify(e.context).slice(0, 600)}`);
  if (!parts.length) parts.push(`message=${String(e?.message || e).slice(0, 200)}`);
  return parts.join(' ');
}

/**
 * 이벤트 하나를 기록한다. 실패해도 예외를 던지지 않고 null을 돌려준다.
 * @param {'scan'|'attachment'|'settings'|'exception'|'demo'} kind
 * @param {object} input  build*Event 입력값 (auditEvent.js 참고)
 */
export async function recordEvent(kind, input) {
  try {
    const builders = { scan: buildScanEvent, attachment: buildAttachmentEvent, settings: buildSettingsEvent, exception: buildExceptionEvent, demo: buildDemoEvent };
    const build = builders[kind];
    if (!build) throw new Error(`unknown_event_kind: ${kind}`);
    let event = build(input);
    if (kind !== 'settings' && (!event.projectKey || !event.issueKey)) {
      const issue = await lookupIssue(input.issueKey || input.issueId);
      if (issue) event = build({ ...input, projectKey: issue.projectKey, issueKey: issue.key, issueId: issue.id });
    }
    if (!event.projectKey) {
      console.warn(`[PII Scanner] Audit event skipped: no project for ${kind}`);
      return null;
    }
    return await put(event);
  } catch (e) {
    console.error('[PII Scanner] Audit record failed:', e.message);
    return null;
  }
}

/** 스캔 결과 기록 (scanAndRecord, 큐, 상세 재스캔에서 사용) */
export function recordScanEvent({ summary, issueIdOrKey, attachmentId, fileName, actor, trigger, source, commentId, projectKey, issueKey, issueId }) {
  const isKey = /-/.test(String(issueIdOrKey || ''));
  return recordEvent('scan', {
    summary,
    projectKey,
    issueKey: issueKey || (isKey ? String(issueIdOrKey).toUpperCase() : undefined),
    issueId: issueId || (isKey ? undefined : issueIdOrKey),
    attachmentId,
    fileName,
    actor: actor || APP_ACTOR,
    trigger,
    source,
    commentId,
  });
}

/** 이슈 ID·키 → { id, key, projectKey } (앱 권한) */
async function lookupIssue(issueIdOrKey) {
  if (!issueIdOrKey) return null;
  const response = await api.asApp().requestJira(
    route`/rest/api/3/issue/${String(issueIdOrKey)}?fields=project`,
    { headers: { Accept: 'application/json' } }
  );
  if (!response.ok) return null;
  const data = await response.json();
  return { id: String(data.id), key: data.key, projectKey: data.fields?.project?.key };
}

// ─── 접근 권한 ───

/** 현재 사용자가 프로젝트 감사 로그를 볼 수 있는지: 프로젝트 보기 + (Jira 관리자 또는 프로젝트 관리자) */
export async function canViewAudit(projectKey) {
  try {
    const response = await api.asUser().requestJira(
      route`/rest/api/3/mypermissions?projectKey=${projectKey}&permissions=BROWSE_PROJECTS,ADMINISTER_PROJECTS,ADMINISTER`,
      { headers: { Accept: 'application/json' } }
    );
    if (!response.ok) return false;
    const data = await response.json();
    return canViewProjectAudit(data.permissions);
  } catch {
    return false;
  }
}

// ─── 조회 ───

/**
 * 프로젝트(또는 설정 파티션) 이벤트를 최신순으로 한 페이지.
 * 필터는 Forge가 limit 뒤에 적용하므로 결과가 모자라면 cursor로 몇 페이지 더 읽는다.
 */
export async function queryEvents(partition, rawQuery = {}, { limit = PAGE_LIMIT } = {}) {
  const q = normalizeQuery(rawQuery);
  const events = [];
  let cursor = q.cursor || undefined;
  for (let page = 0; page < MAX_SCAN_PAGES && events.length < limit; page++) {
    let builder = entity().query()
      .index(INDEX_BY_PROJECT, { partition: [partition] })
      .where(WhereConditions.between(tsString(q.from), tsString(q.to)))
      .sort(Sort.DESC);
    const filters = [];
    if (q.result === 'partial') filters.push(['partial', FilterConditions.equalTo(true)]);
    else if (q.result) filters.push(['result', FilterConditions.equalTo(q.result)]);
    if (q.trigger) filters.push(['trigger', FilterConditions.equalTo(q.trigger)]);
    if (q.actor) filters.push(['actor', FilterConditions.equalTo(q.actor)]);
    if (filters.length) {
      let f = new Filter();
      for (const [field, cond] of filters) f = f.and(field, cond);
      builder = builder.filters(f);
    }
    builder = builder.limit(limit - events.length);
    if (cursor) builder = builder.cursor(cursor);
    const res = await builder.getMany();
    events.push(...res.results.map((r) => fromStoredEvent(r.value)));
    cursor = res.nextCursor || undefined;
    if (!cursor) break;
  }
  return { events, nextCursor: cursor || null };
}

export function querySettingsEvents(rawQuery, opts) {
  return queryEvents(SETTINGS_PARTITION, rawQuery, opts);
}

// ─── 보관 기간 정리 (scheduledTrigger, 하루 한 번) ───

export async function purgeExpiredEvents({ now = Date.now(), days = getRetentionDays(), budgetMs = PURGE_TIME_BUDGET_MS } = {}) {
  const cutoff = retentionCutoff(now, days);
  const started = Date.now();
  let deleted = 0;
  let more = true;
  while (more && Date.now() - started < budgetMs) {
    const res = await entity().query()
      .index(INDEX_BY_TIME)
      .where(WhereConditions.lessThan(tsString(cutoff)))
      .sort(Sort.ASC)
      .limit(PURGE_BATCH)
      .getMany();
    for (const r of res.results) {
      await entity().delete(r.key);
      deleted++;
    }
    more = res.results.length === PURGE_BATCH;
  }
  console.log(`[PII Scanner] Audit purge: deleted=${deleted} cutoff=${new Date(cutoff).toISOString()} retentionDays=${days} more=${more}`);
  return { deleted, cutoff, more };
}

/** scheduledTrigger 핸들러 */
export const purgeHandler = async () => {
  await purgeExpiredEvents();
};
