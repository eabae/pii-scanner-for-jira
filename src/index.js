/**
 * Forge Resolver — Custom UI 프론트엔드에서 호출하는 백엔드 API
 * 패턴 참고: jira-project-query-guide.md
 */
import Resolver from '@forge/resolver';
import api, { route } from '@forge/api';
import { getAvailablePacks, listPatterns } from './patterns';
import { getSettings, saveSettings, isJiraAdmin, fileActionChecker, searchJiraGroups } from './settings';
import { getSupportedExtensions } from './parsers';
import {
  PROPERTY_KEY,
  scanFile,
  scanAndRecord,
  toFileSummary,
  toDetail,
  getIssueScan,
  saveFileSummary,
  purgeLegacyScanResults,
  removeFileSummaries,
  readProperty,
  writeExceptions,
  rebuildAggregateWithRetry,
} from './scanService';
import {
  EXCEPTION_PROP_KEY,
  EXCEPTION_PERMISSIONS,
  normalizeExceptionInput,
  normalizeExceptionMark,
  normalizeExceptions,
  setException,
  clearException,
  canManageException,
  exceptionView,
} from './exceptions';
import { scanText } from './engine/scanner';
import { buildReport, normalizePeriod, pickUnscanned } from './report';
import { normalizeProjectKeys, buildMultiReport, collectProjects, MAX_MULTI_PROJECTS } from './multiReport';
import { normalizeDeleteTargets, deleteAttachmentsBatch, toDeleteAuditInputs } from './attachmentActions';
import { normalizeDownloadAudit, verifyDownloadTargets, toDownloadAuditInputs } from './bulkDownload';
import { ACTION_NOT_ALLOWED, deniedAuditInput } from './fileActions';
import {
  getCustomRules,
  addCustomRule,
  deleteCustomRule,
  toggleCustomRule,
  toScannerPatterns,
  MAX_CUSTOM_RULES_FREE,
} from './customRules';
import { recordEvent, recordScanEvent, canViewAudit, queryEvents, querySettingsEvents, getRetentionDays } from './audit';
import { APP_ACTOR, CLIENT_SCAN_TRIGGERS, SETTINGS_PARTITION } from './auditEvent';
import { normalizeProjectKey, normalizeIssueKey, normalizeAttachmentId } from './agentInput';
import { Queue } from '@forge/events';
import { scanIssueText } from './textScanService';
import { textSummaryForAggregate, TEXT_PROP_KEY } from './issueText';
import { mapLimit } from './attachmentActions';
import { toAttachmentList } from './attachmentList';
import {
  buildBackfillBatches, buildAttachmentScanBatches, projectListJql, MAX_TEXT_BULK, TEXT_BULK_CONCURRENCY, MAX_QUEUE_FILES, MAX_QUEUE_TEXT,
} from './textBulk';
import { targetsChanged, targetOffResponse, refuseIfTargetOff } from './scanTargets';
import { toStoredError } from './errorCodes';
import { demoStatus, createDemoData, removeDemoData } from './demoService';
import { demoDevOnlyError } from './devOnly';
import { getPolicyState, currentFingerprint, estimateStaleIssues } from './policyState';
import { policyChanged } from './policyFingerprint';

const scanQueue = new Queue({ key: 'pii-scan-queue' });

const resolver = new Resolver();
const INVALID_PROJECT_KEY = { ok: false, code: 'invalid_project', error: 'Invalid project key.' };

// ─── 프로젝트 목록 조회 (페이징) ───

resolver.define('getProjects', async () => {
  let allProjects = [];
  let startAt = 0;
  const maxResults = 50;

  try {
    while (true) {
      const response = await api.asUser().requestJira(
        route`/rest/api/3/project/search?startAt=${startAt}&maxResults=${maxResults}`,
        { headers: { Accept: 'application/json' } }
      );

      if (!response.ok) {
        // Jira 응답 본문은 화면·로그에 넘기지 않는다. 화면은 코드로 번역한다(결정 39)
        console.error(`[PII Scanner] getProjects failed: status=${response.status}`);
        return { success: false, code: 'projects_failed', error: 'projects_failed' };
      }

      const data = await response.json();
      allProjects = allProjects.concat(data.values || []);

      if (data.isLast || startAt + maxResults >= data.total) break;
      startAt += maxResults;
    }

    const result = {
      success: true,
      projects: allProjects.map((p) => ({
        id: p.id,
        key: p.key,
        name: p.name,
        avatarUrl: p.avatarUrls?.['24x24'],
      })),
    };
    return result;
  } catch (err) {
    console.error('[PII Scanner] getProjects ERROR:', err.message);
    return { success: false, code: 'projects_failed', error: 'projects_failed' };
  }
});

// ─── 현재 사용자가 Jira 관리자인지 (설정 링크 표시용) ───

resolver.define('getViewerPermissions', async () => ({ isAdmin: await isJiraAdmin() }));

// ─── 현재 스캔 대상 (메인 화면 배너·이슈 패널용). 누구나 읽을 수 있다(바꾸는 것은 관리자만). ───

resolver.define('getScanTargets', async () => ({ ok: true, scanTargets: (await getSettings()).scanTargets }));

/** 첨부파일 대상이 꺼져 있을 때 스캔 리졸버 응답 (화면은 저장된 결과를 덮어쓰지 않는다) */
const attachmentTargetOff = (fileName) => ({ ...targetOffResponse('attachments'), status: 'target_off', fileName });

// ─── 프로젝트 이슈 검색 (목록·보고서 공용) ───
// 새 검색 API는 nextPageToken으로 이어 받는다. 끝(isLast)까지 모두 가져온다(최대 2,000개).
// 첨부파일이 있는 이슈 + 본문 스캔 결과가 있는 이슈. 본문 속성 인덱스가 아직 없으면(배포 전) 첨부파일 조건만으로 다시 검색한다.
// deadline(ms 시각)을 주면 그 뒤로는 다음 페이지를 읽지 않고 truncated로 돌려준다(여러 프로젝트 보고서, 결정 33).
async function searchProjectIssues(projectKey, { deadline = Infinity } = {}) {
  const MAX_PAGES = 20; // 이슈 최대 2,000개
  const issues = [];
  let nextPageToken = null;
  let truncated = false;
  let jql = projectListJql(projectKey, { withText: true });
  if (!jql) return { ok: false, code: 'invalid_project', error: 'invalid_project' };
  for (let page = 0; page < MAX_PAGES; page++) {
    if (page > 0 && Date.now() >= deadline) { truncated = true; break; }
    const response = nextPageToken
      ? await api.asUser().requestJira(
          route`/rest/api/3/search/jql?jql=${jql}&maxResults=100&fields=attachment,summary&properties=${PROPERTY_KEY}&nextPageToken=${nextPageToken}`,
          { headers: { Accept: 'application/json' } })
      : await api.asUser().requestJira(
          route`/rest/api/3/search/jql?jql=${jql}&maxResults=100&fields=attachment,summary&properties=${PROPERTY_KEY}`,
          { headers: { Accept: 'application/json' } });

    if (!response.ok) {
      if (response.status === 400 && page === 0 && jql !== projectListJql(projectKey, { withText: false })) {
        console.warn('[PII Scanner] Text JQL rejected, falling back to attachments only');
        jql = projectListJql(projectKey, { withText: false });
        page = -1;
        continue;
      }
      // Jira 응답 본문은 화면·로그에 넘기지 않는다(결정 39)
      console.error(`[PII Scanner] Project search failed: status=${response.status}`);
      return { ok: false, status: response.status, code: 'search_failed', error: 'search_failed' };
    }
    const pageData = await response.json();
    issues.push(...(pageData.issues || []));
    nextPageToken = pageData.nextPageToken;
    if (pageData.isLast || !nextPageToken) break;
    if (page === MAX_PAGES - 1) truncated = true;
  }
  return { ok: true, issues, truncated };
}

