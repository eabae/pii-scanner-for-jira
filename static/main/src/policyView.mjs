// 검사 기준 지문 화면 판정 (결정 36) — 순수 함수 (테스트: tests/policyView.test.js)
// 서버 src/policyFingerprint.js의 isStale과 같은 규칙. 지문은 해시뿐이라 화면은 같은지·다른지만 본다.
const FP_RE = /^[0-9a-f]{12}$/;
const STALE_STATUSES = ['findings', 'clean'];

const fp = (x) => (typeof x === 'string' && FP_RE.test(x) ? x : null);

/**
 * result: 표의 scanResult(파일 요약 또는 본문 요약, status·policy). policy: 서버가 준 { current, baseline }.
 * 지문 없는 결과는 기준선으로 본다. 현재 지문을 모르면 false.
 */
export function isStaleResult(result, policy) {
  if (!result || !STALE_STATUSES.includes(result.status)) return false;
  const current = fp(policy && policy.current);
  if (!current) return false;
  const used = fp(result.policy) || fp(policy && policy.baseline) || current;
  return used !== current;
}

/** 설정 저장 응답 → 안내 문구 키·값 (policyChanged가 아니면 null). staleEstimate가 없으면 '일부'로 */
export function policyNotice(res) {
  if (!res || !res.policyChanged) return null;
  const n = typeof res.staleEstimate === 'number' ? res.staleEstimate : NaN;
  return Number.isFinite(n) && n >= 0 ? { key: 'settings.policy.changed', count: Math.floor(n) } : { key: 'settings.policy.changedUnknown' };
}
