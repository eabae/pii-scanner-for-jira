/**
 * 스캔 공통 서비스
 *
 * 저장 원칙
 * - 탐지된 값은 원문이든 마스킹이든 어디에도 저장하지 않는다.
 * - 이슈 속성(pii-scan)에는 파일별 상태와 유형별 건수만 저장한다.
 * - 마스킹된 값은 상세 화면을 열 때 파일을 다시 스캔해 응답으로만 돌려준다.
 */
import api, { route } from '@forge/api';
import { kvs, WhereConditions } from '@forge/kvs';
import { extractText, sizeExceeded } from './parsers';
import { scanText, formatComment } from './engine/scanner';
import { getCustomRules, toScannerPatterns } from './customRules';
import { getSettings } from './settings';
import { policyFingerprint } from './policyFingerprint';
import { aggregate, collectFileSummaries, rebuildWithRetry, FILE_PROP_PREFIX } from './attachmentActions';
import { recordScanEvent, recordEvent } from './audit';
import { TEXT_PROP_KEY } from './issueText';
import { isTargetOn, targetOffResponse } from './scanTargets';
import { EXCEPTION_PROP_KEY, normalizeExceptions, clearException, dropAttachments, shouldAutoRelease, isEmpty as exceptionsEmpty } from './exceptions';
import { APP_ACTOR } from './auditEvent';
import { toStoredError } from './errorCodes';
import { VERSIONS_PROP_KEY, findPrevious, buildDiff, updateVersions, formatDiffCommentLine } from './reuploadDiff';

export const PROPERTY_KEY = 'pii-scan';
const MAX_DETAIL_FINDINGS = 500;
const LEGACY_PURGED_FLAG = 'legacy-scan-purged-v1';

function requester(asUser) {
  return asUser ? api.asUser() : api.asApp();
}

// ─── 다운로드 / 스캔 ───

/** 첨부파일 바이트를 받는다. 실패하면 { ok:false, error } */
export async function downloadAttachment(attachmentId, { asUser = false } = {}) {
  const response = await requester(asUser).requestJira(
    route`/rest/api/3/attachment/content/${attachmentId}`,
    { headers: { Accept: '*/*' } }
  );
  if (!response.ok) {
    const body = await response.text().catch(() => '');
    console.error(`[PII Scanner] Download failed: id=${attachmentId} status=${response.status} body=${body.slice(0, 300)}`);
    return { ok: false, error: `download_failed (${response.status})` };
  }
  const buffer = Buffer.from(await response.arrayBuffer());
  console.log(`[PII Scanner] Downloaded ${attachmentId}: ${buffer.length} bytes`);
  return { ok: true, buffer };
}

/**
 * 다운로드 → 텍스트 추출 → 스캔.
 * 반환값의 scanResult.findings에는 마스킹 값이 들어 있으므로 호출자는 저장하지 말 것.
 * size: Jira 첨부 메타데이터의 크기(바이트). 상한(5MB)을 넘으면 받지 않고 바로 size_exceeded(검사 불가)로 끝낸다(결정 38).
 */
export async function scanFile(attachmentId, fileName, { asUser = false, size } = {}) {
  if (sizeExceeded(size)) {
    console.log(`[PII Scanner] Skipped download of ${attachmentId}: size ${Number(size)} bytes over the limit`);
    return { status: 'unscannable', error: 'size_exceeded' };
  }
  const dl = await downloadAttachment(attachmentId, { asUser });
  if (!dl.ok) return { status: 'error', error: dl.error };

  const extraction = await extractText(dl.buffer, fileName);
  if (!extraction.ok) {
    console.warn(`[PII Scanner] Text extraction failed for ${attachmentId}: ${extraction.error}`);
    return { status: 'unscannable', error: extraction.error };
  }

  const [settings, rules] = await Promise.all([getSettings(), getCustomRules()]);
  const scanResult = scanText(extraction.text, {
    activePacks: settings.activePacks,
    disabledPatternIds: settings.disabledPatterns,
    optInPatternIds: settings.enabledPatterns,
    customPatterns: toScannerPatterns(rules),
  });
  console.log(`[PII Scanner] Scanned ${fileName}: ${scanResult.totalFindings} findings`);
  return {
    status: scanResult.totalFindings > 0 ? 'findings' : 'clean',
    scanResult,
    warning: extraction.warning || null,
    // 이 결과를 만든 검사 기준 지문(결정 36). 해시뿐 — 룰 내용·탐지 값은 들어 있지 않다
    policy: policyFingerprint(settings, rules),
  };
}

