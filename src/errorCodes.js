/**
 * 저장용 오류 코드 — 순수 함수 (결정 40).
 *
 * 파일·본문 결과(이슈 속성 pii-scan-file-*, pii-scan-text)와 화면 응답의 error에는 허용 목록의 코드만 넣는다.
 * 라이브러리 예외 원문(파서가 던진 메시지 등)은 파일 내용 일부를 담을 수 있어 저장하지 않는다.
 * 모양은 화면(describeError)이 읽는 그대로: 'code' 또는 'code (상태)' — 예: 'download_failed (403)'.
 */
const STORED_ERROR_CODES = new Set([
  // 다운로드·조회
  'download_failed', 'download_forbidden', 'attachment_not_found', 'issue_not_found', 'issue_read_failed',
  'invalid_target', 'rate_limited', 'property_write_failed',
  // 파일 형식·추출 (parsers)
  'size_exceeded', 'unsupported_format', 'no_text_layer', 'encrypted', 'invalid_zip', 'archive_limit',
  'archive_no_supported', 'invalid_pptx', 'no_slides', 'parse_error',
  // 그 밖
  'scan_failed', 'target_off',
]);

/**
 * 오류 문자열 → 저장해도 되는 코드. 허용 목록에 없으면 fallback.
 * @param {*} error  'download_failed (403)', 'encrypted', 예외 메시지 원문 등
 * @param {string} [fallback='scan_failed']
 */
function toStoredError(error, fallback = 'scan_failed') {
  if (error === null || error === undefined || error === '') return null;
  const s = String(error);
  const m = /^([a-z][a-z0-9_]{0,59})(?: \((\d{3})\))?$/.exec(s.trim());
  if (m && STORED_ERROR_CODES.has(m[1])) return m[2] ? `${m[1]} (${m[2]})` : m[1];
  return STORED_ERROR_CODES.has(fallback) ? fallback : 'scan_failed';
}

module.exports = { STORED_ERROR_CODES, toStoredError };
