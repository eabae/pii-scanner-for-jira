/**
 * 이슈 본문(요약·설명·댓글) 스캔 서비스
 *
 * - 매번 이슈의 현재 본문 전체(켜 둔 소스)를 읽어 다시 스캔하고 pii-scan-text를 통째로 쓴다.
 *   여러 이벤트가 겹쳐도 "마지막으로 쓴 값 = 그 시점 Jira 본문 전체"가 되어 부분 병합 경쟁이 없다.
 * - 쓴 뒤 이슈 집계(pii-scan)를 결정 3의 재시도 방식으로 다시 만든다.
 * - 저장은 건수만(결정 1). 마스킹 값은 detail 요청의 응답으로만 돌려준다.
 * - 이 앱이 쓴 댓글은 스캔하지 않는다(루프 방지). 트리거에도 ignoreSelf 필터를 건다.
 */
import api, { route } from '@forge/api';
import { scanText } from './engine/scanner';
import { getCustomRules, toScannerPatterns } from './customRules';
import { getSettings } from './settings';
import { putProperty, readProperty, deleteProperty, rebuildAggregateWithRetry, postAdfComment, updateAdfComment, releaseExceptionIfIncreased } from './scanService';
import { COMMENT_PROP_KEY, planTextComment, normalizeCommentRecord, decideCommentAction, adoptExistingComment } from './commentAdf';
import { recordScanEvent } from './audit';
import { targetOffResponse } from './scanTargets';
import { policyFingerprint } from './policyFingerprint';
import { allowTextCommentCreate } from './demoData';
import {
  TEXT_PROP_KEY,
  COMMENT_PREFIX,
  adfToText,
  humanComments,
  toSourceResult,
  buildTextResult,
  auditSourceOf,
  enabledSources,
  textSummaryForAggregate,
} from './issueText';

const COMMENT_PAGE = 100;
const MAX_COMMENTS = 1000;
const MAX_DETAIL_FINDINGS = 500;

function requester(asUser) {
  return asUser ? api.asUser() : api.asApp();
}

let appAccountIdPromise = null;
/** 앱 계정 ID (asApp으로 /myself). 실패하면 null → 작성자 유형 + 앱 댓글 첫 줄로 판단한다. */
export function getAppAccountId() {
  if (!appAccountIdPromise) {
    appAccountIdPromise = api.asApp().requestJira(route`/rest/api/3/myself`, { headers: { Accept: 'application/json' } })
      .then(async (r) => (r.ok ? (await r.json()).accountId || null : null))
      .catch(() => null)
      .then((id) => { if (!id) appAccountIdPromise = null; return id; });
  }
  return appAccountIdPromise;
}

/** 이슈 요약·설명·프로젝트 + 댓글(최대 1,000개). 실패하면 { ok:false, status } */
async function fetchIssueText(issueIdOrKey, { asUser, withComments }) {
  const res = await requester(asUser).requestJira(
    route`/rest/api/3/issue/${issueIdOrKey}?fields=summary,description,project,labels`,
    { headers: { Accept: 'application/json' } }
  );
  if (!res.ok) return { ok: false, status: res.status };
  const issue = await res.json();
  const comments = [];
  if (withComments) {
    for (let startAt = 0; startAt < MAX_COMMENTS; startAt += COMMENT_PAGE) {
      const cr = await requester(asUser).requestJira(
        route`/rest/api/3/issue/${issue.id}/comment?startAt=${startAt}&maxResults=${COMMENT_PAGE}&orderBy=created`,
        { headers: { Accept: 'application/json' } }
      );
      if (!cr.ok) return { ok: false, status: cr.status };
      const page = await cr.json();
      comments.push(...(page.comments || []));
      if (!page.comments?.length || startAt + COMMENT_PAGE >= (page.total ?? 0)) break;
    }
  }
  return { ok: true, issue, comments };
}

async function scanOptions(settings) {
  const rules = await getCustomRules();
  return {
    activePacks: settings.activePacks,
    disabledPatternIds: settings.disabledPatterns,
    optInPatternIds: settings.enabledPatterns,
    customPatterns: toScannerPatterns(rules),
    // scanText는 이 키를 쓰지 않는다. 결과에 함께 저장할 검사 기준 지문(결정 36)
    policy: policyFingerprint(settings, rules),
  };
}

/** 감사 로그 입력용 요약 (buildScanEvent가 읽는 모양, 건수만) */
function auditSummary(r) {
  return { status: r.status, totalFindings: r.total || 0, bySeverity: r.bySeverity, byPattern: r.byPattern, error: r.error };
}

/**
 * 이슈 본문을 스캔하고 pii-scan-text·pii-scan을 갱신한다.
 * @param {object} p
 * @param {string} p.issueIdOrKey
 * @param {boolean} [p.asUser]    수동 스캔: 사용자 권한으로 읽는다(볼 수 없는 이슈는 not_found). 쓰기는 앱 권한.
 * @param {string[]|null} [p.changed] 이번에 바뀐 소스 키(summary, description, comment-<id>). null이면 전체.
 * @param {boolean} [p.comment]   탐지 댓글 허용 여부(설정 commentOnFindings도 켜져 있어야 함)
 * @param {boolean} [p.demoJob]   데모 데이터가 넣은 본문 작업(reason 'demo'). 데모 이슈에 새 댓글을 다는 유일한 자동 작업(결정 41)
 * @param {boolean} [p.detail]    마스킹 값을 응답에 담는다(저장 안 함)
 * @param {{trigger, actor}} p.audit
 */
