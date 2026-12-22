/**
 * 검사 기준 지문의 현재 값·기준선 (결정 36). 순수 계산은 policyFingerprint.js.
 * 기준선: Forge Storage 'policy-baseline' = { fp, at }. 처음 읽을 때(배포 뒤 첫 화면·스캔·설정 저장 전) 현재 지문으로 고정한다.
 * 지문이 없는 기존 결과는 기준선으로 검사한 것으로 본다 → 배포 직후 경고가 쏟아지지 않는다.
 */
import api, { route } from '@forge/api';
import { kvs } from '@forge/kvs';
import { getSettings } from './settings';
import { getCustomRules } from './customRules';
import { policyFingerprint, isFingerprint } from './policyFingerprint';
import { REAGGREGATE_JQL } from './scanTargets';

const BASELINE_KEY = 'policy-baseline';

/** 현재 설정·룰로 지문 계산 (settings·rules를 이미 읽었으면 넘긴다) */
export async function currentFingerprint({ settings, rules } = {}) {
  const [s, r] = await Promise.all([settings || getSettings(), rules || getCustomRules().catch(() => [])]);
  return policyFingerprint(s, r);
}

/** { current, baseline }. 기준선이 없으면 지금 지문을 기준선으로 저장한다. 실패해도 current는 돌려준다. */
export async function getPolicyState(opts = {}) {
  const current = await currentFingerprint(opts);
  let baseline = null;
  try {
    const saved = await kvs.get(BASELINE_KEY);
    if (saved && isFingerprint(saved.fp)) baseline = saved.fp;
    else {
      await kvs.set(BASELINE_KEY, { fp: current, at: new Date().toISOString() });
      baseline = current;
    }
  } catch (e) {
    console.error('[PII Scanner] Policy baseline read failed:', e.message);
    baseline = current;
  }
  return { current, baseline };
}

/**
 * 기준이 바뀐 뒤 이전 기준이 된 결과의 추정치: 결과가 있는 이슈 수(최대값, Jira 근사 건수).
 * 정확히 세려면 모든 이슈 속성을 읽어야 해서 비싸다. 실패하면 null(화면은 '일부'로 표시).
 */
export async function estimateStaleIssues() {
  try {
    const res = await api.asApp().requestJira(route`/rest/api/3/search/approximate-count`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Accept: 'application/json' },
      body: JSON.stringify({ jql: REAGGREGATE_JQL.replace(/ ORDER BY .*$/, '') }),
    });
    if (!res.ok) return null;
    const data = await res.json();
    const n = Number(data && data.count);
    return Number.isFinite(n) && n >= 0 ? Math.floor(n) : null;
  } catch (e) {
    console.error('[PII Scanner] Stale estimate failed:', e.message);
    return null;
  }
}