// 검색 응답에 properties가 아예 없으면(속성 조회가 빠진 응답) 이슈 속성을 따로 읽는다
async function fillMissingScanProperty(issues) {
  for (const issue of issues || []) {
    if (issue.properties) continue;
    const value = await getIssueScan(issue.id);
    issue.properties = value === null || value === undefined ? {} : { [PROPERTY_KEY]: value };
  }
}

// ─── 프로젝트 첨부파일 목록 조회 ───
// 스캔 상태는 이슈 속성(pii-scan)에서 읽는다. 탐지 값은 들어 있지 않다.

resolver.define('getAttachments', async ({ payload }) => {
  const { projectKey } = payload;

  if (!projectKey || typeof projectKey !== 'string') {
    return { success: false, code: 'invalid_project', error: 'invalid_project' };
  }

  try {
    await purgeLegacyScanResults().catch((e) =>
      console.error('[PII Scanner] Legacy purge failed:', e.message));

    const found = await searchProjectIssues(projectKey);
    if (!found.ok) return { success: false, code: found.code, error: found.code };
    const { issues, truncated } = found;
    await fillMissingScanProperty(issues);
    const { attachments, issues: issueList, perIssue } = toAttachmentList(issues, PROPERTY_KEY);
    console.log(`[PII Scanner] getAttachments ${projectKey}: issues=${perIssue.length} attachments=${attachments.length}`);
    const settings = await getSettings();
    // 검사 기준 지문(결정 36): 화면이 결과마다 '이전 기준'인지 가린다. 해시뿐
    const policy = await getPolicyState({ settings });
    return { success: true, attachments, issues: issueList, issueCount: issues.length, truncated, perIssue, supportedExtensions: getSupportedExtensions(), scanTargets: settings.scanTargets, policy };
  } catch (err) {
    console.error('[PII Scanner] getAttachments ERROR:', err.message, err.stack);
    return { success: false, code: 'list_failed', error: 'list_failed' };
  }
});

// ─── 이슈 하나의 첨부파일 목록 (이슈 패널용) ───
// 메인 화면 목록과 같은 모양. 사용자 권한(asUser)으로 읽어 볼 수 없는 이슈는 issue_not_found.

resolver.define('getIssueAttachments', async ({ payload }) => {
  const key = normalizeIssueKey(payload?.issueId);
  if (!key) return { success: false, code: 'issue_not_found', error: 'issue_not_found' };
  try {
    const response = await api.asUser().requestJira(
      route`/rest/api/3/issue/${key}?fields=attachment,summary&properties=${PROPERTY_KEY}`,
      { headers: { Accept: 'application/json' } });
    if (!response.ok) {
      const code = response.status === 404 ? 'issue_not_found' : 'list_failed';
      console.error(`[PII Scanner] getIssueAttachments failed: status=${response.status}`);
      return { success: false, code, error: code };
    }
    const issue = await response.json();
    await fillMissingScanProperty([issue]);
    const { attachments, issues: issueList } = toAttachmentList([issue], PROPERTY_KEY);
    const settings = await getSettings();
    const policy = await getPolicyState({ settings });
    return { success: true, attachments, issues: issueList, issueCount: 1, truncated: false, perIssue: [], supportedExtensions: getSupportedExtensions(), scanTargets: settings.scanTargets, policy };
  } catch (err) {
    console.error('[PII Scanner] getIssueAttachments ERROR:', err.message);
    return { success: false, code: 'list_failed', error: 'list_failed' };
  }
});

// ─── 이슈 본문(요약·설명·댓글) 스캔 ───
// 저장은 건수만(pii-scan-text + pii-scan 집계). 마스킹 값은 응답으로만 보낸다(저장 안 함).

const TEXT_CLIENT_TRIGGERS = ['manual', 'bulk', 'retry', 'detail'];

/** 사용자가 볼 수 있는 이슈인지 확인 → { id, key, projectKey } 또는 null */
async function viewableIssue(issueIdOrKey) {
  const key = normalizeIssueKey(issueIdOrKey);
  if (!key) return null;
  const response = await api.asUser().requestJira(route`/rest/api/3/issue/${key}?fields=project`, { headers: { Accept: 'application/json' } });
  if (!response.ok) return null;
  const data = await response.json();
  return { id: String(data.id), key: data.key, projectKey: data.fields?.project?.key };
}

// 이슈 하나의 본문 결과 (이슈 패널용)
resolver.define('getIssueText', async ({ payload }) => {
  const issue = await viewableIssue(payload?.issueId);
  if (!issue) return { ok: false, code: 'issue_not_found' };
  const value = await getIssueScan(issue.id);
  const settings = await getSettings();
  return { ok: true, issueId: issue.id, issueKey: issue.key, text: value?.text || null, textSources: settings.textSources, scanTargets: settings.scanTargets };
});

// 이슈 하나 본문 스캔 (수동·재시도·상세). 상세(detail)는 댓글을 쓰지 않는다.
resolver.define('scanIssueText', async ({ payload, context }) => {
  const trigger = TEXT_CLIENT_TRIGGERS.includes(payload?.trigger) ? payload.trigger : 'manual';
  const issueKey = normalizeIssueKey(payload?.issueId);
  if (!issueKey) return { ok: false, code: 'invalid_target' };
  // 본문 대상이 모두 꺼져 있으면 거절 (일부만 꺼져 있으면 켠 소스만 스캔한다)
  const refused = refuseIfTargetOff(await getSettings(), 'text');
  if (refused) return refused;
  try {
    const res = await scanIssueText({
      issueIdOrKey: issueKey,
      asUser: true,
      comment: trigger !== 'detail' && trigger !== 'bulk',
      detail: true,
      audit: { trigger, actor: context?.accountId },
    });
    if (!res.ok) return res;
    const { scanTargets } = await getSettings();
    const text = withException(textSummaryForAggregate(res.result, scanTargets), await currentException(res.issueId, 'text'));
    return { ok: true, issueId: res.issueId, issueKey: res.issueKey, text, findings: res.findings, truncated: res.truncated };
  } catch (err) {
    console.error('[PII Scanner] scanIssueText ERROR:', err.message);
    return { ok: false, code: 'scan_failed' };
  }
});

// 고른 이슈들 본문 스캔 (한 번에 최대 10개, 동시 2개). 마스킹 값은 돌려주지 않는다.
resolver.define('scanIssuesText', async ({ payload, context }) => {
  const list = Array.isArray(payload?.issueIds) ? payload.issueIds : [];
  if (!list.length) return { ok: false, code: 'invalid_target', results: [] };
  if (list.length > MAX_TEXT_BULK) return { ok: false, code: 'too_many_targets', results: [] };
  const refused = refuseIfTargetOff(await getSettings(), 'text', { results: [] });
  if (refused) return refused;
  const keys = [...new Set(list.map(normalizeIssueKey).filter(Boolean))];
  const { scanTargets } = await getSettings();
  const results = await mapLimit(keys, TEXT_BULK_CONCURRENCY, async (key) => {
    try {
      const res = await scanIssueText({ issueIdOrKey: key, asUser: true, comment: false, audit: { trigger: 'bulk', actor: context?.accountId } });
      return res.ok
        ? { issueId: res.issueId, issueKey: res.issueKey, ok: true, text: withException(textSummaryForAggregate(res.result, scanTargets), await currentException(res.issueId, 'text')) }
        : { issueId: key, ok: false, code: res.code };
    } catch (err) {
      console.error('[PII Scanner] scanIssuesText item failed:', err.message);
      return { issueId: key, ok: false, code: /\(429\)/.test(err.message) ? 'rate_limited' : 'scan_failed' };
    }
  });
  return { ok: true, results };
});

