/**
 * 데모 데이터 — 순수 함수 (Forge API 없음, node:test로 테스트). 결정 27.
 *
 * 심사위원·평가자가 설치 직후 가짜 샘플로 바로 체험하게, 고른 프로젝트에 데모 이슈 몇 개를 만들고 지운다.
 * - 모든 값은 시험용 가짜 값이다(samples/demo와 같은 값). 실제 개인정보·고객명은 쓰지 않는다.
 * - 이슈 요약은 '[PII Scanner demo]'로 시작하고 라벨 'pii-scanner-demo'를 붙인다.
 *   Jira 라벨에는 공백을 넣을 수 없어 요약 접두어와 라벨을 따로 둔다.
 * - 지울 때는 라벨 + 요약 접두어 + 이 앱이 만든 이슈 ID 기록, 세 가지가 모두 맞는 이슈만 지운다.
 *   사용자가 다른 이슈에 같은 라벨을 붙여도 지워지지 않는다.
 * - 저장하는 것은 프로젝트별 데모 이슈 ID·키와 만든 시각뿐이다(누가 만들었는지는 감사 로그에만).
 */

const { normalizeProjectKey } = require('./agentInput');

const DEMO_LABEL = 'pii-scanner-demo';
const DEMO_PREFIX = '[PII Scanner demo]';
const DEMO_STORE_PREFIX = 'demo-issues:';
const FAKE_BANNER = 'FAKE TEST DATA - every value in this issue is synthetic, made up for the PII Scanner demo.';
const MAX_DEMO_RECORD = 20;
const NUMERIC_ID_RE = /^[0-9]{1,19}$/;
const ISSUE_KEY_RE = /^[A-Z][A-Z0-9_]{0,254}-[1-9][0-9]*$/;
const SAFE_FILE_NAME_RE = /^[A-Za-z0-9][A-Za-z0-9._-]{0,99}$/;

/**
 * 데모 이슈. files는 samples/demo의 파일 이름(src/demoFiles.js에 함께 묶인다).
 * expectText: 기본 설정(PIPA 팩)에서 본문(요약·설명·댓글) 스캔이 찾아야 할 유형별 건수 (tests/demoData.test.js가 확인)
 */
const DEMO_ISSUES = [
  {
    id: 'customer-list',
    summary: `${DEMO_PREFIX} Customer list attached to a support ticket`,
    description: [
      FAKE_BANNER,
      'The customer sent their details in the ticket instead of the secure form:',
      'Resident registration no.: 900101-1234568',
      'Card: 4111-1111-1111-1111',
      'Email: test@example.com',
    ],
    comments: ['Please call the customer back at 010-0000-0000 (fake test number).'],
    files: ['suspect-ko.xlsx', 'suspect-ko.csv', 'suspect-ko.pdf'],
    expectText: { 'kr-rrn': 1, 'common-card': 1, 'common-email': 1, 'common-phone-kr': 1 },
  },
  {
    id: 'contracts',
    summary: `${DEMO_PREFIX} Contract documents for legal review`,
    description: [
      FAKE_BANNER,
      'Contract drafts in Word, Hangul (HWPX) and PowerPoint, plus a ZIP of last year\'s files.',
    ],
    comments: [],
    files: ['suspect-ko.docx', 'suspect-ko.hwpx', 'suspect-ko.pptx', 'archive-ko.zip', 'suspect-ko.txt'],
    expectText: {},
  },
  {
    id: 'lookalikes',
    summary: `${DEMO_PREFIX} Order export with look-alike numbers`,
    description: [
      FAKE_BANNER,
      'Order numbers only. One order number happens to pass the card checksum: mark that file as a false positive.',
    ],
    comments: [],
    files: ['false-positive-order-ko.txt', 'clean-lookalikes-ko.txt'],
    expectText: {},
  },
  {
    id: 'encrypted',
    summary: `${DEMO_PREFIX} Password-protected archive`,
    description: [
      FAKE_BANNER,
      'A password-protected ZIP cannot be scanned, so it is flagged as "Not scanned", never as clean.',
    ],
    comments: ['Questions about this archive: test@example.com'],
    files: ['archive-encrypted-ko.zip'],
    expectText: { 'common-email': 1 },
  },
];

/** 데모 이슈에 쓰는 파일 이름 전체 (중복 없음, 순서 유지) */
function demoFileNames() {
  return [...new Set(DEMO_ISSUES.flatMap((d) => d.files))];
}

/** 프로젝트별 데모 기록 저장 키 */
function demoStoreKey(projectKey) {
  const key = normalizeProjectKey(projectKey);
  return key ? `${DEMO_STORE_PREFIX}${key}` : null;
}

/** 줄 목록 → Atlassian Document Format (문단 하나에 한 줄) */
function toAdf(lines) {
  return {
    type: 'doc',
    version: 1,
    content: (lines || []).map((line) => ({ type: 'paragraph', content: [{ type: 'text', text: String(line) }] })),
  };
}

