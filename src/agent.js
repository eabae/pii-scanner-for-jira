/**
 * Rovo Agent Actions — PII Scanner
 * 액션 6개: 요약 조회, 첨부파일 목록, 개별 스캔, 텍스트 검사, 예외 목록, 감사 요약.
 * PII Scanner 에이전트가 쓰고, rovo:mcp로 Rovo Studio의 다른 에이전트도 도구로 쓴다(결정 25).
 *
 * 원칙
 * - Forge 액션 핸들러 시그니처는 (payload, context). 입력값은 payload 최상위 키로 온다.
 * - 탐지된 값은 원문이든 마스킹이든 돌려주지 않는다. 유형별·위험도별 건수만 돌려준다.
 * - Jira 조회·다운로드는 asUser()로 한다. 에이전트를 쓰는 사람이 볼 수 없는 프로젝트·이슈는 조회되지 않는다.
 * - 입력값(projectKey, issueKey, attachmentId, 날짜)은 형식을 검사한 뒤에만 JQL·경로·조회에 넣는다.
 * - 유형 이름은 패턴 ID + 영어 표시 이름으로 돌려준다(결정 25). 에이전트가 사용자 언어로 옮긴다.
 */
import api, { route } from '@forge/api';
import { PROPERTY_KEY, scanAndRecord } from './scanService';
import {
  normalizeProjectKey, normalizeIssueKey, normalizeAttachmentId, normalizeDateInput, normalizeExceptionType,
} from './agentInput';
import { projectListJql } from './textBulk';
import { summarizeIssueText } from './agentText';
import { getSettings } from './settings';
import { offTargets, refuseIfTargetOff } from './scanTargets';
import { scanText } from './engine/scanner';
import { getAvailablePacks } from './patterns';
import { getCustomRules, toScannerPatterns } from './customRules';
import { recordScanEvent, canViewAudit, queryEvents, getRetentionDays } from './audit';
import { buildAuditSummary, READ_LIMITS } from './auditTrend';
import { statusSummary, normalizePeriod } from './report';
import {
  typeCounts, addTypeCounts, sortedTypes, normalizeCheckText, checkTextResult, checkTextAuditSummary,
  exceptionsView, auditSummaryView, attachmentListItem,
} from './agentViews';

/** 첨부파일 대상이 꺼져 있을 때 응답 (결정 15) */
const ATTACHMENT_TARGET_OFF_MESSAGE = 'Attachment scanning is turned off by a Jira admin in PII Scanner settings. Previously stored attachment results are kept but not counted.';

const MAX_SUMMARY_ISSUES = 500;
const MAX_LIST_ATTACHMENTS = 50;
const PAGE_SIZE = 100;

/** 입력값이 없으면 Rovo가 넘겨준 화면 컨텍스트(이슈 보기 등)에서 가져온다 */
function jiraContext(payload) {
  return payload?.context?.jira || {};
}

function invalid(field, hint) {
  return { status: 'invalid_input', error: `invalid_${field}`, message: hint };
}

function fileSummaryOf(issue, attachmentId) {
  return issue.properties?.[PROPERTY_KEY]?.files?.[String(attachmentId)] || null;
}

/** 건수만 남긴 패턴 요약 [{ patternId, type(영어 이름), count }] — 값은 들어 있지 않다 (결정 25) */
function patternCounts(byPattern) {
  return typeCounts(byPattern);
}

