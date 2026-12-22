/**
 * 데모 데이터 만들기·지우기 (결정 27) — Forge API를 쓰는 부분. 규칙·본문 모양은 demoData.js(순수 함수).
 *
 * - Jira 쓰기는 모두 asUser(): 이슈·첨부·댓글은 버튼을 누른 사람이 만든 것으로 남고, Jira 권한이 그대로 적용된다.
 *   첨부파일 생성 이벤트가 와서 자동 스캔이 평소처럼 돈다. 본문은 트리거가 오지 않을 수 있어(ignoreSelf) 큐에 직접 넣는다.
 * - 새 OAuth scope는 없다: 이슈·댓글·첨부 생성과 이슈 삭제는 write:jira-work, 조회는 read:jira-work.
 * - 저장: 프로젝트별 데모 이슈 ID·키와 만든 시각(Forge KVS 'demo-issues:<KEY>'). 값은 저장하지 않는다.
 * - 감사 로그: 이슈마다 demo_created / demo_removed (이슈 키, 붙인 파일 수).
 */
import api, { route } from '@forge/api';
import { kvs } from '@forge/kvs';
import { Queue } from '@forge/events';
import {
  DEMO_ISSUES,
  DEMO_PERMISSIONS,
  demoStoreKey,
  issueCreateBody,
  commentBody,
  pickIssueType,
  demoPermissionProblem,
  demoJql,
  normalizeDemoRecord,
  removableDemoIssues,
  buildMultipart,
  demoTextJobs,
  recordedNotFound,
  remainingDemoRecord,
  mergeDemoRecord,
} from './demoData';
import { DEMO_FILES } from './demoFiles';
import { normalizeProjectKey } from './agentInput';
import { mapLimit } from './attachmentActions';
import { recordEvent } from './audit';

const scanQueue = new Queue({ key: 'pii-scan-queue' });
const JSON_HEADERS = { Accept: 'application/json', 'Content-Type': 'application/json' };

async function checkPermission(projectKey, action) {
  const response = await api.asUser().requestJira(
    route`/rest/api/3/mypermissions?projectKey=${projectKey}&permissions=${DEMO_PERMISSIONS}`,
    { headers: { Accept: 'application/json' } }
  );
  if (!response.ok) return 'demo_forbidden';
  return demoPermissionProblem((await response.json()).permissions, action);
}

async function findDemoIssues(projectKey) {
  const jql = demoJql(projectKey);
  const response = await api.asUser().requestJira(
    route`/rest/api/3/search/jql?jql=${jql}&maxResults=50&fields=summary,labels`,
    { headers: { Accept: 'application/json' } }
  );
  if (!response.ok) return null;
  return (await response.json()).issues || [];
}

/** 화면 상태용: 이 프로젝트에 데모 이슈가 몇 개 있는지 (볼 수 있는 것만) */
export async function demoStatus(projectKey) {
  const key = normalizeProjectKey(projectKey);
  if (!key) return { ok: false, code: 'invalid_project' };
  const problem = await checkPermission(key, 'status');
  if (problem) return { ok: false, code: problem };
  const issues = await findDemoIssues(key);
  if (!issues) return { ok: false, code: 'search_failed' };
  const record = normalizeDemoRecord(await kvs.get(demoStoreKey(key)));
  // 기록에 있는데 아직 검색에 안 나오는 이슈(인덱스 지연·Jira에서 직접 지움)도 센다 → 만든 직후에도 "지우기"를 누를 수 있다 (결정 41)
  return { ok: true, projectKey: key, count: removableDemoIssues(issues, record).length + recordedNotFound(issues, record).length };
}