/** 저장용 파일 요약 — 값 없이 건수만 */
export function toFileSummary(fileName, scan) {
  const summary = {
    fileName,
    status: scan.status,
    scannedAt: new Date().toISOString(),
  };
  // 이슈 속성에는 허용 목록의 오류 코드만 (예외 원문은 저장하지 않는다, 결정 40)
  if (scan.error) summary.error = toStoredError(scan.error);
  if (scan.warning) summary.warning = scan.warning;
  if (scan.policy && scan.scanResult) summary.policy = scan.policy;
  if (scan.scanResult) {
    summary.totalFindings = scan.scanResult.totalFindings;
    summary.bySeverity = scan.scanResult.bySeverity;
    summary.byPattern = scan.scanResult.byPattern; // { patternId: { name, count } }
  }
  return summary;
}

/** 상세 화면용 — 마스킹 값 포함, 응답으로만 사용 */
export function toDetail(fileName, scan) {
  const detail = toFileSummary(fileName, scan);
  if (scan.scanResult) {
    const all = scan.scanResult.findings;
    detail.findings = all.slice(0, MAX_DETAIL_FINDINGS).map((f) => ({
      patternId: f.patternId,
      patternName: f.patternName,
      severity: f.severity,
      masked: f.masked,
    }));
    detail.truncated = all.length > MAX_DETAIL_FINDINGS;
  }
  return detail;
}

// ─── 이슈 속성 ───

export async function getIssueScan(issueIdOrKey) {
  const response = await api.asApp().requestJira(
    route`/rest/api/3/issue/${issueIdOrKey}/properties/${PROPERTY_KEY}`,
    { headers: { Accept: 'application/json' } }
  );
  if (response.status === 404) return null;
  if (!response.ok) {
    console.error(`[PII Scanner] Read property failed: issue=${issueIdOrKey} status=${response.status}`);
    return null;
  }
  const data = await response.json();
  return data.value || null;
}

// 파일별 결과는 각자 다른 속성 키에 쓴다 → 동시에 스캔해도 서로 덮어쓰지 않음.
// 이슈 단위 집계(pii-scan, JQL 인덱싱 대상)는 파일별 속성을 모두 읽어 다시 만든다.

export async function putProperty(issueIdOrKey, key, value) {
  const response = await api.asApp().requestJira(
    route`/rest/api/3/issue/${issueIdOrKey}/properties/${key}`,
    { method: 'PUT', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(value) }
  );
  if (!response.ok) {
    const body = await response.text().catch(() => '');
    console.error(`[PII Scanner] Write property failed: issue=${issueIdOrKey} key=${key} status=${response.status} body=${body.slice(0, 300)}`);
    throw new Error(`property_write_failed (${response.status})`);
  }
}

export async function readProperty(issueIdOrKey, key) {
  const response = await api.asApp().requestJira(
    route`/rest/api/3/issue/${issueIdOrKey}/properties/${key}`,
    { headers: { Accept: 'application/json' } }
  );
  if (!response.ok) return null;
  const data = await response.json();
  return data.value || null;
}

export async function deleteProperty(issueIdOrKey, key) {
  await api.asApp().requestJira(route`/rest/api/3/issue/${issueIdOrKey}/properties/${key}`, { method: 'DELETE' })
    .catch((e) => console.error(`[PII Scanner] Delete property failed: ${key}`, e.message));
}

async function listFilePropertyKeys(issueIdOrKey) {
  const response = await api.asApp().requestJira(
    route`/rest/api/3/issue/${issueIdOrKey}/properties`,
    { headers: { Accept: 'application/json' } }
  );
  if (!response.ok) throw new Error(`property_list_failed (${response.status})`);
  const data = await response.json();
  return (data.keys || []).map((k) => k.key).filter((k) => k.startsWith(FILE_PROP_PREFIX)).sort();
}

async function getAttachmentIds(issueIdOrKey) {
  const response = await api.asApp().requestJira(
    route`/rest/api/3/issue/${issueIdOrKey}?fields=attachment`,
    { headers: { Accept: 'application/json' } }
  );
  if (!response.ok) return null; // 모르면 정리하지 않음
  const data = await response.json();
  return new Set((data.fields?.attachment || []).map((a) => String(a.id)));
}