export async function scanIssueText({ issueIdOrKey, asUser = false, changed = null, comment = true, demoJob = false, detail = false, audit = {} }) {
  const settings = await getSettings();
  const enabled = enabledSources(settings);
  const trigger = audit.trigger || 'manual';
  const withComments = enabled.includes('comments');
  // 본문 대상(요약·설명·댓글)이 모두 꺼져 있으면 읽지도 쓰지도 않는다. 저장된 결과는 그대로 둔다(결정 15).
  if (!enabled.length) return targetOffResponse('text');

  // 수동 스캔: 사용자가 볼 수 있는 이슈인지 먼저 확인한다.
  // 저장할 건수는 앱 권한으로 읽은 전체 본문으로 계산한다 → 제한 댓글을 못 보는 사용자가 스캔해도 결과가 줄지 않는다.
  // 마스킹 값(detail)은 사용자 권한으로 읽은 본문에서만 만든다 → 볼 수 없는 댓글의 값은 돌려주지 않는다.
  let userView = null;
  if (asUser) {
    userView = await fetchIssueText(issueIdOrKey, { asUser: true, withComments: detail && withComments });
    if (!userView.ok) {
      if (userView.status === 429) return { ok: false, code: 'rate_limited' };
      return { ok: false, code: 'issue_not_found' };
    }
  }
  const fetched = await fetchIssueText(userView ? userView.issue.id : issueIdOrKey, { asUser: false, withComments });

  if (!fetched.ok) {
    // 요청 한도: 결과를 쓰지 않고 던져서 큐가 나중에 다시 시도하게 한다
    if (fetched.status === 429) throw new Error('issue_read_failed (429)');
    const code = `issue_read_failed (${fetched.status})`;
    if (!asUser && fetched.status === 404) return { ok: false, code: 'issue_not_found' }; // 지워진 이슈: 쓸 곳이 없다
    const prevOnError = await readProperty(issueIdOrKey, TEXT_PROP_KEY);
    const result = buildTextResult({ enabled, error: code, trigger, previous: prevOnError });
    await putProperty(issueIdOrKey, TEXT_PROP_KEY, result);
    await rebuildAggregateWithRetry(issueIdOrKey);
    await recordScanEvent({ summary: { status: 'error', error: code }, issueIdOrKey, actor: audit.actor, trigger, source: 'text' });
    return { ok: true, result };
  }

  const { issue, comments } = fetched;
  const opts = await scanOptions(settings);
  const now = new Date();
  const scannedAt = now.toISOString();
  const scanOne = (key, text) => toSourceResult(scanText(text, opts), scannedAt);

  const fields = issue.fields || {};
  const summary = enabled.includes('summary') ? scanOne('summary', String(fields.summary || '')) : undefined;
  const description = enabled.includes('description') ? scanOne('description', adfToText(fields.description)) : undefined;
  const commentResults = [];
  if (enabled.includes('comments')) {
    const appAccountId = await getAppAccountId();
    // 앱(이 앱·다른 앱·봇)이 쓴 댓글은 건너뛴다 (결정 20)
    for (const c of humanComments(comments, { appAccountId })) {
      commentResults.push({ id: c.id, result: scanOne(COMMENT_PREFIX + c.id, c.text) });
    }
  }

  const issueId = String(issue.id);
  const previous = await readProperty(issueId, TEXT_PROP_KEY);
  // 끈 소스의 이전 결과는 previous에서 옮겨 남긴다(합계에는 넣지 않음)
  const result = buildTextResult({ summary, description, comments: commentResults, enabled, trigger, now, previous, policy: opts.policy });
  await putProperty(issueId, TEXT_PROP_KEY, result);
  // 본문 예외: 켠 소스 합계가 지정할 때보다 늘었으면 해제(결정 17)
  const counted = textSummaryForAggregate(result, settings.scanTargets);
  if (counted) await releaseExceptionIfIncreased(issueId, { kind: 'text', status: counted.status, total: counted.total });
  await rebuildAggregateWithRetry(issueId);

  // 이번 작업에서 다시 본 소스 (전체 스캔이면 모든 소스)
  const allKeys = [
    ...(summary ? ['summary'] : []),
    ...(description ? ['description'] : []),
    ...commentResults.map((c) => COMMENT_PREFIX + c.id),
  ];
  const changedKeys = changed === null ? allKeys : changed.filter((k) => allKeys.includes(k));

  // 알림 댓글 (결정 29): 이슈당 하나를 현재 상태로 고쳐 쓴다. 새로 다는 것은 comment가 켜진 작업에서만.
  if (settings.commentOnFindings) {
    try {
      // 데모 이슈의 트리거 작업은 고쳐 쓰기만 한다 → 동시에 돌아도 경고 댓글은 데모 작업이 단 하나 (결정 41)
      const allowCreate = allowTextCommentCreate({ comment, demoJob, trigger, labels: fields.labels });
      await syncTextComment({ issueId, result, settings, comments: withComments ? comments : null, allowCreate });
    } catch (err) {
      console.error(`[PII Scanner] Comment sync failed: issue=${issueId} ${err.message}`);
    }
  }

  // 감사 로그: 바뀐 소스마다 한 건 (전체 스캔은 합계 한 건). 건수만.
  const base = { issueIdOrKey: issueId, issueId, issueKey: issue.key, projectKey: fields.project?.key, actor: audit.actor, trigger };
  if (changed === null) {
    await recordScanEvent({ ...base, summary: auditSummary(result), source: 'text' });
  } else {
    const resultOf = (key) => {
      if (key === 'summary') return summary;
      if (key === 'description') return description;
      return commentResults.find((c) => COMMENT_PREFIX + c.id === key)?.result;
    };
    await Promise.all(changedKeys.map((key) => {
      const r = resultOf(key);
      return r ? recordScanEvent({ ...base, summary: auditSummary(r), source: auditSourceOf(key), commentId: key.startsWith(COMMENT_PREFIX) ? key.slice(COMMENT_PREFIX.length) : undefined }) : null;
    }));
  }

  const out = { ok: true, issueId, issueKey: issue.key, result };
  if (detail && userView) {
    // 사용자가 볼 수 있는 본문만 다시 스캔해 마스킹 값을 만든다 (응답으로만, 저장 안 함)
    const findingsBySource = {};
    const collect = (key, text) => {
      const r = scanText(text, opts);
      if (r.totalFindings > 0) findingsBySource[key] = r.findings;
    };
    const uf = userView.issue.fields || {};
    if (enabled.includes('summary')) collect('summary', String(uf.summary || ''));
    if (enabled.includes('description')) collect('description', adfToText(uf.description));
    if (withComments) {
      const appAccountId = await getAppAccountId();
      for (const c of humanComments(userView.comments, { appAccountId })) collect(COMMENT_PREFIX + c.id, c.text);
    }
    const list = [];
    for (const [key, findings] of Object.entries(findingsBySource)) {
      for (const f of findings) {
        if (list.length >= MAX_DETAIL_FINDINGS) break;
        list.push({ source: auditSourceOf(key), patternId: f.patternId, patternName: f.patternName, severity: f.severity, masked: f.masked });
      }
    }
    out.findings = list;
    out.truncated = Object.values(findingsBySource).reduce((n, f) => n + f.length, 0) > list.length;
  }
  return out;
}