/** 사용자 권한으로 프로젝트의 첨부파일 있는 이슈(withText면 본문 탐지 이슈도)를 페이지 단위로 받는다 */
async function searchIssuesWithAttachments(projectKey, fields, maxIssues, { withText = false } = {}) {
  // projectKey는 normalizeProjectKey를 통과한 값만 들어온다 → 따옴표·연산자를 넣을 수 없음
  // withText: 본문 탐지가 있는 이슈(첨부파일 없음)도 포함. 인덱스가 아직 없어 400이면 첨부파일 조건만으로 다시 검색한다.
  let jql = projectListJql(projectKey, { withText });
  const issues = [];
  let nextPageToken;
  for (;;) {
    const url = nextPageToken
      ? route`/rest/api/3/search/jql?jql=${jql}&maxResults=${PAGE_SIZE}&fields=${fields}&properties=${PROPERTY_KEY}&nextPageToken=${nextPageToken}`
      : route`/rest/api/3/search/jql?jql=${jql}&maxResults=${PAGE_SIZE}&fields=${fields}&properties=${PROPERTY_KEY}`;
    const response = await api.asUser().requestJira(url, { headers: { Accept: 'application/json' } });
    if (!response.ok && response.status === 400 && withText && !issues.length && !nextPageToken) {
      withText = false;
      jql = projectListJql(projectKey, { withText: false });
      continue;
    }
    if (!response.ok) return { ok: false, status: response.status };
    const data = await response.json();
    issues.push(...(data.issues || []));
    nextPageToken = data.isLast === false ? data.nextPageToken : undefined;
    if (!nextPageToken || issues.length >= maxIssues) break;
  }
  return { ok: true, issues: issues.slice(0, maxIssues), truncated: Boolean(nextPageToken) };
}

function searchError(projectKey, status) {
  if (status === 400 || status === 404) {
    return { status: 'not_found', error: 'project_not_found', message: `Project ${projectKey} was not found or you do not have permission to browse it.` };
  }
  return { status: 'error', error: `search_failed (${status})`, message: `Failed to query project ${projectKey}.` };
}

/**
 * Action: get-scan-summary
 * 프로젝트별 PII 스캔 요약 통계 (건수만)
 */
export const getScanSummary = async (payload) => {
  const projectKey = normalizeProjectKey(payload?.projectKey ?? jiraContext(payload).projectKey);
  if (!projectKey) return invalid('project_key', 'Provide a Jira project key such as "HR" or "SUP".');

  const [result, settings] = await Promise.all([
    searchIssuesWithAttachments(projectKey, 'attachment', MAX_SUMMARY_ISSUES, { withText: true }),
    getSettings(),
  ]);
  if (!result.ok) return searchError(projectKey, result.status);
  const targets = settings.scanTargets;
  const attachmentsOn = targets.attachments !== false;

  let totalAttachments = 0;
  let issuesWithAttachments = 0;
  let scanned = 0;
  let withFindings = 0;
  let clean = 0;
  let unscanned = 0;
  let notScannable = 0;
  let excepted = 0;
  const byType = {};
  const severityCounts = { high: 0, medium: 0, low: 0 };

  for (const issue of result.issues) {
    if ((issue.fields?.attachment || []).length) issuesWithAttachments++;
    for (const att of issue.fields?.attachment || []) {
      totalAttachments++;
      if (!attachmentsOn) continue; // 끈 대상: 파일 수만 센다
      const summary = fileSummaryOf(issue, att.id);

      if (!summary || summary.status === 'unscanned') {
        unscanned++;
        continue;
      }
      scanned++;
      if (summary.exception) {
        excepted++; // 예외(오탐·허용): 건수·유형에 넣지 않는다 (결정 17)
      } else if (summary.status === 'clean') {
        clean++;
      } else if (summary.status === 'findings') {
        withFindings++;
        addTypeCounts(byType, summary.byPattern, 'files');
        for (const [sev, count] of Object.entries(summary.bySeverity || {})) {
          severityCounts[sev] = (severityCounts[sev] || 0) + count;
        }
      } else {
        notScannable++; // unscannable / error
      }
    }
  }

  const off = offTargets(targets);
  return {
    projectKey,
    scanTargetsOff: off,
    ...(attachmentsOn ? {} : { attachmentScanTarget: 'off', attachmentNote: ATTACHMENT_TARGET_OFF_MESSAGE }),
    issuesWithAttachments,
    issueLimitReached: result.truncated,
    totalAttachments,
    scanned,
    unscanned,
    withFindings,
    clean,
    notScannable,
    excepted,
    findingsByType: sortedTypes(byType),
    findingsBySeverity: severityCounts,
    scanCoverage: attachmentsOn && totalAttachments > 0 ? `${Math.round((scanned / totalAttachments) * 100)}%` : '0%',
    // 이슈 본문(요약·설명·댓글) 탐지. 본문 탐지가 있거나 첨부파일이 있는 이슈 중 스캔된 것만 집계된다.
    issueText: summarizeIssueText(result.issues.map((i) => i.properties?.[PROPERTY_KEY]?.text), targets),
    note: 'Counts only. Detected values are never stored or returned. findingsByType gives patternId and an English type name; translate type names into the user\'s language. issueText covers issue summary, description and comments. Scan targets listed in scanTargetsOff are turned off by a Jira admin and are not counted. "excepted" items were marked by a user as a false positive or an accepted risk and are not counted.',
  };
};