/**
 * 파일별 속성을 모두 읽어 집계를 다시 쓴다. 지워진 첨부파일의 속성은 정리한다. 집계에 쓴 키 목록을 돌려준다.
 * excludeIds: 방금 삭제한 첨부파일 — 속성을 지우고 집계에서 뺀다.
 */
async function rebuildAggregate(issueIdOrKey, { excludeIds = [] } = {}) {
  const [keys, attachmentIds, text, settings, exceptions] = await Promise.all([
    listFilePropertyKeys(issueIdOrKey),
    getAttachmentIds(issueIdOrKey),
    readProperty(issueIdOrKey, TEXT_PROP_KEY),
    getSettings(),
    readProperty(issueIdOrKey, EXCEPTION_PROP_KEY),
  ]);
  const { files, used } = await collectFileSummaries({
    keys,
    attachmentIds,
    excludeIds,
    deleteProperty: (key) => deleteProperty(issueIdOrKey, key),
    readProperty: (key) => readProperty(issueIdOrKey, key),
  });
  // 끈 스캔 대상은 집계·JQL에서 뺀다(결과 자체는 files·text에 남는다, 결정 15)
  // 예외(오탐·허용)로 표시한 파일·본문도 집계·JQL에서 뺀다(결정 17)
  await putProperty(issueIdOrKey, PROPERTY_KEY, aggregate(files, text, settings.scanTargets, exceptions));
  // 본문 결과도 재시도 판단에 넣는다: 집계에 쓴 본문 스캔 시각을 표시 키로
  return text ? [...used, textMarker(text)].sort() : used;
}

function textMarker(text) {
  return `${TEXT_PROP_KEY}@${text?.scannedAt || ''}`;
}

/** 집계를 쓴 뒤 다시 확인해, 그 사이 다른 스캔이 파일 결과를 추가했으면 다시 집계한다(최대 3회). */
export async function rebuildAggregateWithRetry(issueIdOrKey, { excludeIds = [] } = {}) {
  const excluded = new Set(excludeIds.map((id) => FILE_PROP_PREFIX + String(id)));
  await rebuildWithRetry({
    rebuild: () => rebuildAggregate(issueIdOrKey, { excludeIds }),
    // 방금 지운 키가 목록에 잠깐 남아 보여도 재시도 이유로 보지 않는다
    listKeys: async () => {
      const [keys, text] = await Promise.all([listFilePropertyKeys(issueIdOrKey), readProperty(issueIdOrKey, TEXT_PROP_KEY)]);
      const fileKeys = keys.filter((k) => !excluded.has(k));
      return text ? [...fileKeys, textMarker(text)] : fileKeys;
    },
    onRetry: (n) => console.log(`[PII Scanner] Aggregate raced on ${issueIdOrKey}, rebuilding (attempt ${n})`),
  });
}

/** 예외 속성 쓰기 (비면 지운다) */
export async function writeExceptions(issueIdOrKey, store) {
  if (exceptionsEmpty(store)) await deleteProperty(issueIdOrKey, EXCEPTION_PROP_KEY);
  else await putProperty(issueIdOrKey, EXCEPTION_PROP_KEY, normalizeExceptions(store));
}

/**
 * 다시 스캔한 결과로 예외를 자동 해제한다: 건수가 지정할 때보다 늘었으면 해제하고 감사 로그에 남긴다(결정 17).
 * kind: 'attachment' | 'text'. 반환: 해제한 예외(없으면 null). 실패해도 스캔은 계속한다.
 */