/**
 * 이슈 본문 알림 댓글을 현재 결과에 맞춘다 (결정 29).
 * - 탐지 있음: 댓글이 없으면 새로(allowCreate), 있으면 내용이 바뀐 때만 고쳐 쓴다.
 * - 0건: 경고 댓글이 있으면 해결(success 패널)로 고쳐 쓴다. 처음부터 깨끗하면 아무것도 하지 않는다.
 * - 댓글 ID·상태·서명(건수 해시)은 이슈 속성 pii-scan-comment에. 기록이 없으면 이 앱의 이전 평문 댓글을 이어받는다.
 * - 사용자가 댓글을 지웠으면(404) 기록을 지우고, 탐지가 있으면 새로 단다.
 */
async function syncTextComment({ issueId, result, settings, comments, allowCreate }) {
  const plan = planTextComment(result, settings.scanTargets, settings.commentLanguage);
  if (!plan) return;
  let record = normalizeCommentRecord(await readProperty(issueId, COMMENT_PROP_KEY));
  if (!record && comments) record = adoptExistingComment(comments, await getAppAccountId());
  const decision = decideCommentAction(plan, record, { allowCreate });
  if (decision.action === 'none') return;
  const save = (id) => putProperty(issueId, COMMENT_PROP_KEY, { id, state: plan.state, sig: plan.sig, updatedAt: new Date().toISOString() });
  if (decision.action === 'update') {
    const res = await updateAdfComment(issueId, decision.id, plan.adf);
    if (res === 'ok') { await save(decision.id); return; }
    if (res !== 'gone') return; // 일시 실패: 기록을 그대로 두고 다음 스캔에서 다시 시도
    await deleteProperty(issueId, COMMENT_PROP_KEY);
    if (plan.state !== 'warning' || !allowCreate) return;
  }
  const id = await postAdfComment(issueId, plan.adf);
  if (id) await save(id);
}

/** 지워진 댓글: 본문을 다시 스캔해 그 댓글 결과를 뺀다 (새 댓글·감사 로그 없음. 있는 알림 댓글은 고쳐 쓴다 → 0건이면 해결) */
export function dropDeletedComment(issueIdOrKey) {
  return scanIssueText({ issueIdOrKey, changed: [], comment: false, audit: { trigger: 'auto' } });
}