/**
 * Action: get-project-attachments
 * 프로젝트 첨부파일 + 스캔 상태 목록 (건수만)
 */
export const getAttachments = async (payload) => {
  const projectKey = normalizeProjectKey(payload?.projectKey ?? jiraContext(payload).projectKey);
  if (!projectKey) return invalid('project_key', 'Provide a Jira project key such as "HR" or "SUP".');

  const [result, settings] = await Promise.all([
    searchIssuesWithAttachments(projectKey, 'attachment', MAX_SUMMARY_ISSUES),
    getSettings(),
  ]);
  if (!result.ok) return searchError(projectKey, result.status);
  const attachmentsOn = settings.scanTargets.attachments !== false;

  // 이슈 요약·설명·댓글은 스캔 대상 본문이라 요청하지도, 돌려주지도 않는다(이슈 키만). 결정 37
  const attachments = [];
  for (const issue of result.issues) {
    for (const att of issue.fields?.attachment || []) {
      attachments.push(attachmentListItem(issue, att, fileSummaryOf(issue, att.id), attachmentsOn));
    }
  }

  // 위험도순 정렬 (findings → clean → unscanned → 그 밖, 같은 상태면 건수 많은 순)
  const order = { findings: 0, clean: 1, unscanned: 2, unscannable: 3, error: 4, excepted: 5, target_off: 6 };
  attachments.sort((a, b) => {
    const diff = (order[a.scanStatus] ?? 9) - (order[b.scanStatus] ?? 9);
    return diff !== 0 ? diff : (b.totalFindings || 0) - (a.totalFindings || 0);
  });

  return {
    projectKey,
    total: attachments.length,
    returned: Math.min(attachments.length, MAX_LIST_ATTACHMENTS),
    attachments: attachments.slice(0, MAX_LIST_ATTACHMENTS),
    ...(attachmentsOn ? {} : { attachmentScanTarget: 'off', attachmentNote: ATTACHMENT_TARGET_OFF_MESSAGE }),
    note: 'Counts only. Detected values are never stored or returned.',
  };
};

/**
 * Action: scan-attachment
 * 개별 첨부파일 스캔 실행
 * - 첨부파일이 그 이슈에 실제로 있는지 사용자 권한으로 확인하고, 파일 이름도 Jira에서 가져온다(입력값을 믿지 않음).
 */