// 프로젝트 백필: 이슈 본문 스캔을 큐에 넣는다(최대 2,000개, 시간차를 두고 실행). 프로젝트 관리자·Jira 관리자만.
resolver.define('backfillProjectText', async ({ payload, context }) => {
  const projectKey = normalizeProjectKey(payload?.projectKey);
  if (!projectKey) return INVALID_PROJECT_KEY;
  if (!(await canViewAudit(projectKey))) return { ok: false, code: 'backfill_forbidden' };
  const refused = refuseIfTargetOff(await getSettings(), 'text');
  if (refused) return refused;
  const ids = [];
  let nextPageToken;
  let truncated = false;
  const jql = `project = "${projectKey}" ORDER BY updated DESC`;
  for (let page = 0; page < 20; page++) {
    const response = nextPageToken
      ? await api.asUser().requestJira(route`/rest/api/3/search/jql?jql=${jql}&maxResults=100&fields=id&nextPageToken=${nextPageToken}`, { headers: { Accept: 'application/json' } })
      : await api.asUser().requestJira(route`/rest/api/3/search/jql?jql=${jql}&maxResults=100&fields=id`, { headers: { Accept: 'application/json' } });
    if (!response.ok) return { ok: false, code: 'search_failed' };
    const data = await response.json();
    ids.push(...(data.issues || []).map((i) => String(i.id)));
    nextPageToken = data.isLast ? null : data.nextPageToken;
    if (!nextPageToken) break;
    if (page === 19) truncated = true;
  }
  const batches = buildBackfillBatches(ids, { actor: context?.accountId });
  for (const batch of batches) await scanQueue.push(batch);
  console.log(`[PII Scanner] Backfill queued: project=${projectKey} issues=${ids.length} batches=${batches.length}`);
  return { ok: true, queued: ids.length, truncated };
});

// ─── 개별 파일 수동 스캔 ───
// 건수만 이슈 속성에 저장한다. 마스킹 값은 응답에만 담는다(저장 안 함).

/**
 * 화면이 보낸 이슈·첨부파일 ID를 사용자 권한(asUser)으로 확인한다: 사용자가 그 이슈를 볼 수 있고 첨부파일이 그 이슈에 있는지.
 * 파일 이름은 Jira에서 읽은 값을 쓴다. 결과는 앱 권한으로 그 이슈에 쓰므로, 다른 이슈에 결과·댓글을 쓰지 못하게 막는다.
 * size는 Jira 메타데이터의 크기 — 스캔이 다운로드 전에 상한을 확인한다(결정 38).
 * 반환: { ok:true, issueId, issueKey, attachmentId, fileName, size } | { ok:false, code }
 */
async function viewableAttachment(issueIdOrKey, attachmentIdInput) {
  const key = normalizeIssueKey(issueIdOrKey);
  const attachmentId = normalizeAttachmentId(attachmentIdInput);
  if (!key || !attachmentId) return { ok: false, code: 'invalid_target' };
  const response = await api.asUser().requestJira(route`/rest/api/3/issue/${key}?fields=attachment`, { headers: { Accept: 'application/json' } });
  if (!response.ok) return { ok: false, code: 'issue_not_found' };
  const data = await response.json();
  const att = (data.fields?.attachment || []).find((a) => String(a.id) === attachmentId);
  if (!att) return { ok: false, code: 'attachment_not_found' };
  return { ok: true, issueId: String(data.id), issueKey: data.key, attachmentId, fileName: att.filename, size: att.size };
}

const attachmentRefused = (code, fileName) => ({ status: 'error', error: code, code, fileName, scannedAt: new Date().toISOString() });

resolver.define('scanAttachment', async ({ payload, context }) => {
  const { attachmentId: rawAttachmentId, fileName: clientFileName, issueId: rawIssueId } = payload || {};
  // 감사 로그용 실행 방식: 화면이 보낸 값은 허용 목록(manual|bulk|retry) 안에서만 받는다
  const trigger = CLIENT_SCAN_TRIGGERS.includes(payload?.trigger) ? payload.trigger : 'manual';
  console.log(`[PII Scanner] scanAttachment called: id=${rawAttachmentId}, issue=${rawIssueId}`);
  if (refuseIfTargetOff(await getSettings(), 'attachments')) return attachmentTargetOff(clientFileName);

  try {
    const target = await viewableAttachment(rawIssueId, rawAttachmentId);
    if (!target.ok) return attachmentRefused(target.code, clientFileName);
    const { attachmentId, fileName, issueId, size } = target;
    const { scan, summary, skipped } = await scanAndRecord({
      attachmentId,
      fileName,
      size,
      issueIdOrKey: issueId,
      asUser: true,
      audit: { trigger, actor: context?.accountId },
    });
    if (skipped) return attachmentTargetOff(fileName);
    // 저장은 건수만. 마스킹 값은 응답으로만 보내 화면 메모리에서 상세 표시에 쓴다.
    // 예외가 남아 있으면(건수가 늘지 않았으면) 함께 돌려준다
    // 같은 이름의 직전 파일과의 증감(diff, 건수만)도 함께 (결정 19)
    const detail = { ...toDetail(fileName, scan), ...(summary?.diff ? { diff: summary.diff } : {}) };
    return withException(detail, await currentException(issueId, 'attachment', attachmentId));
  } catch (err) {
    console.error(`[PII Scanner] scanAttachment ERROR: ${err.message}`, err.stack);
    return { status: 'error', error: toStoredError(err && err.message), fileName: clientFileName, scannedAt: new Date().toISOString() };
  }
});

// ─── 상세 조회: 다시 스캔해서 마스킹 값을 응답으로만 돌려줌 (저장 안 함) ───

resolver.define('getScanDetail', async ({ payload, context }) => {
  const { attachmentId: rawAttachmentId, fileName: clientFileName, issueId: rawIssueId } = payload || {};
  console.log(`[PII Scanner] getScanDetail called: id=${rawAttachmentId}, issue=${rawIssueId}`);
  // 대상이 꺼져 있으면 다시 스캔하지 않는다(상세 보기도 스캔이다)
  if (refuseIfTargetOff(await getSettings(), 'attachments')) return attachmentTargetOff(clientFileName);

  try {
    const target = await viewableAttachment(rawIssueId, rawAttachmentId);
    if (!target.ok) return attachmentRefused(target.code, clientFileName);
    const { attachmentId, fileName, issueId, size } = target;
    const scan = await scanFile(attachmentId, fileName, { asUser: true, size });
    const detail = toDetail(fileName, scan);
    // 파일이 바뀌었을 수 있으니 요약(건수)도 최신으로 맞춘다
    if (issueId) {
      let summary = toFileSummary(fileName, scan);
      summary = await saveFileSummary(issueId, attachmentId, summary).catch((e) => {
        console.error('[PII Scanner] Summary refresh failed:', e.message);
        return summary;
      });
      await recordScanEvent({ summary, issueIdOrKey: issueId, attachmentId, fileName, actor: context?.accountId, trigger: 'detail' });
      const withDiff = summary.diff ? { ...detail, diff: summary.diff } : detail;
      return withException(withDiff, await currentException(issueId, 'attachment', attachmentId));
    }
    return detail;
  } catch (err) {
    console.error(`[PII Scanner] getScanDetail ERROR: ${err.message}`, err.stack);
    return { status: 'error', error: toStoredError(err && err.message), fileName: clientFileName };
  }
});

