// 같은 번들을 세 Jira 모듈이 함께 쓴다. 컨텍스트로 어떤 화면을 그릴지 정한다.
// - 'panel' : jira:issuePanel (pii-scanner-panel) — 이 이슈의 본문 카드 + 이 이슈의 첨부파일만
// - 'admin' : jira:adminPage (pii-scanner-admin) — 관리자 설정
// - 'page'  : jira:globalPage (pii-scanner-page) — 프로젝트 선택·탭(첨부파일·감사 로그·보고서)
// moduleKey를 먼저 보고, 없으면 extension.type으로 정한다. 둘 다 모르면 'page'(기존 동작).
// React·DOM 의존이 없어 .mjs로 두어 node:test에서 바로 import한다 (tests/screen.test.js).

export const MODULE_SCREENS = {
  'pii-scanner-panel': 'panel',
  'pii-scanner-admin': 'admin',
  'pii-scanner-page': 'page',
};

const EXTENSION_SCREENS = {
  'jira:issuePanel': 'panel',
  'jira:adminPage': 'admin',
  'jira:globalPage': 'page',
};

// 컨텍스트로 확실히 알 수 있는 화면. 모르면 null (마지막 보기 기억처럼 확실할 때만 하는 동작에 쓴다).
export function knownScreenOf(ctx) {
  return MODULE_SCREENS[ctx?.moduleKey] || EXTENSION_SCREENS[ctx?.extension?.type] || null;
}

export function screenOf(ctx) {
  return knownScreenOf(ctx) || 'page';
}

// 이슈 패널에서 열린 이슈 ID(없으면 key). 패널이 아니거나 이슈를 모르면 null.
export function panelIssueOf(ctx) {
  if (screenOf(ctx) !== 'panel') return null;
  const issue = ctx?.extension?.issue;
  const id = issue?.id ?? issue?.key;
  return id === undefined || id === null || id === '' ? null : String(id);
}