export const scanAttachment = async (payload, context) => {
  const ctx = jiraContext(payload);
  const issueKey = normalizeIssueKey(payload?.issueKey ?? ctx.issueKey ?? ctx.issueId);
  const attachmentId = normalizeAttachmentId(payload?.attachmentId);
  if (!issueKey) return invalid('issue_key', 'Provide the issue key (for example "HR-12") that holds the attachment.');
  if (!attachmentId) return invalid('attachment_id', 'Provide the numeric attachment ID. Use the attachment list action to find it.');
  if (refuseIfTargetOff(await getSettings(), 'attachments')) {
    return { status: 'target_off', error: 'target_off', target: 'attachments', attachmentId, message: ATTACHMENT_TARGET_OFF_MESSAGE };
  }

  try {
    const response = await api.asUser().requestJira(
      route`/rest/api/3/issue/${issueKey}?fields=attachment`,
      { headers: { Accept: 'application/json' } }
    );
    if (!response.ok) {
      return { status: 'not_found', error: 'issue_not_found', message: `Issue ${issueKey} was not found or you do not have permission to view it.` };
    }
    const issue = await response.json();
    const att = (issue.fields?.attachment || []).find((a) => String(a.id) === attachmentId);
    if (!att) {
      return { status: 'not_found', error: 'attachment_not_found', message: `Attachment ${attachmentId} is not on issue ${issue.key || issueKey}.` };
    }

    // 탐지 값은 저장하지도, 에이전트 응답에 넣지도 않는다 (유형별 건수만)
    const { summary, skipped } = await scanAndRecord({
      attachmentId,
      fileName: att.filename,
      size: att.size, // 5MB를 넘으면 받지 않고 size_exceeded (결정 38)
      issueIdOrKey: issue.key || issueKey,
      asUser: true,
      audit: { trigger: 'agent', actor: context?.principal?.accountId },
    });

    if (skipped) return { status: 'target_off', error: 'target_off', target: 'attachments', attachmentId, message: ATTACHMENT_TARGET_OFF_MESSAGE };
    const base = {
      issueKey: issue.key || issueKey,
      attachmentId,
      fileName: att.filename,
      status: summary.status,
      scannedAt: summary.scannedAt,
    };
    if (summary.status === 'unscannable' || summary.status === 'error') {
      return { ...base, error: summary.error, message: `${att.filename} could not be scanned (${summary.error}).` };
    }
    return {
      ...base,
      warning: summary.warning || null,
      totalFindings: summary.totalFindings || 0,
      findingsBySeverity: summary.bySeverity || null,
      findingsByType: patternCounts(summary.byPattern),
      message: summary.totalFindings > 0
        ? `${summary.totalFindings} suspected personal data item(s) found in ${att.filename}. Values are shown only (masked) in the app's detail view.`
        : `No personal data detected in ${att.filename}.`,
    };
  } catch (err) {
    console.error('[PII Scanner] Agent scan failed', err.message);
    return { status: 'error', error: 'scan_failed', attachmentId };
  }
};

// ─── 다른 에이전트도 쓰는 액션 (결정 25) ───

/** 사용자가 프로젝트를 볼 수 있는지 (asUser) */
async function canBrowseProject(projectKey) {
  try {
    const response = await api.asUser().requestJira(
      route`/rest/api/3/mypermissions?projectKey=${projectKey}&permissions=BROWSE_PROJECTS`,
      { headers: { Accept: 'application/json' } }
    );
    if (!response.ok) return false;
    const data = await response.json();
    return Boolean(data.permissions?.BROWSE_PROJECTS?.havePermission);
  } catch {
    return false;
  }
}

function projectNotFound(projectKey) {
  return { status: 'not_found', error: 'project_not_found', message: `Project ${projectKey} was not found or you do not have permission to browse it.` };
}

function auditForbidden(projectKey) {
  return {
    status: 'forbidden',
    error: 'audit_access_required',
    message: `Only Jira admins and project admins of ${projectKey} can see this. Ask a project admin, or open PII Scanner > Audit log in Jira.`,
  };
}

/**
 * Action: check-text-for-pii
 * 텍스트에 개인정보가 있는지 — 유형별 건수·심각도만. 텍스트도 결과 값도 저장하지 않는다.
 * 다른 에이전트가 댓글·페이지·답변을 올리기 전에 확인하는 용도.
 * 감사 로그: 프로젝트를 알면(입력 또는 화면 컨텍스트) 그 프로젝트에 trigger 'agent', source 'agent_text'로 건수만.
 */