// ─── 첨부파일 삭제 (개별·일괄) ───
// - 삭제는 asUser() → Jira의 "첨부파일 삭제" 권한이 그대로 적용된다(앱 권한으로 우회하지 않음).
// - 첨부파일이 그 이슈에 있는지 asUser()로 먼저 확인한다 → 볼 수 없는 이슈, 다른 이슈의 파일은 건드리지 않는다.
// - 성공하면 파일별 속성(pii-scan-file-<id>)을 지우고 이슈 집계(pii-scan)를 다시 만든다.
// - 한 번에 최대 10개, 동시 2개. 파일마다 결과를 돌려준다(일부 실패 가능).

/**
 * 사용자 권한(asUser)으로 이슈의 첨부파일 목록·프로젝트를 읽는다. 볼 수 없으면 null.
 * 반환: { id, key, projectKey, fileNames: Map(attachmentId → 파일 이름) } — 감사 로그에는 이 값(Jira에서 읽은 값)만 쓴다.
 */
async function readIssueAttachmentsAsUser(issueId, caller) {
  const response = await api.asUser().requestJira(
    route`/rest/api/3/issue/${issueId}?fields=attachment,project`,
    { headers: { Accept: 'application/json' } }
  );
  if (!response.ok) {
    console.warn(`[PII Scanner] ${caller}: issue ${issueId} not readable (${response.status})`);
    return null;
  }
  const data = await response.json();
  const attachments = data.fields?.attachment || [];
  return {
    id: String(data.id),
    key: data.key,
    projectKey: data.fields?.project?.key,
    fileNames: new Map(attachments.map((a) => [String(a.id), a.filename])),
  };
}

resolver.define('deleteAttachments', async ({ payload, context }) => {
  const input = normalizeDeleteTargets(payload);
  if (!input.ok) return { success: false, code: input.code, results: [] };

  // 감사 로그용: 이슈 키·프로젝트·파일명은 클라이언트 값이 아니라 Jira에서 읽은 값을 쓴다
  const issueInfo = new Map();
  const access = fileActionChecker(); // 앱 안 삭제 허용(결정 43), 이 요청 안에서만 캐시
  const results = await deleteAttachmentsBatch(input.targets, {
    isAllowed: (issueId) => access.canUse(issueInfo.get(issueId)?.projectKey),
    getIssueAttachmentIds: async (issueId) => {
      const info = await readIssueAttachmentsAsUser(issueId, 'deleteAttachments');
      if (!info) return null;
      issueInfo.set(issueId, info);
      return new Set(info.fileNames.keys());
    },
    deleteAttachment: async (attachmentId) => {
      const response = await api.asUser().requestJira(
        route`/rest/api/3/attachment/${attachmentId}`,
        { method: 'DELETE' }
      );
      if (!response.ok && response.status !== 404) {
        const body = await response.text().catch(() => '');
        console.warn(`[PII Scanner] Delete attachment failed: id=${attachmentId} status=${response.status} body=${body.slice(0, 200)}`);
      }
      return response.status;
    },
    cleanupIssue: (issueId, deletedIds) => removeFileSummaries(issueId, deletedIds),
  });

  // 감사 로그: 지운 파일(deleted)과 실패(delete_failed + 코드). 기록 실패는 삭제 결과에 영향 없음(recordEvent는 던지지 않음).
  await Promise.all(toDeleteAuditInputs(results, issueInfo, context?.accountId).map((ev) => recordEvent('attachment', ev)));

  const all = [...results, ...input.invalid];
  const okCount = all.filter((r) => r.ok).length;
  console.log(`[PII Scanner] deleteAttachments: requested=${payload?.targets?.length} ok=${okCount} failed=${all.length - okCount}`);
  return { success: true, results: all };
});

// ─── 첨부파일 일괄 다운로드: 감사 기록 (결정 35) ───
// - 파일은 브라우저가 requestJira(사용자 권한)로 직접 받는다. 이 리졸버는 파일을 받지 않고 기록만 한다.
// - 기록 전에 asUser로 이슈를 읽어 첨부파일이 그 이슈에, 이슈가 그 프로젝트에 있는지 확인한다(삭제와 같은 방식).
// - 확인된 파일만 파일당 이벤트 하나(result 'downloaded', trigger 'download', fileCount)로 남긴다. 값은 없다.
resolver.define('recordBulkDownload', async ({ payload, context }) => {
  const input = normalizeDownloadAudit(payload);
  if (!input.ok) return { ok: false, code: input.code, results: [] };
  const verified = await verifyDownloadTargets(input.targets, input.projectKey, (issueId) => readIssueAttachmentsAsUser(issueId, 'recordBulkDownload'));
  // 앱 안 다운로드 허용(결정 43): 허용되지 않으면 거부를 기록하고 ok:false → 화면은 ZIP을 만들지 않는다
  if (!(await fileActionChecker().canUse(input.projectKey))) {
    const denied = verified.filter((r) => r.ok);
    await Promise.all(denied.map((r) => recordEvent('attachment', deniedAuditInput('download_denied', {
      attachmentId: r.attachmentId, issueId: r.issueId, info: r.issue, actor: context?.accountId, fileCount: denied.length,
    }))));
    console.warn(`[PII Scanner] recordBulkDownload: action_not_allowed project=${input.projectKey} files=${denied.length}`);
    return { ok: false, code: ACTION_NOT_ALLOWED, recorded: 0, results: input.targets.map(({ attachmentId }) => ({ attachmentId, ok: false, code: ACTION_NOT_ALLOWED })) };
  }
  const events = toDownloadAuditInputs(verified, context?.accountId);
  const written = await Promise.all(events.map((ev) => recordEvent('attachment', ev)));
  const recorded = written.filter(Boolean).length;
  const results = [...verified.map(({ attachmentId, ok, code }) => (ok ? { attachmentId, ok } : { attachmentId, ok, code })), ...input.invalid];
  console.log(`[PII Scanner] recordBulkDownload: project=${input.projectKey} requested=${payload?.targets?.length} verified=${events.length} recorded=${recorded}`);
  return { ok: recorded === events.length, code: recorded === events.length ? undefined : 'audit_record_failed', recorded, results };
});