export async function releaseExceptionIfIncreased(issueIdOrKey, { kind, attachmentId, fileName, status, total }) {
  try {
    const store = await readProperty(issueIdOrKey, EXCEPTION_PROP_KEY);
    if (!store) return null;
    const current = kind === 'text' ? normalizeExceptions(store).text : normalizeExceptions(store).attachments[String(attachmentId)];
    if (!shouldAutoRelease(current, { status, total })) return null;
    const { store: next, removed } = clearException(store, kind, attachmentId);
    await writeExceptions(issueIdOrKey, next);
    const isKey = /-/.test(String(issueIdOrKey));
    await recordEvent('exception', {
      action: 'released',
      exceptionType: removed.type,
      kind,
      issueKey: isKey ? String(issueIdOrKey) : undefined,
      issueId: isKey ? undefined : String(issueIdOrKey),
      attachmentId,
      fileName,
      actor: APP_ACTOR,
      total,
      previousTotal: removed.total,
    });
    console.log(`[PII Scanner] Exception auto-released: issue=${issueIdOrKey} ${kind}${attachmentId ? ` ${attachmentId}` : ''} ${removed.total} → ${total}`);
    return removed;
  } catch (e) {
    console.error('[PII Scanner] Exception auto-release check failed:', e.message);
    return null;
  }
}

/**
 * 같은 이름 재업로드 비교(결정 19): 같은 이슈의 같은 이름 중 직전 파일(지운 파일 포함)의 유형별 건수와 비교해 diff를 붙인다.
 * 이름별 최근 결과(건수만)는 pii-scan-versions에 남긴다. 실패해도 스캔 결과 저장은 계속한다.
 */
async function withReuploadDiff(issueIdOrKey, attachmentId, fileSummary) {
  const { diff: _old, ...summary } = fileSummary || {};
  try {
    const [agg, versions] = await Promise.all([getIssueScan(issueIdOrKey), readProperty(issueIdOrKey, VERSIONS_PROP_KEY)]);
    const previous = findPrevious({ attachmentId, fileName: summary.fileName, liveFiles: agg?.files || {}, versions });
    const diff = buildDiff(previous, summary);
    const next = updateVersions(versions, { attachmentId, fileName: summary.fileName, summary });
    if (JSON.stringify(next) !== JSON.stringify(versions || null)) await putProperty(issueIdOrKey, VERSIONS_PROP_KEY, next);
    return diff ? { ...summary, diff } : summary;
  } catch (e) {
    console.error('[PII Scanner] Re-upload diff failed:', e.message);
    return summary;
  }
}

/**
 * 파일 하나의 요약을 저장하고 이슈 집계를 갱신. 건수가 늘었으면 그 파일의 예외를 먼저 해제한다.
 * 같은 이름의 직전 파일이 있으면 증감(diff)을 붙여 저장한다. 저장한 요약을 돌려준다.
 */
export async function saveFileSummary(issueIdOrKey, attachmentId, fileSummary) {
  const stored = await withReuploadDiff(issueIdOrKey, attachmentId, fileSummary);
  await putProperty(issueIdOrKey, FILE_PROP_PREFIX + String(attachmentId), stored);
  await releaseExceptionIfIncreased(issueIdOrKey, {
    kind: 'attachment', attachmentId, fileName: stored.fileName, status: stored.status, total: stored.totalFindings,
  });
  await rebuildAggregateWithRetry(issueIdOrKey);
  return stored;
}

/** 삭제한 첨부파일들의 파일별 속성(과 예외)을 지우고 이슈 집계를 다시 만든다. */
export async function removeFileSummaries(issueIdOrKey, attachmentIds) {
  const ids = attachmentIds.map(String);
  await Promise.all(ids.map((id) => deleteProperty(issueIdOrKey, FILE_PROP_PREFIX + id)));
  const store = await readProperty(issueIdOrKey, EXCEPTION_PROP_KEY);
  if (store) {
    const { store: next, removedIds } = dropAttachments(store, ids);
    if (removedIds.length) await writeExceptions(issueIdOrKey, next);
  }
  await rebuildAggregateWithRetry(issueIdOrKey, { excludeIds: ids });
}

// ─── 댓글 ───

/** 유형별 건수만 담은 댓글 (값은 넣지 않음). 같은 이름의 직전 파일이 있으면 증감 한 줄을 붙인다(결정 19). */
export async function postFindingsComment(issueIdOrKey, scanResult, fileName, diff = null, lang = undefined) {
  const message = formatComment(scanResult, fileName, lang);
  const diffLine = formatDiffCommentLine(fileName, diff, lang);
  await postComment(issueIdOrKey, message && diffLine ? `${message}\n${diffLine}` : message);
}