export const checkTextForPii = async (payload, context) => {
  const input = normalizeCheckText(payload?.text);
  if (!input.ok) return { status: 'invalid_input', error: input.error, message: input.message };
  const rawProject = payload?.projectKey ?? jiraContext(payload).projectKey;
  const projectKey = rawProject === undefined || rawProject === null || rawProject === '' ? null : normalizeProjectKey(rawProject);
  if (rawProject && !projectKey) return invalid('project_key', 'projectKey must be a Jira project key such as "HR", or omitted.');

  try {
    if (projectKey && !(await canBrowseProject(projectKey))) return projectNotFound(projectKey);
    const [settings, rules] = await Promise.all([getSettings(), getCustomRules().catch(() => [])]);
    const result = scanText(input.text, {
      activePacks: settings.activePacks,
      disabledPatternIds: settings.disabledPatterns,
      optInPatternIds: settings.enabledPatterns,
      customPatterns: toScannerPatterns(rules),
    });
    const view = checkTextResult(result);
    let auditLogged = false;
    if (projectKey) {
      const event = await recordScanEvent({
        summary: checkTextAuditSummary(result),
        projectKey,
        actor: context?.principal?.accountId,
        trigger: 'agent',
        source: 'agent_text',
      });
      auditLogged = Boolean(event);
    }
    return {
      ...view,
      checkedCharacters: input.text.length,
      activePacks: settings.activePacks,
      ...(projectKey ? { projectKey } : {}),
      auditLogged,
      message: view.totalFindings > 0
        ? `${view.totalFindings} suspected personal data item(s) found. Remove or rewrite them before posting.`
        : 'No personal data detected with the current PII Scanner settings.',
      note: 'Counts only. The text and the detected values are not stored or returned. Detection uses the country packs and custom rules a Jira admin enabled in PII Scanner settings.',
    };
  } catch (err) {
    console.error('[PII Scanner] Agent text check failed', err.message);
    return { status: 'error', error: 'check_failed' };
  }
};

/** 사유 검사: 모든 국가 팩 + 사용자 규칙 (예외 지정 때 서버 검사와 같다, 결정 17) */
function reasonChecker(rules) {
  const opts = { activePacks: getAvailablePacks().map((p) => p.id), disabledPatternIds: [], customPatterns: toScannerPatterns(rules) };
  return (reason) => scanText(reason, opts).totalFindings > 0;
}

/** accountId → 표시 이름 (asUser, 최대 90명) */
async function displayNames(accountIds) {
  const ids = [...new Set((accountIds || []).filter((a) => a && /^[A-Za-z0-9:_-]{1,128}$/.test(a)))].slice(0, 90);
  if (!ids.length) return {};
  try {
    const params = new URLSearchParams();
    params.set('maxResults', String(ids.length));
    for (const id of ids) params.append('accountId', id);
    const response = await api.asUser().requestJira(route`/rest/api/3/user/bulk?${params}`, { headers: { Accept: 'application/json' } });
    if (!response.ok) return {};
    const data = await response.json();
    return Object.fromEntries((data.values || []).map((u) => [u.accountId, u.displayName]));
  } catch {
    return {};
  }
}

/**
 * Action: get-exceptions
 * 프로젝트의 예외(오탐·허용) 목록: 대상, 유형, 지정자, 일시, 지정할 때 건수.
 * 사유는 감사 로그를 볼 수 있는 사람(프로젝트 관리자·Jira 관리자)에게만, 사유에 개인정보가 보이면 빼고 표시만 한다.
 */
export const getExceptions = async (payload) => {
  const projectKey = normalizeProjectKey(payload?.projectKey ?? jiraContext(payload).projectKey);
  if (!projectKey) return invalid('project_key', 'Provide a Jira project key such as "HR" or "SUP".');
  const since = normalizeDateInput(payload?.since);
  const until = normalizeDateInput(payload?.until, { endOfDay: true });
  if (!since.ok) return invalid('since', 'since must be an ISO date such as 2026-12-01.');
  if (!until.ok) return invalid('until', 'until must be an ISO date such as 2026-12-31.');
  const rawType = payload?.exceptionType;
  const exceptionType = rawType ? normalizeExceptionType(rawType) : null;
  if (rawType && !exceptionType) return invalid('exception_type', 'exceptionType must be false_positive or accepted_risk, or omitted.');

  try {
    const [result, settings, isAuditor] = await Promise.all([
      searchIssuesWithAttachments(projectKey, 'attachment', MAX_SUMMARY_ISSUES, { withText: true }),
      getSettings(),
      canViewAudit(projectKey),
    ]);
    if (!result.ok) return searchError(projectKey, result.status);
    const issues = result.issues.map((issue) => ({
      id: String(issue.id),
      key: issue.key,
      attachments: (issue.fields?.attachment || []).map((a) => ({ id: String(a.id), filename: a.filename })),
      scan: issue.properties?.[PROPERTY_KEY] || null,
    }));
    const { exceptions } = statusSummary(issues, { scanTargets: settings.scanTargets });
    const rules = isAuditor ? await getCustomRules().catch(() => []) : [];
    const names = await displayNames(exceptions.map((x) => x.by));
    const view = exceptionsView(exceptions, {
      includeReason: isAuditor,
      reasonHasPii: isAuditor ? reasonChecker(rules) : undefined,
      names,
      from: since.ms,
      to: until.ms,
      exceptionType,
    });
    return {
      projectKey,
      ...(since.ms !== null || until.ms !== null ? {
        period: { since: since.ms !== null ? new Date(since.ms).toISOString() : null, until: until.ms !== null ? new Date(until.ms).toISOString() : null },
      } : {}),
      ...view,
      reasonsIncluded: isAuditor,
      issueLimitReached: result.truncated,
      note: `${isAuditor ? 'Reasons are included because you are a project or Jira admin; a reason that appears to contain personal data is withheld.' : 'Reasons are shown only to project admins and Jira admins.'} Excepted items are not counted as findings. An exception is lifted automatically when a later scan finds more items. Issue text exceptions on issues without attachments may be missing from this list.`,
    };
  } catch (err) {
    console.error('[PII Scanner] Agent exception list failed', err.message);
    return { status: 'error', error: 'exceptions_failed' };
  }
};