// ─── 첨부파일 단건 다운로드: 사전 확인 + 감사 기록 (결정 43) ───
// 화면은 이 리졸버가 ok를 돌려줄 때만 router.open으로 Jira 첨부파일 주소를 연다. 파일은 여전히 브라우저가 직접 받는다.
// asUser로 이슈를 읽어 첨부파일 소속을 확인하고, 앱 안 다운로드 허용을 판정한다. 허용·거부 모두 감사 로그에 남긴다.
resolver.define('recordDownload', async ({ payload, context }) => {
  const attachmentId = normalizeAttachmentId(payload?.attachmentId);
  const issueId = normalizeIssueKey(payload?.issueId);
  if (!attachmentId || !issueId) return { ok: false, code: 'invalid_target' };
  const info = await readIssueAttachmentsAsUser(issueId, 'recordDownload').catch(() => null);
  if (!info) return { ok: false, code: 'issue_not_found' };
  if (!info.fileNames.has(attachmentId)) return { ok: false, code: 'attachment_not_found' };
  if (!(await fileActionChecker().canUse(info.projectKey))) {
    await recordEvent('attachment', deniedAuditInput('download_denied', { attachmentId, issueId, info, actor: context?.accountId, fileCount: 1 }));
    console.warn(`[PII Scanner] recordDownload: action_not_allowed project=${info.projectKey}`);
    return { ok: false, code: ACTION_NOT_ALLOWED };
  }
  const [event] = toDownloadAuditInputs([{ attachmentId, issueId, ok: true, issue: info }], context?.accountId);
  const recorded = await recordEvent('attachment', event);
  if (!recorded) return { ok: false, code: 'audit_record_failed' };
  return { ok: true };
});

// ─── 앱 안 다운로드·삭제를 쓸 수 있는지 (화면 버튼 표시용, 결정 43) ───
// 강제는 각 리졸버가 다시 한다. 페이지는 projectKey, 이슈 패널은 issueId(asUser로 읽어 프로젝트를 정한다).
resolver.define('getFileActionAccess', async ({ payload }) => {
  let projectKey = payload?.projectKey ? normalizeProjectKey(payload.projectKey) : null;
  if (!projectKey && payload?.issueId) projectKey = (await viewableIssue(payload.issueId).catch(() => null))?.projectKey || null;
  if (!projectKey) return { ok: false, code: 'invalid_project', allowed: false };
  const { allowed, reason } = await fileActionChecker().check(projectKey);
  return { ok: true, projectKey, allowed, reason };
});

// ─── 예외 처리: 오탐·허용 (결정 17) ───
// - 첨부파일 하나 또는 이슈 본문 전체를 예외로 표시하고 사유(필수, 200자)를 남긴다. 해제도 된다.
// - 권한은 첨부파일 삭제와 같은 방식: 사용자 권한(asUser)으로 이슈·첨부파일 소속을 확인하고 Jira 권한을 따른다.
//   첨부파일 = 첨부파일 삭제 권한(모두, 또는 자기 파일), 본문 = 이슈 편집, 관리자(프로젝트·Jira)는 모두.
// - 저장은 유형·사유·지정자·시각·지정할 때 건수만. 사유에서 개인정보가 탐지되면 거절한다.
// - 지정·해제는 감사 로그에 남긴다(사유는 남기지 않음).

function withException(obj, exception) {
  if (!obj) return obj;
  const out = { ...obj };
  if (exception) out.exception = exception; else delete out.exception;
  return out;
}

async function currentException(issueIdOrKey, kind, attachmentId) {
  if (!issueIdOrKey) return null;
  try {
    const store = normalizeExceptions(await readProperty(String(issueIdOrKey), EXCEPTION_PROP_KEY));
    return exceptionView(kind === 'text' ? store.text : store.attachments[String(attachmentId)]);
  } catch {
    return null;
  }
}

/** 사유에 개인정보가 들어 있는지 (기본 국가 팩 전체 + 현재 사용자 룰) */
async function reasonHasPii(reason) {
  const rules = await getCustomRules().catch(() => []);
  const packs = getAvailablePacks().map((p) => p.id);
  const r = scanText(reason, { activePacks: packs, disabledPatternIds: [], customPatterns: toScannerPatterns(rules) });
  return r.totalFindings > 0;
}

/**
 * 대상 확인: 사용자 권한으로 이슈를 읽고(볼 수 있는지), 첨부파일이면 그 이슈에 있는지, 권한이 있는지.
 * 반환: { ok:true, issue:{id,key,projectKey}, fileName } | { ok:false, code }
 */
async function checkExceptionTarget(issueIdOrKey, kind, attachmentId, accountId) {
  const key = normalizeIssueKey(issueIdOrKey);
  if (!key) return { ok: false, code: 'invalid_target' };
  const response = await api.asUser().requestJira(route`/rest/api/3/issue/${key}?fields=attachment,project`, { headers: { Accept: 'application/json' } });
  if (!response.ok) return { ok: false, code: 'issue_not_found' };
  const data = await response.json();
  const issue = { id: String(data.id), key: data.key, projectKey: data.fields?.project?.key };
  let fileName = null;
  let ownAttachment = false;
  if (kind === 'attachment') {
    const att = (data.fields?.attachment || []).find((a) => String(a.id) === String(attachmentId));
    if (!att) return { ok: false, code: 'attachment_not_found' };
    fileName = att.filename;
    ownAttachment = Boolean(accountId) && att.author?.accountId === accountId;
  }
  const perm = await api.asUser().requestJira(
    route`/rest/api/3/mypermissions?issueId=${issue.id}&permissions=${EXCEPTION_PERMISSIONS}`,
    { headers: { Accept: 'application/json' } }
  );
  if (!perm.ok) return { ok: false, code: 'exception_forbidden' };
  const permissions = (await perm.json()).permissions;
  if (!canManageException(permissions, kind, { ownAttachment })) return { ok: false, code: 'exception_forbidden' };
  return { ok: true, issue, fileName };
}

/** 지금 결과(건수)를 읽는다: 첨부파일은 파일별 속성, 본문은 켠 소스 합계 */
async function currentCounts(issueId, kind, attachmentId) {
  if (kind === 'attachment') {
    const f = await readProperty(issueId, `pii-scan-file-${attachmentId}`);
    return { status: f?.status || 'unscanned', total: Number(f?.totalFindings) || 0 };
  }
  const [text, settings] = await Promise.all([readProperty(issueId, TEXT_PROP_KEY), getSettings()]);
  const s = textSummaryForAggregate(text, settings.scanTargets);
  return { status: s?.status || 'unscanned', total: Number(s?.total) || 0 };
}

resolver.define('setException', async ({ payload, context }) => {
  const input = normalizeExceptionMark(payload);
  if (!input.ok) return input;
  try {
    if (await reasonHasPii(input.reason)) return { ok: false, code: 'reason_has_pii' };
    const target = await checkExceptionTarget(payload?.issueId, input.kind, input.attachmentId, context?.accountId);
    if (!target.ok) return target;
    const { issue } = target;
    const counts = await currentCounts(issue.id, input.kind, input.attachmentId);
    // 탐지가 있는 결과만 예외로 표시할 수 있다 (안전·미검사·오류는 대상이 아니다)
    if (counts.status !== 'findings') return { ok: false, code: 'exception_not_applicable' };
    const before = await readProperty(issue.id, EXCEPTION_PROP_KEY);
    const next = setException(before, {
      kind: input.kind, attachmentId: input.attachmentId, type: input.type, reason: input.reason,
      by: context?.accountId, at: new Date().toISOString(), total: counts.total,
    });
    await writeExceptions(issue.id, next);
    await rebuildAggregateWithRetry(issue.id);
    await recordEvent('exception', {
      action: 'set', exceptionType: input.type, kind: input.kind, projectKey: issue.projectKey, issueKey: issue.key, issueId: issue.id,
      attachmentId: input.attachmentId, fileName: target.fileName, actor: context?.accountId, total: counts.total,
    });
    const exception = exceptionView(input.kind === 'text' ? next.text : next.attachments[input.attachmentId]);
    return { ok: true, issueId: issue.id, issueKey: issue.key, kind: input.kind, attachmentId: input.attachmentId, exception };
  } catch (err) {
    console.error('[PII Scanner] setException ERROR:', err.message);
    return { ok: false, code: err.message === 'too_many_exceptions' ? 'too_many_exceptions' : 'exception_failed' };
  }
});

