/**
 * 앱 설정 — Forge Storage 'settings' 키
 * { activePacks: string[], disabledPatterns: string[], enabledPatterns: string[], commentOnFindings: boolean, commentLanguage: 'en' | 'ko',
 *   scanTargets: { comments, summary, description, attachments: boolean },
 *   fileActionGroups: [{ groupId, name }] }  — 앱 안 다운로드·삭제를 허용할 Jira 그룹 (결정 43, 관리자·프로젝트 관리자는 기본 허용)
 * enabledPatterns: 기본 꺼짐 패턴(예: jp-corporate-number) 중 켠 것. 읽을 때 disabledPatterns에 기본 꺼짐 패턴을 합쳐
 * 돌려준다(화면·보고서·감사 로그는 disabledPatterns만 본다, 결정 24).
 * 이전 설정의 textSources는 읽을 때 scanTargets로 옮긴다(scanTargets.migrateSettings). 응답에는 호환용 textSources도 넣는다.
 */
import api, { route } from '@forge/api';
import { kvs } from '@forge/kvs';
import { COUNTRY_PACKS, listPatterns, effectiveDisabledPatterns, splitPatternToggles } from './patterns';
import { migrateSettings, scanTargetsFromInput, textSourcesOf } from './scanTargets';
import { commentLanguage, DEFAULT_COMMENT_LANGUAGE } from './commentText';
import { normalizeFileActionGroups, permissionFlags, groupsFromMyself, createFileActionChecker, FILE_ACTION_PERMISSIONS } from './fileActions';

const STORAGE_KEY = 'settings';

export const DEFAULT_SETTINGS = {
  activePacks: ['kr-pipa'],
  disabledPatterns: [],
  enabledPatterns: [],
  commentOnFindings: true,
  // 알림 댓글 언어 (결정 23). 저장된 값이 없는 기존 설치도 영어
  commentLanguage: DEFAULT_COMMENT_LANGUAGE,
  // 스캔 대상 (기본 모두 켜짐)
  scanTargets: { comments: true, summary: true, description: true, attachments: true },
  // 앱 안 다운로드·삭제 허용 그룹 (기본 없음 → Jira 관리자·프로젝트 관리자만, 결정 43)
  fileActionGroups: [],
};

export async function getSettings() {
  const saved = (await kvs.get(STORAGE_KEY)) || {};
  const merged = migrateSettings({ ...DEFAULT_SETTINGS, ...saved, scanTargets: saved.scanTargets });
  return {
    ...merged,
    disabledPatterns: effectiveDisabledPatterns(merged),
    enabledPatterns: Array.isArray(merged.enabledPatterns) ? merged.enabledPatterns : [],
    commentLanguage: commentLanguage(merged.commentLanguage),
    fileActionGroups: normalizeFileActionGroups(merged.fileActionGroups),
  };
}

/** 입력 검증 후 저장. 알 수 없는 팩·패턴 ID는 버린다. */
export async function saveSettings(input = {}) {
  const knownPatterns = new Set(listPatterns().map((p) => p.id));
  const activePacks = (Array.isArray(input.activePacks) ? input.activePacks : [])
    .filter((id) => COUNTRY_PACKS[id] && COUNTRY_PACKS[id].patterns.length > 0);
  if (activePacks.length === 0) {
    return { ok: false, code: 'no_pack', error: '국가 팩을 하나 이상 선택해야 합니다.' };
  }
  const toggles = splitPatternToggles(input.disabledPatterns, knownPatterns);
  // 허용 그룹을 보내지 않은 요청(이전 화면)은 저장된 값을 그대로 둔다
  const fileActionGroups = Array.isArray(input.fileActionGroups)
    ? normalizeFileActionGroups(input.fileActionGroups)
    : normalizeFileActionGroups(((await kvs.get(STORAGE_KEY)) || {}).fileActionGroups);
  const settings = {
    activePacks,
    disabledPatterns: toggles.disabledPatterns,
    enabledPatterns: toggles.enabledPatterns,
    commentOnFindings: input.commentOnFindings !== false,
    commentLanguage: commentLanguage(input.commentLanguage),
    scanTargets: scanTargetsFromInput(input),
    fileActionGroups,
    updatedAt: new Date().toISOString(),
  };
  await kvs.set(STORAGE_KEY, settings);
  return { ok: true, settings: { ...settings, textSources: textSourcesOf(settings.scanTargets) } };
}

/** 설정 변경은 Jira 관리자만 (리졸버가 메인 화면과 공유되므로 서버에서 확인) */
export async function isJiraAdmin() {
  try {
    const response = await api.asUser().requestJira(
      route`/rest/api/3/mypermissions?permissions=ADMINISTER`,
      { headers: { Accept: 'application/json' } }
    );
    if (!response.ok) return false;
    const data = await response.json();
    return !!data.permissions?.ADMINISTER?.havePermission;
  } catch {
    return false;
  }
}

/**
 * 요청 하나 동안 쓰는 다운로드·삭제 허용 판정기 (결정 43). 사용자 권한(asUser)으로 Jira 관리자·프로젝트 관리자·
 * 그룹 소속을 읽는다. 결과는 이 요청 안에서만 캐시한다.
 */
export function fileActionChecker() {
  return createFileActionChecker({
    getPermissions: async (projectKey) => {
      const response = projectKey
        ? await api.asUser().requestJira(route`/rest/api/3/mypermissions?projectKey=${projectKey}&permissions=${FILE_ACTION_PERMISSIONS}`, { headers: { Accept: 'application/json' } })
        : await api.asUser().requestJira(route`/rest/api/3/mypermissions?permissions=${FILE_ACTION_PERMISSIONS}`, { headers: { Accept: 'application/json' } });
      if (!response.ok) return { isAdmin: false, isProjectAdmin: false };
      return permissionFlags(await response.json());
    },
    getUserGroups: async () => {
      const response = await api.asUser().requestJira(route`/rest/api/3/myself?expand=groups`, { headers: { Accept: 'application/json' } });
      if (!response.ok) return [];
      return groupsFromMyself(await response.json());
    },
    getAllowedGroups: async () => normalizeFileActionGroups(((await kvs.get(STORAGE_KEY)) || {}).fileActionGroups),
  });
}

/** 설정 화면 그룹 검색 (Jira 관리자만 호출). 반환: [{ groupId, name }] 최대 20개 */
export async function searchJiraGroups(query) {
  const q = String(query || '').trim().slice(0, 100);
  const response = await api.asUser().requestJira(route`/rest/api/3/groups/picker?query=${q}&maxResults=20`, { headers: { Accept: 'application/json' } });
  if (!response.ok) return { ok: false, code: 'group_search_failed' };
  const data = await response.json();
  return { ok: true, groups: normalizeFileActionGroups((data.groups || []).map((g) => ({ groupId: g.groupId, name: g.name }))) };
}
