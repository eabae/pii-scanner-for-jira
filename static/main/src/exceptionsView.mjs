// 예외(오탐·허용) 화면 규칙 — 순수 함수 (테스트: tests/exceptionsView.test.js), 결정 17.
// 서버 집계(pii-scan)의 파일별 결과·본문 요약에 exception이 붙어 온다. 탐지 값은 없다.
// 표시 방식은 '스캔 대상 꺼짐'과 같다: 상태는 'excepted', 마지막 결과는 scanResult.last에 두고 흐리게 보여준다.

export const EXCEPTION_TYPES = ['false_positive', 'accepted_risk'];
export const MAX_REASON = 200;

/**
 * 행 하나에 예외를 적용한다. 스캔 대상 꺼짐('off')이 먼저다(끈 대상은 그대로 둔다).
 * 반환: 예외가 있으면 { ...row, excepted: true, scanResult: { status: 'excepted', exception, last } }
 */
export function applyException(row) {
  const r = row && row.scanResult;
  if (!r || !r.exception || r.status === 'off' || r.status === 'excepted') return row;
  const { exception, ...last } = r;
  return { ...row, excepted: true, scanResult: { status: 'excepted', exception, last } };
}

export function applyExceptions(rows) {
  return (rows || []).map(applyException);
}

/** 예외를 걸 수 있는 행: 지금 결과가 '의심'이거나 이미 예외인 행 */
export function canMarkException(row) {
  const r = row && row.scanResult;
  if (!r || row.isScanning || row.isDeleting || row.targetOff) return false;
  return r.status === 'findings' || r.status === 'excepted';
}

/** 행의 실제(마지막) 결과 — 예외면 last */
export function effectiveResult(row) {
  const r = (row && row.scanResult) || {};
  return r.status === 'excepted' ? (r.last || {}) : r;
}

/** 사유 입력 검사 (서버와 같은 규칙). 반환: null(통과) 또는 오류 코드 */
export function reasonError(reason) {
  const s = String(reason || '').replace(/[\u0000-\u001f\u007f]/g, ' ').replace(/\s+/g, ' ').trim();
  if (!s) return 'reason_required';
  if (s.length > MAX_REASON) return 'reason_too_long';
  return null;
}

/** 서버 응답의 예외를 원래 결과(scanResult 또는 본문 text)에 붙이거나 뗀다 */
export function withException(result, exception) {
  const out = { ...(result || {}) };
  if (exception) out.exception = exception; else delete out.exception;
  return out;
}