async function uploadAttachment(issueKey, fileName) {
  const b64 = DEMO_FILES[fileName];
  if (!b64) return { ok: false, code: 'demo_file_missing' };
  const boundary = `----pii-scanner-demo-${Date.now().toString(36)}${Math.floor(Math.random() * 1e9).toString(36)}`;
  const { body, contentType } = buildMultipart(fileName, Buffer.from(b64, 'base64'), boundary);
  const response = await api.asUser().requestJira(route`/rest/api/3/issue/${issueKey}/attachments`, {
    method: 'POST',
    headers: { Accept: 'application/json', 'Content-Type': contentType, 'X-Atlassian-Token': 'no-check' },
    body,
  });
  if (!response.ok) console.warn(`[PII Scanner] Demo attachment upload failed: issue=${issueKey} file=${fileName} status=${response.status}`);
  return response.ok ? { ok: true } : { ok: false, code: `demo_upload_failed:${response.status}` };
}

async function createOne(demo, projectKey, issueTypeId) {
  const response = await api.asUser().requestJira(route`/rest/api/3/issue`, {
    method: 'POST',
    headers: JSON_HEADERS,
    body: JSON.stringify(issueCreateBody(demo, projectKey, issueTypeId)),
  });
  if (!response.ok) {
    // 응답 본문에는 필수 필드 이름 같은 정보만 있지만, 로그에는 상태만 남긴다
    console.warn(`[PII Scanner] Demo issue create failed: project=${projectKey} status=${response.status}`);
    return { ok: false, code: `demo_create_failed:${response.status}` };
  }
  const created = await response.json();
  const issue = { id: String(created.id), key: String(created.key) };
  for (const text of demo.comments) {
    const c = await api.asUser().requestJira(route`/rest/api/3/issue/${issue.key}/comment`, {
      method: 'POST', headers: JSON_HEADERS, body: JSON.stringify(commentBody(text)),
    });
    if (!c.ok) console.warn(`[PII Scanner] Demo comment failed: issue=${issue.key} status=${c.status}`);
  }
  const uploads = await mapLimit(demo.files, 2, (f) => uploadAttachment(issue.key, f));
  return { ok: true, issue, files: uploads.filter((u) => u.ok).length, failedFiles: uploads.filter((u) => !u.ok).length };
}

/** 데모 이슈 만들기. 이미 있으면(demo_exists) 만들지 않는다. */
export async function createDemoData(projectKey, accountId) {
  const key = normalizeProjectKey(projectKey);
  if (!key) return { ok: false, code: 'invalid_project' };
  const problem = await checkPermission(key, 'create');
  if (problem) return { ok: false, code: problem };

  const existing = await findDemoIssues(key);
  if (!existing) return { ok: false, code: 'search_failed' };
  // 검색에 아직 안 나오는 기록(방금 만든 이슈)도 있으면 다시 만들지 않는다. 지우기가 정리한다 (결정 41)
  const pending = recordedNotFound(existing, await kvs.get(demoStoreKey(key)));
  if (existing.length || pending.length) return { ok: false, code: 'demo_exists', params: { count: existing.length + pending.length } };

  const meta = await api.asUser().requestJira(route`/rest/api/3/issue/createmeta/${key}/issuetypes`, { headers: { Accept: 'application/json' } });
  if (!meta.ok) return { ok: false, code: 'demo_no_issue_type' };
  const metaData = await meta.json();
  const issueTypeId = pickIssueType(metaData.issueTypes || metaData.values);
  if (!issueTypeId) return { ok: false, code: 'demo_no_issue_type' };

  const storeKey = demoStoreKey(key);
  const created = [];
  let failure = null;
  let files = 0;
  let failedFiles = 0;
  try {
    for (const demo of DEMO_ISSUES) {
      const res = await createOne(demo, key, issueTypeId);
      if (!res.ok) { failure = res.code; break; }
      created.push(res.issue);
      files += res.files;
      failedFiles += res.failedFiles;
      await recordEvent('demo', { action: 'created', projectKey: key, issueKey: res.issue.key, issueId: res.issue.id, actor: accountId, files: res.files });
    }
  } finally {
    // 일부만 만들어졌어도 지울 수 있게 기록은 항상 남긴다. 아직 못 지운 이전 기록은 잃지 않게 합친다 (결정 41)
    if (created.length) {
      const prev = await kvs.get(storeKey).catch(() => null);
      await kvs.set(storeKey, mergeDemoRecord(prev, created, new Date().toISOString()));
    }
  }
  if (created.length) {
    try {
      await scanQueue.push(demoTextJobs(created.map((i) => i.id)));
    } catch (err) {
      console.error('[PII Scanner] Demo text scan queue failed:', err.message);
    }
  }
  console.log(`[PII Scanner] Demo data created: project=${key} issues=${created.length} files=${files} failedFiles=${failedFiles}${failure ? ` failure=${failure}` : ''}`);
  if (!created.length) return { ok: false, code: String(failure || 'demo_create_failed').split(':')[0], status: failure };
  return { ok: true, projectKey: key, issues: created, files, failedFiles, partial: Boolean(failure) };
}

