/**
 * 검사 기준 지문 (결정 36) — 순수 함수 (Forge API 없음, node:test로 테스트)
 *
 * 지문 = 탐지 결과에 영향을 주는 설정만으로 만든 짧은 해시.
 *   - 켜진 규정 팩(activePacks), 패턴 켜기·끄기(disabledPatterns·enabledPatterns)
 *   - 커스텀 룰 중 켜진 것의 이름·종류·패턴·위험도 (끈 룰은 탐지에 쓰지 않으므로 빼면 '켜짐' 변화가 그대로 반영된다)
 *   - 탐지 엔진 버전(ENGINE_VERSION): 내장 패턴·검증 로직이 바뀌면 올린다
 * 검사 대상 스위치·예외·알림 댓글 설정은 넣지 않는다(탐지 건수를 바꾸지 않는다).
 * 목록은 정렬·중복 제거해 순서와 무관하게 같은 값이 나온다. 해시(SHA-256 앞 12자리)만 저장하므로 룰 내용은 드러나지 않는다.
 *
 * 판정: 저장된 지문 ≠ 현재 지문이면 '이전 기준(stale)'. 지문이 없는 기존 결과(이 기능 이전)는 기준선 지문으로 본다.
 * 기준선 = 이 기능이 배포된 뒤 처음 계산한 현재 지문(Forge Storage 'policy-baseline'). 설정을 바꾸기 전에 먼저 고정한다.
 * → 배포 직후에는 모든 기존 결과가 현재 기준이고, 그 뒤 기준이 바뀌면 지문 없는 결과도 이전 기준이 된다.
 */
const crypto = require('crypto');

// 탐지 엔진 버전. src/patterns·src/engine의 패턴·검증 로직이 탐지 결과를 바꾸도록 고치면 1 올린다.
const ENGINE_VERSION = 1;
const FINGERPRINT_LENGTH = 12;
const FINGERPRINT_RE = /^[0-9a-f]{12}$/;
// 지문을 매기는(그래서 이전 기준이 될 수 있는) 결과 상태. 오류·검사 불가·미검사는 기준과 무관하다.
const STALE_STATUSES = ['findings', 'clean'];

const sortedStrings = (list) => [...new Set((Array.isArray(list) ? list : []).map((x) => String(x)))].sort();

/** 지문 입력(정규화된 객체). 테스트·설명용으로 내보낸다. 이 객체는 저장하지 않는다. */
function fingerprintInput(settings, rules) {
  const s = settings && typeof settings === 'object' ? settings : {};
  const customRules = (Array.isArray(rules) ? rules : [])
    .filter((r) => r && typeof r === 'object' && r.enabled !== false)
    .map((r) => [String(r.name || '').trim(), String(r.type || 'regex'), String(r.pattern || '').trim(), String(r.severity || 'medium')])
    .sort((a, b) => (a.join('\u0000') < b.join('\u0000') ? -1 : a.join('\u0000') > b.join('\u0000') ? 1 : 0));
  return {
    engine: ENGINE_VERSION,
    packs: sortedStrings(s.activePacks),
    disabled: sortedStrings(s.disabledPatterns),
    optIn: sortedStrings(s.enabledPatterns),
    rules: customRules,
  };
}

/** 설정(getSettings 값) + 커스텀 룰 목록 → 지문 (12자리 16진수) */
function policyFingerprint(settings, rules) {
  const json = JSON.stringify(fingerprintInput(settings, rules));
  return crypto.createHash('sha256').update(json).digest('hex').slice(0, FINGERPRINT_LENGTH);
}

function isFingerprint(x) {
  return typeof x === 'string' && FINGERPRINT_RE.test(x);
}

/** { current, baseline } 정리. 잘못된 값은 null */
function normalizePolicyState(state) {
  const s = state && typeof state === 'object' ? state : {};
  const current = isFingerprint(s.current) ? s.current : null;
  return { current, baseline: isFingerprint(s.baseline) ? s.baseline : current };
}

/** 결과가 어떤 기준으로 검사됐는지: 저장된 지문, 없으면 기준선 */
function resultFingerprint(result, state) {
  const r = result && typeof result === 'object' ? result : {};
  if (isFingerprint(r.policy)) return r.policy;
  return normalizePolicyState(state).baseline;
}

/**
 * 이전 기준으로 검사한 결과인가. result: 파일 요약 또는 본문 요약(status, policy).
 * 현재 지문을 모르면(상태 없음) false — 경고를 함부로 내지 않는다.
 */
function isStale(result, state) {
  if (!result || typeof result !== 'object' || !STALE_STATUSES.includes(result.status)) return false;
  const { current } = normalizePolicyState(state);
  if (!current) return false;
  const fp = resultFingerprint(result, state);
  return Boolean(fp) && fp !== current;
}

/** 설정 저장 전후 지문이 바뀌었는가 */
function policyChanged(before, after) {
  return Boolean(before) && Boolean(after) && before !== after;
}

module.exports = {
  ENGINE_VERSION,
  STALE_STATUSES,
  fingerprintInput,
  policyFingerprint,
  isFingerprint,
  normalizePolicyState,
  resultFingerprint,
  isStale,
  policyChanged,
};