/**
 * 이슈 생성 요청 본문 (POST /rest/api/3/issue)
 * @param {object} demo DEMO_ISSUES 항목
 * @param {string} projectKey 검증된 프로젝트 키
 * @param {string} issueTypeId
 */
function issueCreateBody(demo, projectKey, issueTypeId) {
  return {
    fields: {
      project: { key: projectKey },
      issuetype: { id: String(issueTypeId) },
      summary: demo.summary,
      labels: [DEMO_LABEL],
      description: toAdf(demo.description),
    },
  };
}

/** 댓글 요청 본문 (POST /rest/api/3/issue/{key}/comment) */
function commentBody(text) {
  return { body: toAdf([text]) };
}

/**
 * 이슈 유형 고르기: 하위 작업이 아닌 유형 중 Task → 그 밖의 표준 유형 순.
 * createmeta 응답(issueTypes 또는 values)의 항목 { id, name, subtask, hierarchyLevel }.
 */
function pickIssueType(list) {
  const types = (Array.isArray(list) ? list : []).filter((t) => t && NUMERIC_ID_RE.test(String(t.id || '')) && !t.subtask && (t.hierarchyLevel === undefined || t.hierarchyLevel === 0));
  if (!types.length) return null;
  const byName = (n) => types.find((t) => String(t.name || '').toLowerCase() === n);
  return String((byName('task') || byName('작업') || types[0]).id);
}

/**
 * 프로젝트 권한(mypermissions 응답 permissions) → 거절 코드 또는 null.
 * 데모 데이터는 프로젝트 관리자 또는 Jira 관리자만. 만들 때는 이슈·첨부·댓글 생성 권한, 지울 때는 이슈 삭제 권한도 필요하다.
 */
const DEMO_PERMISSIONS = 'BROWSE_PROJECTS,ADMINISTER_PROJECTS,ADMINISTER,CREATE_ISSUES,CREATE_ATTACHMENTS,ADD_COMMENTS,DELETE_ISSUES';
function demoPermissionProblem(permissions, action) {
  const has = (k) => Boolean(permissions && permissions[k] && permissions[k].havePermission);
  if (!has('BROWSE_PROJECTS') || !(has('ADMINISTER') || has('ADMINISTER_PROJECTS'))) return 'demo_forbidden';
  if (action === 'create' && !(has('CREATE_ISSUES') && has('CREATE_ATTACHMENTS') && has('ADD_COMMENTS'))) return 'demo_missing_permission';
  if (action === 'remove' && !has('DELETE_ISSUES')) return 'demo_missing_permission';
  return null;
}

/** 이 프로젝트의 데모 이슈를 찾는 JQL (프로젝트 키는 검증된 값만) */
function demoJql(projectKey) {
  const key = normalizeProjectKey(projectKey);
  return key ? `project = "${key}" AND labels = "${DEMO_LABEL}" ORDER BY created ASC` : null;
}

/** 저장된 데모 기록 정리 → { issues: [{ id, key }], createdAt } */
function normalizeDemoRecord(value) {
  const v = value && typeof value === 'object' ? value : {};
  const issues = (Array.isArray(v.issues) ? v.issues : [])
    .filter((i) => i && NUMERIC_ID_RE.test(String(i.id || '')))
    .map((i) => ({ id: String(i.id), key: ISSUE_KEY_RE.test(String(i.key || '')) ? String(i.key) : null }))
    .slice(0, MAX_DEMO_RECORD);
  return { issues, createdAt: typeof v.createdAt === 'string' ? v.createdAt.slice(0, 40) : null };
}

/** 지워도 되는 데모 이슈: 라벨 + 요약 접두어 + 이 앱이 만든 기록에 있는 ID. 검색 결과(issues)는 Jira 응답 그대로. */
function removableDemoIssues(searchIssues, record) {
  const known = new Set(normalizeDemoRecord(record).issues.map((i) => i.id));
  return (Array.isArray(searchIssues) ? searchIssues : [])
    .filter((i) => i && known.has(String(i.id)))
    .filter((i) => String(i.fields?.summary || '').startsWith(DEMO_PREFIX))
    .filter((i) => (i.fields?.labels || []).includes(DEMO_LABEL))
    .map((i) => ({ id: String(i.id), key: String(i.key) }));
}

/**
 * 기록에는 있지만 검색 결과에 없는 데모 이슈 ID (결정 41). 방금 만든 이슈는 JQL 인덱스가 늦어 검색에 안 나올 수 있다.
 * 지우기는 이 ID들을 한 개씩 다시 읽어(asUser) 라벨·접두어를 확인한 뒤 지우고, 404면 기록에서 뺀다.
 */
function recordedNotFound(searchIssues, record) {
  const seen = new Set((Array.isArray(searchIssues) ? searchIssues : []).map((i) => String(i && i.id)));
  return normalizeDemoRecord(record).issues.filter((i) => !seen.has(i.id));
}

