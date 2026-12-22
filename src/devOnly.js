/**
 * development 전용 기능 판별 — 순수 함수 (Forge API 없음, node:test로 테스트). 결정 44.
 *
 * 데모 데이터(가짜 샘플 이슈 생성·삭제)는 Forge development 환경에서만 쓴다.
 * production·staging에서는 서버가 거절한다. 화면에서 메뉴를 숨기는 것(static/main/src/devMode.mjs)과 별개로
 * 리졸버를 직접 불러도 막히게 서버에서 한 번 더 확인한다.
 *
 * 판단 근거: 리졸버 context.environmentType ('DEVELOPMENT' | 'STAGING' | 'PRODUCTION', @forge/resolver 문서).
 * 값이 없거나, 모르는 값이거나, 읽다가 예외가 나면 false(거절). 안전한 쪽이 거절이다.
 */
const DEVELOPMENT = 'DEVELOPMENT';

function isDevelopmentEnv(context) {
  try {
    return context?.environmentType === DEVELOPMENT;
  } catch {
    return false;
  }
}

/** development가 아니면 리졸버가 돌려줄 거절 응답, development면 null. */
function demoDevOnlyError(context) {
  return isDevelopmentEnv(context) ? null : { ok: false, code: 'demo_dev_only' };
}

module.exports = { DEVELOPMENT, isDevelopmentEnv, demoDevOnlyError };