resolver.define('clearException', async ({ payload, context }) => {
  const input = normalizeExceptionInput(payload);
  if (!input.ok) return input;
  try {
    const target = await checkExceptionTarget(payload?.issueId, input.kind, input.attachmentId, context?.accountId);
    if (!target.ok) return target;
    const { issue } = target;
    const { store, removed } = clearException(await readProperty(issue.id, EXCEPTION_PROP_KEY), input.kind, input.attachmentId);
    if (!removed) return { ok: true, issueId: issue.id, issueKey: issue.key, kind: input.kind, attachmentId: input.attachmentId, exception: null, unchanged: true };
    await writeExceptions(issue.id, store);
    await rebuildAggregateWithRetry(issue.id);
    const counts = await currentCounts(issue.id, input.kind, input.attachmentId);
    await recordEvent('exception', {
      action: 'cleared', exceptionType: removed.type, kind: input.kind, projectKey: issue.projectKey, issueKey: issue.key, issueId: issue.id,
      attachmentId: input.attachmentId, fileName: target.fileName, actor: context?.accountId, total: counts.total,
    });
    return { ok: true, issueId: issue.id, issueKey: issue.key, kind: input.kind, attachmentId: input.attachmentId, exception: null };
  } catch (err) {
    console.error('[PII Scanner] clearException ERROR:', err.message);
    return { ok: false, code: 'exception_failed' };
  }
});

// (getScanResult·getScanSummary 리졸버는 화면에서 쓰지 않아 지웠다. getScanResult는 사용자 권한 확인 없이
//  앱 권한으로 이슈 속성을 읽었다 — 결정 26)

// ─── 국가 팩 목록 ───

resolver.define('getCountryPacks', async () => {
  return { packs: getAvailablePacks() };
});

// ─── 설정 화면 ───

const NOT_ADMIN = { ok: false, code: 'not_admin', error: 'Jira 관리자만 설정을 바꿀 수 있습니다.' };

// 커스텀 룰 패턴(키워드에는 사람 이름이 들어갈 수 있다)은 Jira 관리자에게만 돌려준다. 리졸버는 메인 화면과 공유되므로
// 관리자 화면이 아니어도 호출될 수 있다(결정 26). 그 밖의 사용자에게는 이름·종류·위험도·켜짐만.
const rulesForViewer = (rules, isAdmin) => (isAdmin ? rules : rules.map(({ pattern: _pattern, ...rest }) => ({ ...rest, pattern: '' })));

resolver.define('getSettingsPage', async () => {
  const [settings, rules, isAdmin] = await Promise.all([getSettings(), getCustomRules(), isJiraAdmin()]);
  return {
    settings,
    packs: getAvailablePacks(),
    patterns: listPatterns(),
    customRules: rulesForViewer(rules, isAdmin),
    maxCustomRules: MAX_CUSTOM_RULES_FREE,
    isAdmin,
  };
});

// 허용 그룹 검색 (설정 화면, Jira 관리자만). 그룹 ID·이름만 돌려준다
resolver.define('searchGroups', async ({ payload }) => {
  if (!(await isJiraAdmin())) return NOT_ADMIN;
  try {
    return await searchJiraGroups(payload?.query);
  } catch (err) {
    console.error('[PII Scanner] searchGroups ERROR:', err.message);
    return { ok: false, code: 'group_search_failed' };
  }
});

resolver.define('saveSettings', async ({ payload, context }) => {
  if (!(await isJiraAdmin())) return NOT_ADMIN;
  const before = await getSettings();
  // 바꾸기 전에 기준선을 고정한다(지문 없는 기존 결과 = 지금 기준, 결정 36)
  const policyBefore = (await getPolicyState({ settings: before })).current;
  const result = await saveSettings(payload);
  if (result.ok) {
    await recordEvent('settings', { action: 'settings.update', actor: context?.accountId, details: result.settings });
    await addPolicyNotice(result, policyBefore);
    // 스캔 대상이 바뀌면 결과가 있는 이슈의 집계(pii-scan, JQL)를 큐에서 다시 만든다(다시 스캔하지 않음, 결정 15)
    if (targetsChanged(before, result.settings)) {
      try {
        await scanQueue.push({ body: { type: 'reaggregate_scan', gen: result.settings.updatedAt, page: 0 } });
        result.reaggregateQueued = true;
      } catch (err) {
        console.error('[PII Scanner] Reaggregate queue failed:', err.message);
        result.reaggregateQueued = false;
      }
    }
  }
  return result;
});

/**
 * 검사 기준 지문이 바뀌었으면 응답에 policyChanged·staleEstimate(결과가 있는 이슈 수, 최대 추정)를 붙인다(결정 36).
 * 다시 검사는 여기서 넣지 않는다: 프로젝트마다 권한·상한·감사 기록이 있는 보고서의 "미검사·이전 기준 항목 다시 검사"로 안내한다.
 */
async function addPolicyNotice(result, policyBefore) {
  try {
    const after = await currentFingerprint(); // 저장한 뒤의 설정·룰을 새로 읽는다
    if (!policyChanged(policyBefore, after)) return;
    result.policyChanged = true;
    result.staleEstimate = await estimateStaleIssues();
  } catch (err) {
    console.error('[PII Scanner] Policy notice failed:', err.message);
  }
}

/** 룰 변경 전 기준선 고정 + 변경 전 지문 */
async function policyBeforeChange() {
  return (await getPolicyState()).current;
}

// ─── 커스텀 룰 CRUD (변경은 관리자만) ───

resolver.define('getCustomRules', async () => {
  const [rules, isAdmin] = await Promise.all([getCustomRules(), isJiraAdmin()]);
  return { rules: rulesForViewer(rules, isAdmin), maxFree: MAX_CUSTOM_RULES_FREE };
});

// 감사 로그에는 룰 이름·종류·위험도만 남긴다. 패턴(키워드·정규식)은 남기지 않는다.
const ruleDetails = (rule) => ({ ruleId: rule?.id, ruleName: rule?.name, ruleType: rule?.type, severity: rule?.severity });

resolver.define('addCustomRule', async ({ payload, context }) => {
  if (!(await isJiraAdmin())) return NOT_ADMIN;
  const policyBefore = await policyBeforeChange();
  const result = await addCustomRule(payload);
  if (result.ok) {
    await recordEvent('settings', { action: 'rule.add', actor: context?.accountId, details: ruleDetails(result.rule) });
    await addPolicyNotice(result, policyBefore);
  }
  return result;
});

resolver.define('deleteCustomRule', async ({ payload, context }) => {
  if (!(await isJiraAdmin())) return NOT_ADMIN;
  const policyBefore = await policyBeforeChange();
  const before = (await getCustomRules()).find((r) => r.id === payload.ruleId);
  const result = await deleteCustomRule(payload.ruleId);
  if (result.ok) {
    await recordEvent('settings', { action: 'rule.delete', actor: context?.accountId, details: ruleDetails(before) });
    await addPolicyNotice(result, policyBefore);
  }
  return result;
});