/** 데모 이슈 지우기: 라벨 + 요약 접두어 + 이 앱이 만든 기록, 셋 다 맞는 이슈만 */
export async function removeDemoData(projectKey, accountId) {
  const key = normalizeProjectKey(projectKey);
  if (!key) return { ok: false, code: 'invalid_project' };
  const problem = await checkPermission(key, 'remove');
  if (problem) return { ok: false, code: problem };

  const found = await findDemoIssues(key);
  if (!found) return { ok: false, code: 'search_failed' };
  const storeKey = demoStoreKey(key);
  const record = normalizeDemoRecord(await kvs.get(storeKey));
  const targets = removableDemoIssues(found, record);

  // 기록에는 있는데 검색에 없는 이슈(JQL 인덱스 지연): 하나씩 읽어 데모 이슈인지 확인하고 지운다. 404면 이미 없음 (결정 41)
  const checked = [];
  for (const rec of recordedNotFound(found, record)) {
    const response = await api.asUser().requestJira(route`/rest/api/3/issue/${rec.id}?fields=summary,labels`, { headers: { Accept: 'application/json' } });
    if (response.status === 404) { checked.push({ id: rec.id, key: rec.key, ok: true, status: 404 }); continue; }
    if (!response.ok) continue; // 확인하지 못함: 기록에 남겨 다음에 다시
    const issue = await response.json();
    const match = removableDemoIssues([issue], record);
    if (match.length) targets.push(...match);
    else checked.push({ id: rec.id, key: rec.key, ok: false, dropped: true }); // 라벨·접두어가 바뀐 이슈: 지우지 않고 기록에서만 뺀다
  }

  const results = await mapLimit(targets, 2, async (issue) => {
    const response = await api.asUser().requestJira(route`/rest/api/3/issue/${issue.id}?deleteSubtasks=false`, { method: 'DELETE' });
    const ok = response.ok || response.status === 404;
    await recordEvent('demo', ok
      ? { action: 'removed', projectKey: key, issueKey: issue.key, issueId: issue.id, actor: accountId }
      : { action: 'remove_failed', projectKey: key, issueKey: issue.key, issueId: issue.id, actor: accountId, error: `demo_remove_failed (${response.status})` });
    return { ...issue, ok, status: response.status };
  });

  // DELETE 성공·404(이미 없음)만 기록에서 뺀다. 검색에 없던 이슈·실패한 이슈는 남겨 다시 지울 수 있게 한다 (결정 41)
  const remaining = remainingDemoRecord(record, [...results, ...checked]);
  if (remaining.issues.length) await kvs.set(storeKey, remaining);
  else await kvs.delete(storeKey);

  const removed = results.filter((r) => r.ok).length;
  console.log(`[PII Scanner] Demo data removed: project=${key} removed=${removed} failed=${results.length - removed}`);
  return { ok: true, projectKey: key, removed, failed: results.length - removed, results: results.map(({ key: k, ok, status }) => ({ key: k, ok, status })) };
}
