const { describe, it, before } = require('node:test');
const assert = require('node:assert');

// 화면 코드(ESM .mjs)를 동적 import로 불러 테스트한다
let filterProjects;
before(async () => {
  ({ filterProjects } = await import('../static/main/src/projectFilter.mjs'));
});

const PROJECTS = [
  { key: 'SCRUM', name: 'Scrum Board' },
  { key: 'HR', name: '인사팀 업무' },
  { key: 'OPS', name: 'Operations' },
  { key: 'DEV', name: '개발 SCRUM 지원' },
  { key: 'HRM', name: 'Human Resources' },
];
const keys = (list) => list.map(p => p.key);

describe('filterProjects', () => {
  it('빈 검색어면 전체를 원래 순서로', () => {
    assert.deepStrictEqual(keys(filterProjects(PROJECTS, '')), keys(PROJECTS));
    assert.deepStrictEqual(keys(filterProjects(PROJECTS, '   ')), keys(PROJECTS));
  });

  it('대소문자 무시, 이름과 키 모두 검색', () => {
    assert.deepStrictEqual(keys(filterProjects(PROJECTS, 'ops')), ['OPS']);
    assert.deepStrictEqual(keys(filterProjects(PROJECTS, 'OPERAT')), ['OPS']);
    assert.deepStrictEqual(keys(filterProjects(PROJECTS, 'resour')), ['HRM']);
  });

  it('한글 이름 검색 (조합형 NFD 입력 포함)', () => {
    assert.deepStrictEqual(keys(filterProjects(PROJECTS, '인사')), ['HR']);
    assert.deepStrictEqual(keys(filterProjects(PROJECTS, '업무')), ['HR']);
    assert.deepStrictEqual(keys(filterProjects(PROJECTS, '인사'.normalize('NFD'))), ['HR']);
  });

  it('키 정확 일치 > 키 접두 > 이름 접두 > 단어 접두 > 포함 순', () => {
    assert.deepStrictEqual(keys(filterProjects(PROJECTS, 'hr')), ['HR', 'HRM']);
    assert.deepStrictEqual(keys(filterProjects(PROJECTS, 'scrum')), ['SCRUM', 'DEV']);
    assert.deepStrictEqual(keys(filterProjects(PROJECTS, 'board')), ['SCRUM']);
  });

  it('일치 없음, 잘못된 입력', () => {
    assert.deepStrictEqual(filterProjects(PROJECTS, 'zzz'), []);
    assert.deepStrictEqual(filterProjects(null, 'a'), []);
    assert.deepStrictEqual(keys(filterProjects([{ key: 'A' }, null], 'a')), ['A']);
  });

  it('프로젝트가 많아도 빠르게', () => {
    const many = Array.from({ length: 20000 }, (_, i) => ({ key: `P${i}`, name: `프로젝트 ${i} Project` }));
    const t0 = Date.now();
    const r = filterProjects(many, 'p199');
    assert.ok(Date.now() - t0 < 500);
    assert.strictEqual(r[0].key, 'P199');
  });
});