resolver.define('toggleCustomRule', async ({ payload, context }) => {
  if (!(await isJiraAdmin())) return NOT_ADMIN;
  const policyBefore = await policyBeforeChange();
  const result = await toggleCustomRule(payload.ruleId);
  if (result.ok) {
    const rule = (await getCustomRules()).find((r) => r.id === payload.ruleId);
    await recordEvent('settings', { action: 'rule.toggle', actor: context?.accountId, details: { ...ruleDetails(rule), enabled: result.enabled } });
    await addPolicyNotice(result, policyBefore);
  }
  return result;
});

// ─── 감사 로그 ───
// 접근: 프로젝트를 볼 수 있고(BROWSE_PROJECTS) + Jira 관리자(ADMINISTER) 또는 프로젝트 관리자(ADMINISTER_PROJECTS).
// 설정 변경 기록(전역)은 Jira 관리자만.

const NO_AUDIT_ACCESS = { ok: false, code: 'audit_forbidden', error: 'You need project admin or Jira admin permission to view the audit log.' };
const INVALID_PROJECT = INVALID_PROJECT_KEY;

/** 계정 ID → 표시 이름 (현재 사용자 권한으로 조회, 실패하면 빈 값) */
async function resolveActorNames(events) {
  const ids = [...new Set(events.map((e) => e.actor).filter((a) => a && a !== APP_ACTOR))].slice(0, 90);
  if (!ids.length) return {};
  try {
    const params = new URLSearchParams();
    params.set('maxResults', String(ids.length));
    for (const id of ids) params.append('accountId', id);
    const response = await api.asUser().requestJira(route`/rest/api/3/user/bulk?${params}`, { headers: { Accept: 'application/json' } });
    if (!response.ok) return {};
    const data = await response.json();
    return Object.fromEntries((data.values || []).map((u) => [u.accountId, u.displayName]));
  } catch (e) {
    console.error('[PII Scanner] Actor name lookup failed:', e.message);
    return {};
  }
}

resolver.define('getAuditAccess', async ({ payload }) => {
  const projectKey = normalizeProjectKey(payload?.projectKey);
  if (!projectKey) return INVALID_PROJECT;
  const [canView, isAdmin] = await Promise.all([canViewAudit(projectKey), isJiraAdmin()]);
  return { ok: true, canView, canViewSettings: isAdmin, retentionDays: getRetentionDays() };
});

resolver.define('getAuditLog', async ({ payload }) => {
  const scope = payload?.scope === 'settings' ? 'settings' : 'project';
  try {
    let page;
    if (scope === 'settings') {
      if (!(await isJiraAdmin())) return NO_AUDIT_ACCESS;
      page = await querySettingsEvents(payload?.filters || {});
    } else {
      const projectKey = normalizeProjectKey(payload?.projectKey);
      if (!projectKey || projectKey === SETTINGS_PARTITION) return INVALID_PROJECT;
      if (!(await canViewAudit(projectKey))) return NO_AUDIT_ACCESS;
      page = await queryEvents(projectKey, payload?.filters || {});
    }
    const actorNames = await resolveActorNames(page.events);
    return { ok: true, scope, events: page.events, nextCursor: page.nextCursor, actorNames, retentionDays: getRetentionDays() };
  } catch (err) {
    console.error('[PII Scanner] getAuditLog ERROR:', err.message);
    return { ok: false, code: 'audit_query_failed', error: err.message };
  }
});

// ─── 준수 보고서 (결정 18) ───
// 프로젝트·기간을 받아 정책 설정·현황·기간 내 조치·예외 목록을 한 번에 돌려준다. 건수만, 탐지 값 없음.
// 볼 수 있는 사람은 감사 로그와 같다(프로젝트 관리자·Jira 관리자). 화면이 CSV·인쇄용으로 바꾼다.
const REPORT_EVENT_PAGES = 20; // 50건 × 20 = 최대 1,000건

/**
 * 한 프로젝트의 보고서를 모은다 (단일·여러 프로젝트 보고서 공용). 권한 확인은 부르는 쪽에서 한다.
 * deadline이 지나면 이슈 검색·감사 이벤트 읽기를 멈추고 truncated로 표시한다.
 */
async function collectProjectReport(projectKey, period, { settings, rules, policyState = null, generatedBy, deadline = Infinity }) {
  const found = await searchProjectIssues(projectKey, { deadline });
  if (!found.ok) return null;

  // 기간 내 감사 이벤트 (최신순)
  const events = [];
  let cursor = null;
  let eventsTruncated = false;
  for (let i = 0; i < REPORT_EVENT_PAGES; i++) {
    if (i > 0 && Date.now() >= deadline) { eventsTruncated = true; break; }
    const page = await queryEvents(projectKey, { from: period.from, to: period.to, cursor });
    events.push(...page.events);
    cursor = page.nextCursor;
    if (!cursor) break;
    if (i === REPORT_EVENT_PAGES - 1) eventsTruncated = true;
  }

  const issues = found.issues.map((issue) => ({
    id: String(issue.id),
    key: issue.key,
    attachments: (issue.fields?.attachment || []).map((a) => ({ id: String(a.id), filename: a.filename })),
    scan: issue.properties?.[PROPERTY_KEY] || null,
  }));
  return buildReport({
    projectKey,
    period,
    settings,
    rules,
    issues,
    issuesTruncated: found.truncated,
    events,
    eventsTruncated,
    supportedExtensions: getSupportedExtensions(),
    generatedBy,
    policyState,
  });
}

resolver.define('getComplianceReport', async ({ payload, context }) => {
  const projectKey = normalizeProjectKey(payload?.projectKey);
  if (!projectKey || projectKey === SETTINGS_PARTITION) return INVALID_PROJECT;
  try {
    if (!(await canViewAudit(projectKey))) return NO_AUDIT_ACCESS;
    const period = normalizePeriod({ from: payload?.from, to: payload?.to });
    const [settings, rules] = await Promise.all([getSettings(), getCustomRules().catch(() => [])]);
    const policyState = await getPolicyState({ settings, rules });
    const report = await collectProjectReport(projectKey, period, { settings, rules, policyState, generatedBy: context?.accountId });
    if (!report) return { ok: false, code: 'search_failed' };
    // 이름은 볼 때 현재 사용자 권한으로 (저장하는 것은 accountId뿐)
    // (한 번에 최대 90명 → 생성자·예외 지정자를 먼저)
    const actorNames = await resolveActorNames([
      { actor: report.generatedBy },
      ...report.exceptions.map((x) => ({ actor: x.by })),
      ...report.actions.rows,
    ]);
    console.log(`[PII Scanner] Compliance report ${projectKey}: issues=${report.status.issueCount} events=${report.actions.rows.length} exceptions=${report.exceptions.length}`);
    return { ok: true, report, actorNames };
  } catch (err) {
    console.error('[PII Scanner] getComplianceReport ERROR:', err.message);
    return { ok: false, code: 'report_failed' };
  }
});

