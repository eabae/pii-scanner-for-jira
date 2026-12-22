// 목록 리졸버 실패는 코드로만 돌려주고 화면이 번역한다 (결정 39).
// 예전에는 "프로젝트 조회 실패: 403 {Jira 응답 JSON}"처럼 한국어 문장과 Jira 응답 원문이 그대로 보였다.
const { describe, it } = require('node:test');
const assert = require('node:assert');
const fs = require('fs');
const path = require('path');

const root = path.join(__dirname, '..');
const read = (p) => fs.readFileSync(path.join(root, p), 'utf8');
const en = JSON.parse(read('static/main/src/en.json'));
const ko = JSON.parse(read('static/main/src/ko.json'));

describe('list resolver errors are codes, translated on screen (decision 39)', () => {
  it('the server never returns Jira response text or Korean sentences for list failures', () => {
    const src = read('src/index.js');
    assert.doesNotMatch(src, /프로젝트 조회 실패|JQL 검색 실패/);
    const resolverOf = (name) => {
      const start = src.indexOf(`resolver.define('${name}'`);
      return src.slice(start, src.indexOf('resolver.define(', start + 10));
    };
    for (const name of ['getProjects', 'getAttachments', 'getIssueAttachments']) {
      const body = resolverOf(name);
      assert.doesNotMatch(body, /error: err\.message/, name);
      assert.doesNotMatch(body, /response\.text\(\)/, name);
    }
    const search = src.slice(src.indexOf('async function searchProjectIssues'), src.indexOf('async function fillMissingScanProperty'));
    assert.doesNotMatch(search, /response\.text\(\)/);
    assert.match(search, /code: 'search_failed'/);
    assert.match(resolverOf('getProjects'), /code: 'projects_failed'/);
  });

  it('the screen shows translated messages, not data.error or err.message', () => {
    const app = read('static/main/src/App.jsx');
    assert.doesNotMatch(app, /setError\(data\.error\)/);
    assert.doesNotMatch(app, /setError\(err(\?)?\.message/);
    assert.match(app, /listErrorMessage\(data, 'projects_failed'\)/);
    assert.match(app, /listErrorMessage\(data, 'list_failed'\)/);
  });

  it('every list error code has an English and Korean message', () => {
    for (const code of ['projects_failed', 'list_failed', 'search_failed', 'invalid_project', 'issue_not_found']) {
      assert.ok(en.errors[code], `en errors.${code}`);
      assert.ok(ko.errors[code], `ko errors.${code}`);
    }
  });
});
