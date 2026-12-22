// 데모 데이터: 경고 댓글은 이슈당 하나, 만든 직후 지우기도 다시 할 수 있다 (결정 41).
const { describe, it } = require('node:test');
const assert = require('node:assert');
const fs = require('fs');
const path = require('path');
const {
  DEMO_LABEL, DEMO_PREFIX, allowTextCommentCreate, demoTextJobs,
  recordedNotFound, remainingDemoRecord, mergeDemoRecord,
} = require('../src/demoData');
const { decideCommentAction } = require('../src/commentAdf');

const read = (name) => fs.readFileSync(path.join(__dirname, '..', 'src', name), 'utf8');
const plan = { state: 'warning', sig: 's1' };

describe('demo issues get one notification comment (decision 41)', () => {
  it('only the demo job may create the comment; trigger jobs on demo issues only rewrite', () => {
    const demoLabels = [DEMO_LABEL];
    assert.strictEqual(allowTextCommentCreate({ comment: true, demoJob: true, trigger: 'auto', labels: demoLabels }), true);
    assert.strictEqual(allowTextCommentCreate({ comment: true, trigger: 'auto', labels: demoLabels }), false);
    // 일반 이슈·수동 스캔은 기존대로
    assert.strictEqual(allowTextCommentCreate({ comment: true, trigger: 'auto', labels: ['other'] }), true);
    assert.strictEqual(allowTextCommentCreate({ comment: true, trigger: 'manual', labels: demoLabels }), true);
    // 댓글이 꺼진 작업(일괄·백필)은 데모여도 새로 달지 않는다
    assert.strictEqual(allowTextCommentCreate({ comment: false, demoJob: true, labels: demoLabels }), false);
    assert.strictEqual(allowTextCommentCreate({ comment: true, trigger: 'auto', labels: undefined }), true);
  });

  it('simulated race: created + commented triggers and the demo job scan at once → one create', () => {
    // 세 작업 모두 기록을 읽기 전에 시작(record 없음). 새로 다는 결정은 데모 작업 하나만 내린다
    const jobs = [
      { comment: true, trigger: 'auto', labels: [DEMO_LABEL] },               // created:issue
      { comment: true, trigger: 'auto', labels: [DEMO_LABEL] },               // commented:issue
      { comment: true, trigger: 'auto', labels: [DEMO_LABEL], demoJob: true }, // demoTextJobs
    ];
    const creates = jobs.filter((j) => decideCommentAction(plan, null, { allowCreate: allowTextCommentCreate(j) }).action === 'create');
    assert.strictEqual(creates.length, 1);
    // 기록이 생긴 뒤에는 트리거 작업도 고쳐 쓴다
    assert.deepStrictEqual(decideCommentAction({ state: 'warning', sig: 's2' }, { id: '5', state: 'warning', sig: 's1' }, { allowCreate: false }), { action: 'update', id: '5' });
  });

  it('demo jobs are marked and the queue and text scan pass the flag and labels through', () => {
    assert.strictEqual(demoTextJobs(['10'])[0].body.reason, 'demo');
    assert.match(read('queue.js'), /demoJob: reason === 'demo'/);
    const svc = read('textScanService.js');
    assert.match(svc, /fields=summary,description,project,labels/);
    assert.match(svc, /allowTextCommentCreate\(\{ comment, demoJob, trigger, labels: fields\.labels \}\)/);
  });
});

describe('demo removal keeps what it could not delete (decision 41)', () => {
  const record = { issues: [{ id: '1', key: 'D-1' }, { id: '2', key: 'D-2' }, { id: '3', key: 'D-3' }, { id: '4', key: 'D-4' }], createdAt: '2026-12-16T00:00:00.000Z' };

  it('lists recorded issues missing from the search (index lag)', () => {
    const search = [{ id: '1', key: 'D-1', fields: { summary: `${DEMO_PREFIX} a`, labels: [DEMO_LABEL] } }];
    assert.deepStrictEqual(recordedNotFound(search, record).map((i) => i.id), ['2', '3', '4']);
    assert.deepStrictEqual(recordedNotFound([], null), []);
  });

  it('drops only deleted (2xx) and already-gone (404) issues from the record', () => {
    const results = [
      { id: '1', ok: true, status: 204 },   // 지움
      { id: '2', ok: true, status: 404 },   // 이미 없음
      { id: '3', ok: false, status: 403 },  // 실패 → 남김
      // '4': 검색에 없고 확인도 못함 → 남김
    ];
    const left = remainingDemoRecord(record, results);
    assert.deepStrictEqual(left.issues.map((i) => i.id), ['3', '4']);
    assert.strictEqual(left.createdAt, record.createdAt);
    // 라벨·접두어가 바뀐 이슈는 지우지 않고 기록에서만 뺀다
    assert.deepStrictEqual(remainingDemoRecord(record, [{ id: '4', ok: false, dropped: true }]).issues.map((i) => i.id), ['1', '2', '3']);
  });

  it('a new creation keeps earlier unremoved records', () => {
    const merged = mergeDemoRecord({ issues: [{ id: '3', key: 'D-3' }] }, [{ id: '7', key: 'D-7' }, { id: '3', key: 'D-3' }], 'now');
    assert.deepStrictEqual(merged.issues.map((i) => i.id), ['3', '7']);
    assert.strictEqual(merged.createdAt, 'now');
  });

  it('removeDemoData no longer drops records just because the search missed them', () => {
    const svc = read('demoService.js');
    assert.doesNotMatch(svc, /stillThere/);
    assert.match(svc, /remainingDemoRecord\(record, \[\.\.\.results, \.\.\.checked\]\)/);
    assert.match(svc, /recordedNotFound\(found, record\)/);
  });
});