// ─── 보고서의 "미검사 항목 먼저 검사" (결정 34) ───
// 보고서와 같은 검색·같은 기준으로 미검사 첨부파일·이슈 본문을 골라 기존 스캔 큐(pii-scan-queue)에 넣기만 한다.
// 이 요청 안에서 직접 검사하지 않는다(시간 제한). 권한은 보고서·본문 백필과 같다(canViewAudit, 서버에서 확인).
// 각 검사는 큐가 감사 로그에 남긴다(trigger 'backfill', actor = 누른 사람). 댓글은 쓰지 않는다.
resolver.define('queueUnscannedScan', async ({ payload, context }) => {
  const projectKey = normalizeProjectKey(payload?.projectKey);
  if (!projectKey || projectKey === SETTINGS_PARTITION) return INVALID_PROJECT;
  try {
    if (!(await canViewAudit(projectKey))) return NO_AUDIT_ACCESS;
    const settings = await getSettings();
    const policyState = await getPolicyState({ settings });
    const found = await searchProjectIssues(projectKey);
    if (!found.ok) return { ok: false, code: 'search_failed' };
    const issues = found.issues.map((issue) => ({
      id: String(issue.id),
      attachments: (issue.fields?.attachment || []).map((a) => ({ id: String(a.id), filename: a.filename, size: a.size })),
      scan: issue.properties?.[PROPERTY_KEY] || null,
    }));
    const picked = pickUnscanned(issues, {
      scanTargets: settings.scanTargets,
      supportedExtensions: getSupportedExtensions(),
      maxFiles: MAX_QUEUE_FILES,
      maxText: MAX_QUEUE_TEXT,
      policy: policyState, // 이전 기준(stale)도 다시 검사한다(결정 36)
    });
    const actor = context?.accountId;
    const textBatches = buildBackfillBatches(picked.textIssueIds, { actor });
    const fileBatches = buildAttachmentScanBatches(picked.files, { actor });
    for (const batch of [...textBatches, ...fileBatches]) await scanQueue.push(batch);
    console.log(`[PII Scanner] Unscanned queued: project=${projectKey} files=${picked.files.length}/${picked.found.files} text=${picked.textIssueIds.length}/${picked.found.text} stale=${picked.stale.files}/${picked.stale.text}`);
    return {
      ok: true,
      queued: { files: picked.files.length, text: picked.textIssueIds.length },
      found: picked.found,
      stale: picked.stale,
      truncated: { files: picked.truncated.files, text: picked.truncated.text, issues: Boolean(found.truncated) },
      max: { files: MAX_QUEUE_FILES, text: MAX_QUEUE_TEXT },
    };
  } catch (err) {
    console.error('[PII Scanner] queueUnscannedScan ERROR:', err.message);
    return { ok: false, code: 'queue_failed' };
  }
});

// ─── 여러 프로젝트 보고서 (결정 33) ───
// 프로젝트 목록: 보고서를 볼 수 있는 프로젝트만 (단일 보고서와 같은 규칙: BROWSE + 프로젝트 관리자 또는 Jira 관리자).
// 후보는 project/search?action=edit(프로젝트 관리 또는 Jira 관리 권한)로 줄이고, 각 프로젝트를 canViewAudit로 다시 확인한다.
const REPORT_PROJECTS_MAX = 300;
const REPORT_PROJECTS_BUDGET_MS = 15_000;

resolver.define('getReportProjects', async () => {
  try {
    const started = Date.now();
    const candidates = [];
    let startAt = 0;
    let truncated = false;
    let last = false;
    while (!last && candidates.length < REPORT_PROJECTS_MAX) {
      const response = await api.asUser().requestJira(
        route`/rest/api/3/project/search?action=edit&startAt=${startAt}&maxResults=50&orderBy=key`,
        { headers: { Accept: 'application/json' } });
      if (!response.ok) return { ok: false, code: 'projects_failed' };
      const data = await response.json();
      for (const p of data.values || []) {
        const key = normalizeProjectKey(p.key);
        if (key && key !== SETTINGS_PARTITION) candidates.push({ key, name: String(p.name || key).slice(0, 200) });
      }
      last = Boolean(data.isLast) || !(data.values || []).length;
      startAt += (data.values || []).length;
    }
    if (!last || candidates.length > REPORT_PROJECTS_MAX) { candidates.length = Math.min(candidates.length, REPORT_PROJECTS_MAX); truncated = true; }
    const deadline = started + REPORT_PROJECTS_BUDGET_MS;
    const allowed = await mapLimit(candidates, 8, async (p) => {
      if (Date.now() >= deadline) { truncated = true; return false; }
      return canViewAudit(p.key);
    });
    const projects = candidates.filter((_, i) => allowed[i]);
    return { ok: true, projects, truncated, max: MAX_MULTI_PROJECTS };
  } catch (err) {
    console.error('[PII Scanner] getReportProjects ERROR:', err.message);
    return { ok: false, code: 'projects_failed' };
  }
});

// 요청한 프로젝트마다 서버에서 권한을 다시 확인한다(클라이언트 목록을 믿지 않는다). 권한이 없으면 키 없이 건수만.
resolver.define('getMultiProjectReport', async ({ payload, context }) => {
  const parsed = normalizeProjectKeys(payload?.projectKeys, { reserved: [SETTINGS_PARTITION] });
  if (!parsed.ok) return parsed;
  try {
    const period = normalizePeriod({ from: payload?.from, to: payload?.to });
    const [settings, rules] = await Promise.all([getSettings(), getCustomRules().catch(() => [])]);
    const policyState = await getPolicyState({ settings, rules });
    const collected = await collectProjects(parsed.keys, {
      canView: canViewAudit,
      collect: (key, { deadline }) => collectProjectReport(key, period, { settings, rules, policyState, generatedBy: context?.accountId, deadline }),
    });
    const report = buildMultiReport({ ...collected, period, requested: parsed.keys.length, generatedBy: context?.accountId });
    const actorNames = await resolveActorNames([{ actor: report.generatedBy }]);
    console.log(`[PII Scanner] Multi-project report: requested=${report.requested} included=${report.projects.length} excluded=${report.excluded} missing=${report.missing.length} failed=${report.failed.length}`);
    return { ok: true, report, actorNames };
  } catch (err) {
    console.error('[PII Scanner] getMultiProjectReport ERROR:', err.message);
    return { ok: false, code: 'report_failed' };
  }
});

// ─── 데모 데이터 (결정 27) ───
// 고른 프로젝트에 가짜 샘플 이슈를 만들고 지운다. 프로젝트 관리자·Jira 관리자만(서버에서 확인, demoService).
// Forge development 환경에서만 동작한다. production·staging은 demo_dev_only로 거절 (결정 44, devOnly.js).

resolver.define('getDemoStatus', async ({ payload, context }) => {
  const denied = demoDevOnlyError(context);
  if (denied) return denied;
  try {
    return await demoStatus(payload?.projectKey);
  } catch (err) {
    console.error('[PII Scanner] getDemoStatus ERROR:', err.message);
    return { ok: false, code: 'demo_failed' };
  }
});

resolver.define('createDemoData', async ({ payload, context }) => {
  const denied = demoDevOnlyError(context);
  if (denied) return denied;
  try {
    return await createDemoData(payload?.projectKey, context?.accountId);
  } catch (err) {
    console.error('[PII Scanner] createDemoData ERROR:', err.message);
    return { ok: false, code: 'demo_failed' };
  }
});

resolver.define('removeDemoData', async ({ payload, context }) => {
  const denied = demoDevOnlyError(context);
  if (denied) return denied;
  try {
    return await removeDemoData(payload?.projectKey, context?.accountId);
  } catch (err) {
    console.error('[PII Scanner] removeDemoData ERROR:', err.message);
    return { ok: false, code: 'demo_failed' };
  }
});

export const handler = resolver.getDefinitions();