/**
 * 지우기 뒤 남길 기록 (결정 41). DELETE가 성공했거나 404(이미 없음)인 이슈만 뺀다.
 * 검색에 없던 이슈, 지우지 못한 이슈, 확인하지 못한 이슈는 남겨 다음에 다시 지울 수 있게 한다.
 * dropped: 다시 읽어 보니 라벨·접두어가 없어진 이슈(사용자가 고침) — 지우지 않고 기록에서만 뺀다.
 * @param {object} record  저장된 기록
 * @param {Array<{id, ok, status, dropped}>} results  지우기 결과 (ok: 2xx, status: HTTP 상태). 확인 단계의 404도 { ok:true, status:404 }.
 */
function remainingDemoRecord(record, results) {
  const gone = new Set((Array.isArray(results) ? results : [])
    .filter((r) => r && (r.ok || r.status === 404 || r.dropped))
    .map((r) => String(r.id)));
  const rec = normalizeDemoRecord(record);
  return { issues: rec.issues.filter((i) => !gone.has(i.id)), createdAt: rec.createdAt };
}

/** 새로 만든 데모 이슈를 기존 기록에 더한다(아직 못 지운 이전 이슈를 잃지 않게, 최대 MAX_DEMO_RECORD개). */
function mergeDemoRecord(record, created, createdAt) {
  const prev = normalizeDemoRecord(record).issues;
  const ids = new Set(prev.map((i) => i.id));
  const merged = [...prev, ...normalizeDemoRecord({ issues: created }).issues.filter((i) => !ids.has(i.id))];
  return { issues: merged.slice(-MAX_DEMO_RECORD), createdAt };
}

/**
 * 첨부파일 업로드 본문 (multipart/form-data, 필드 이름 'file').
 * @forge/api의 requestJira는 node-fetch 2를 쓰므로 FormData 대신 Buffer로 직접 만든다.
 * 요청 헤더에 'X-Atlassian-Token: no-check'를 함께 보내야 한다(Jira REST 문서).
 */
function buildMultipart(fileName, buffer, boundary) {
  if (!SAFE_FILE_NAME_RE.test(String(fileName || ''))) throw new Error('invalid_file_name');
  if (!/^[A-Za-z0-9'()+_,.\-]{1,70}$/.test(String(boundary || ''))) throw new Error('invalid_boundary');
  const head = Buffer.from(
    `--${boundary}\r\n` +
    `Content-Disposition: form-data; name="file"; filename="${fileName}"\r\n` +
    'Content-Type: application/octet-stream\r\n\r\n',
    'utf8'
  );
  const tail = Buffer.from(`\r\n--${boundary}--\r\n`, 'utf8');
  return { body: Buffer.concat([head, Buffer.from(buffer), tail]), contentType: `multipart/form-data; boundary=${boundary}` };
}

/** 본문 스캔 큐 작업 (트리거 이벤트가 오지 않아도 결과가 보이게). 같은 결과를 두 번 세지 않는다: 본문 스캔은 덮어쓰고 같은 건수면 댓글을 다시 달지 않는다. */
/**
 * 이슈 본문 알림 댓글을 **새로** 달아도 되는지 (결정 29·41). 있는 댓글을 고쳐 쓰는 것은 이와 관계없이 한다.
 * 데모 이슈는 만들자마자 created·commented 트리거 작업과 데모 본문 작업(reason 'demo')이 같은 이슈를 거의 동시에 스캔한다.
 * 새 댓글을 다는 작업을 데모 작업 하나로 정해 경고 댓글이 하나만 생기게 한다:
 * - comment가 꺼진 작업(일괄·백필·댓글 삭제 후)은 새로 달지 않는다(기존 규칙).
 * - 데모 작업은 단다.
 * - 데모 라벨이 붙은 이슈의 자동(트리거) 작업은 새로 달지 않고 고쳐 쓰기만 한다.
 * - 그 밖(일반 이슈, 수동 스캔)은 기존대로 단다.
 */
function allowTextCommentCreate({ comment = true, demoJob = false, trigger = 'manual', labels = [] } = {}) {
  if (!comment) return false;
  if (demoJob) return true;
  if (trigger === 'auto' && Array.isArray(labels) && labels.includes(DEMO_LABEL)) return false;
  return true;
}

function demoTextJobs(issueIds, { actor, delayInSeconds = 20 } = {}) {
  return (issueIds || []).map(String).filter((id) => NUMERIC_ID_RE.test(id)).map((issueId) => ({
    body: { type: 'text', issueId, changed: null, trigger: 'auto', reason: 'demo', ...(actor ? { actor } : {}) },
    delayInSeconds,
  }));
}

module.exports = {
  DEMO_LABEL,
  DEMO_PREFIX,
  DEMO_ISSUES,
  DEMO_PERMISSIONS,
  FAKE_BANNER,
  demoFileNames,
  demoStoreKey,
  toAdf,
  issueCreateBody,
  commentBody,
  pickIssueType,
  demoPermissionProblem,
  demoJql,
  normalizeDemoRecord,
  removableDemoIssues,
  buildMultipart,
  demoTextJobs,
  allowTextCommentCreate,
  recordedNotFound,
  remainingDemoRecord,
  mergeDemoRecord,
};
