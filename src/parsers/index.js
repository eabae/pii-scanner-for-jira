/**
 * 파일 파서 통합 — 형식별 텍스트 추출
 */
const { parseTxt, parseMarkup } = require('./txt');
const { parsePptx } = require('./pptx');
const { parseXlsx } = require('./xlsx');
const { parsePdf } = require('./pdf');
const { parseDocx } = require('./docx');
const { parseHwp } = require('./hwp');
const { parseZipArchive } = require('./archive');
const { toStoredError } = require('../errorCodes');

const PARSERS = {
  'text/plain': parseTxt,
  'text/csv': parseTxt,
  'text/markup': parseMarkup,
  'application/vnd.openxmlformats-officedocument.presentationml.presentation': parsePptx,
  'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet': parseXlsx,
  'application/vnd.ms-excel': parseXlsx,
  'application/pdf': parsePdf,
  'application/vnd.openxmlformats-officedocument.wordprocessingml.document': parseDocx,
  'application/x-hwp': parseHwp,
  'application/haansofthwp': parseHwp,
  'application/hwp': parseHwp,
  'application/vnd.hancom.hwpx': parseHwp,
  // 압축 파일: 안의 지원 형식 파일을 이 extractText로 다시 뽑는다 (archive.js, 결정 22)
  'application/zip': parseZip,
  'application/x-zip-compressed': parseZip,
};

const EXT_MAP = {
  '.txt': 'text/plain',
  '.csv': 'text/csv',
  '.tsv': 'text/csv',
  '.log': 'text/plain',
  '.json': 'text/plain',
  '.md': 'text/plain',
  '.xml': 'text/markup',
  '.html': 'text/markup',
  '.htm': 'text/markup',
  '.pptx': 'application/vnd.openxmlformats-officedocument.presentationml.presentation',
  '.xlsx': 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet',
  '.xls': 'application/vnd.ms-excel',
  '.pdf': 'application/pdf',
  '.docx': 'application/vnd.openxmlformats-officedocument.wordprocessingml.document',
  '.hwp': 'application/x-hwp',
  '.hwpx': 'application/vnd.hancom.hwpx',
  '.zip': 'application/zip',
};

const MAX_FILE_SIZE = 5 * 1024 * 1024; // 5MB

function parseZip(buffer) {
  return parseZipArchive(buffer, {
    extractText,
    isSupported: (ext) => ext !== '.zip' && Boolean(EXT_MAP[ext]),
  });
}

function getMimeType(filename, contentType) {
  if (contentType && PARSERS[contentType]) return contentType;
  const ext = '.' + filename.split('.').pop().toLowerCase();
  return EXT_MAP[ext] || null;
}

/**
 * Jira 첨부 메타데이터의 크기(바이트)가 상한을 넘는지. 다운로드 전에 확인한다(결정 38).
 * 크기를 모르면(없음·숫자 아님) false — 받은 뒤 extractText가 다시 확인한다.
 */
function sizeExceeded(size) {
  if (size === null || size === undefined || size === '') return false;
  const n = Number(size);
  return Number.isFinite(n) && n > MAX_FILE_SIZE;
}

async function extractText(buffer, filename, contentType) {
  if (buffer.length > MAX_FILE_SIZE) {
    return { ok: false, error: 'size_exceeded', text: null };
  }

  const mime = getMimeType(filename, contentType);
  if (!mime) {
    return { ok: false, error: 'unsupported_format', text: null };
  }

  const parser = PARSERS[mime];
  if (!parser) {
    return { ok: false, error: 'unsupported_format', text: null };
  }

  try {
    // 파서는 문자열 또는 { text, warning }을 돌려준다
    const out = await parser(buffer);
    const text = typeof out === 'string' ? out : (out?.text ?? '');
    const warning = typeof out === 'string' ? null : (out?.warning || null);
    return { ok: true, error: null, text, warning };
  } catch (err) {
    // 파서 예외 원문은 파일 내용 일부를 담을 수 있다 → 허용 코드만, 나머지는 parse_error (결정 40)
    return { ok: false, error: toStoredError(err && err.message, 'parse_error'), text: null };
  }
}

function getSupportedExtensions() {
  return Object.keys(EXT_MAP);
}

module.exports = { extractText, getMimeType, getSupportedExtensions, sizeExceeded, MAX_FILE_SIZE };