/**
 * Action: get-audit-summary
 * 프로젝트·기간의 감사 요약(건수만): 스캔 수, 발견 수, 삭제 수, 예외 지정·해제 수
 * + 이슈별 고위험 추이(issueTrend): 직전 같은 길이 기간 대비 HIGH 증감, 주요 유형, 파일 이름, 원인 단서 (결정 30).
 * 볼 수 있는 사람은 감사 로그와 같다(프로젝트 관리자·Jira 관리자, 결정 13). 권한이 없으면 이벤트를 읽지 않는다.
 */
export const getAuditSummary = async (payload) => {
  const projectKey = normalizeProjectKey(payload?.projectKey ?? jiraContext(payload).projectKey);
  if (!projectKey) return invalid('project_key', 'Provide a Jira project key such as "HR" or "SUP".');
  const since = normalizeDateInput(payload?.since);
  const until = normalizeDateInput(payload?.until, { endOfDay: true });
  if (!since.ok) return invalid('since', 'since must be an ISO date such as 2026-12-01.');
  if (!until.ok) return invalid('until', 'until must be an ISO date such as 2026-12-31.');

  try {
    const period = normalizePeriod({ from: since.ms ?? undefined, to: until.ms ?? undefined });
    const result = await buildAuditSummary({ projectKey, period }, {
      canView: canViewAudit,
      query: (key, q) => queryEvents(key, q, { limit: READ_LIMITS.pageSize }),
      summarize: auditSummaryView,
      retentionDays: getRetentionDays(),
    });
    if (result.forbidden) return auditForbidden(projectKey);
    const iso = (ms) => new Date(ms).toISOString();
    return {
      projectKey,
      period: { since: iso(result.period.from), until: iso(result.period.to) },
      previousPeriod: { since: iso(result.previousPeriod.from), until: iso(result.previousPeriod.to) },
      ...result.summary,
      eventLimitReached: result.eventLimitReached,
      issueTrend: result.issueTrend,
      ...(result.previousPeriodBeforeRetention ? { previousPeriodBeforeRetention: true } : {}),
      note: 'Counts only, from the PII Scanner audit log. Default period is the last 30 days (maximum 400 days). Detected values are never logged. '
        + 'issueTrend compares each issue with the previous period of the same length (see issueTrend.definition); '
        + 'activityInPeriod lists the kinds of audit events on that issue in the period, as facts for explaining a change. '
        + 'If issueTrend.truncated is true, the audit log had more events than could be read and the comparison is incomplete. '
        + 'previousPeriodBeforeRetention means part of the previous period is older than the audit retention period, so previousPeriod may be too low.',
    };
  } catch (err) {
    console.error('[PII Scanner] Agent audit summary failed', err.message);
    return { status: 'error', error: 'audit_summary_failed' };
  }
};
