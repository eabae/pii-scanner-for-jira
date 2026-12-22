// 개발용 표시(스캔 로그 패널, build 번호)는 Forge development 환경에서만 보인다 (결정 32).
// 환경은 @forge/bridge view.getContext()가 주는 environmentType('DEVELOPMENT' | 'STAGING' | 'PRODUCTION')으로 판단한다.
// 컨텍스트가 없거나, 값이 없거나, 읽다가 예외가 나면 false(숨김)로 둔다. 안전한 쪽이 숨김이다.
// React·DOM 의존이 없어 .mjs로 두어 node:test에서 바로 import한다 (tests/devMode.test.js).

export const DEVELOPMENT = 'DEVELOPMENT';

export function isDevelopmentContext(ctx) {
  try {
    return ctx?.environmentType === DEVELOPMENT;
  } catch {
    return false;
  }
}
