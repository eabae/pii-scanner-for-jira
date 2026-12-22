// 메인 화면(jira:globalPage)에서 마지막으로 고른 프로젝트와 탭을 브라우저 localStorage에 기억한다.
// - 저장하는 값은 프로젝트 key 하나(예: "TEST")와 탭 이름('files' | 'audit')뿐이다. 탐지 값·개인정보는 저장하지 않는다(decisions.md 1).
// - 사이트(cloudId, 없으면 siteUrl)별로 키를 나눠 다른 사이트의 프로젝트가 섞이지 않게 한다.
// - localStorage는 샌드박스·사생활 모드에서 예외를 던질 수 있으므로 모든 접근을 try/catch로 감싸고, 실패하면 기억하지 않을 뿐 화면은 그대로 동작한다.
// React·DOM 의존이 없어 .mjs로 두어 node:test에서 바로 import한다 (tests/lastView.test.js).

import { knownScreenOf } from './screen.mjs';

export const MAIN_PAGE_MODULE = 'pii-scanner-page';
const PREFIX = 'pii-scanner:last';
const PROJECT_KEY_RE = /^[A-Z][A-Z0-9_]{0,99}$/;
const TABS = new Set(['files', 'audit', 'report']);

// 기억할 범위(사이트). 메인 화면이 아니거나 사이트를 알 수 없으면 null — 기억·복원하지 않는다.
export function siteScope(ctx) {
  // moduleKey가 없을 때는 extension.type(jira:globalPage)으로 판단한다 (screen.mjs). 이슈 패널·관리 페이지는 null.
  if (!ctx || knownScreenOf(ctx) !== 'page') return null;
  const site = ctx.cloudId || ctx.siteUrl;
  return site ? String(site) : null;
}

function storageKey(scope, name) {
  return `${PREFIX}-${name}:${scope}`;
}

function defaultStorage() {
  try {
    return typeof window !== 'undefined' ? window.localStorage : null;
  } catch {
    return null;
  }
}

function read(scope, name, storage) {
  if (!scope) return null;
  try {
    const s = storage ?? defaultStorage();
    return s ? s.getItem(storageKey(scope, name)) : null;
  } catch {
    return null;
  }
}

function write(scope, name, value, storage) {
  if (!scope) return false;
  try {
    const s = storage ?? defaultStorage();
    if (!s) return false;
    if (value) s.setItem(storageKey(scope, name), value);
    else s.removeItem(storageKey(scope, name));
    return true;
  } catch {
    return false;
  }
}

// 저장된 프로젝트 key가 지금 볼 수 있는 목록에 있으면 그 key, 없으면(권한 없음·삭제됨) 저장값을 지우고 ''.
export function restoreProject(scope, projects, storage) {
  const saved = read(scope, 'project', storage);
  if (!saved) return '';
  const list = Array.isArray(projects) ? projects : [];
  if (PROJECT_KEY_RE.test(saved) && list.some(p => p?.key === saved)) return saved;
  write(scope, 'project', '', storage);
  return '';
}

// 프로젝트 key만 저장한다. 빈 값이면 지운다. 형식이 맞지 않는 값은 저장하지 않는다.
export function saveProject(scope, key, storage) {
  const k = String(key ?? '');
  if (k && !PROJECT_KEY_RE.test(k)) return false;
  return write(scope, 'project', k, storage);
}

export function restoreTab(scope, storage) {
  const saved = read(scope, 'tab', storage);
  return TABS.has(saved) ? saved : null;
}

export function saveTab(scope, tab, storage) {
  if (!TABS.has(tab)) return false;
  return write(scope, 'tab', tab, storage);
}