/** 앱 댓글 쓰기 (건수만 담은 문구). 이 댓글로 생기는 댓글 이벤트는 트리거의 ignoreSelf와 작성자 확인으로 무시한다. */
export async function postComment(issueIdOrKey, message) {
  if (!message) return;
  const response = await api.asApp().requestJira(
    route`/rest/api/3/issue/${issueIdOrKey}/comment`,
    {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        body: {
          type: 'doc',
          version: 1,
          content: message.split('\n').map((line) => ({
            type: 'paragraph',
            content: [{ type: 'text', text: line }],
          })),
        },
      }),
    }
  );
  if (!response.ok) {
    console.error(`[PII Scanner] Comment failed: issue=${issueIdOrKey} status=${response.status}`);
  }
}

/** ADF 댓글 쓰기 (이슈 본문 알림, 결정 29). 성공하면 댓글 ID, 실패하면 null */
export async function postAdfComment(issueIdOrKey, adf) {
  const response = await api.asApp().requestJira(route`/rest/api/3/issue/${issueIdOrKey}/comment`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', Accept: 'application/json' },
    body: JSON.stringify({ body: adf }),
  });
  if (!response.ok) {
    console.error(`[PII Scanner] Comment failed: issue=${issueIdOrKey} status=${response.status}`);
    return null;
  }
  const data = await response.json().catch(() => ({}));
  return data && data.id ? String(data.id) : null;
}

/** 앱 댓글 고쳐 쓰기. 'ok' | 'gone'(댓글이 지워짐) | 'error' */
export async function updateAdfComment(issueIdOrKey, commentId, adf) {
  const response = await api.asApp().requestJira(route`/rest/api/3/issue/${issueIdOrKey}/comment/${commentId}`, {
    method: 'PUT',
    headers: { 'Content-Type': 'application/json', Accept: 'application/json' },
    body: JSON.stringify({ body: adf }),
  });
  if (response.ok) return 'ok';
  if (response.status === 404) return 'gone';
  console.error(`[PII Scanner] Comment update failed: issue=${issueIdOrKey} status=${response.status}`);
  return 'error';
}

// ─── 스캔 + 저장 한 번에 (수동 스캔, 큐, 에이전트 공용) ───

/**
 * audit: { trigger, actor } — 감사 로그에 남길 실행 방식과 실행자(accountId, 자동이면 생략).
 * 감사 로그에는 summary(건수)만 넘긴다. 기록 실패는 스캔 결과에 영향을 주지 않는다.
 */
export async function scanAndRecord({ attachmentId, fileName, size, issueIdOrKey, asUser = false, comment = true, audit }) {
  // 첨부파일 스캔 대상이 꺼져 있으면 스캔·저장·댓글·감사 기록 모두 하지 않는다 (호출자가 target_off로 돌려준다)
  if (!isTargetOn(await getSettings(), 'attachments')) return { skipped: true, ...targetOffResponse('attachments') };
  const scan = await scanFile(attachmentId, fileName, { asUser, size });
  let summary = toFileSummary(fileName, scan);
  if (issueIdOrKey) {
    summary = await saveFileSummary(issueIdOrKey, attachmentId, summary); // 직전 같은 이름 파일과의 증감(diff) 포함
    const settings = comment && scan.status === 'findings' ? await getSettings() : null;
    if (settings && settings.commentOnFindings) {
      await postFindingsComment(issueIdOrKey, scan.scanResult, fileName, summary.diff, settings.commentLanguage);
    }
  }
  if (audit) {
    await recordScanEvent({ summary, issueIdOrKey, attachmentId, fileName, actor: audit.actor, trigger: audit.trigger });
  }
  return { scan, summary };
}

// ─── 이전 방식(Forge Storage scan:*)에 남은 탐지 값 삭제, 한 번만 실행 ───

export async function purgeLegacyScanResults() {
  if (await kvs.get(LEGACY_PURGED_FLAG)) return 0;
  let deleted = 0;
  let cursor;
  do {
    let query = kvs.query().where('key', WhereConditions.beginsWith('scan:')).limit(20);
    if (cursor) query = query.cursor(cursor);
    const page = await query.getMany();
    for (const r of page.results) {
      await kvs.delete(r.key);
      deleted++;
    }
    cursor = page.nextCursor;
  } while (cursor);
  await kvs.set(LEGACY_PURGED_FLAG, new Date().toISOString());
  console.log(`[PII Scanner] Purged ${deleted} legacy scan results from storage`);
  return deleted;
}
