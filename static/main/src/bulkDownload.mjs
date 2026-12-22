// 첨부파일 일괄 다운로드 — 순수 함수 (테스트: tests/bulkDownload.test.js, 결정 35)
// 파일 바이트는 브라우저가 @forge/bridge requestJira(사용자 권한)로 받고, 여기서 ZIP(무압축)으로 묶는다.
// 앱 서버는 파일을 보지 않는다. 탐지 값은 다루지 않는다(결정 1).

/** 상한: 브라우저 메모리 기준 (근거는 decisions.md 결정 35) */
export const BULK_LIMITS = Object.freeze({
  maxFiles: 50,
  maxTotalBytes: 200 * 1024 * 1024,
  maxFileBytes: 25 * 1024 * 1024,
});

const NUMERIC_ID_RE = /^[0-9]{1,19}$/;
const ISSUE_KEY_RE = /^[A-Z][A-Z0-9_]{0,254}-[1-9][0-9]*$/;
const WINDOWS_RESERVED = /^(con|prn|aux|nul|com[0-9]|lpt[0-9])$/i;
const MAX_NAME = 180;

/**
 * 표에서 고른 행 → 내려받을 수 있는 첨부파일만.
 * 본문(_text) 행, 검사 중·삭제 중 행, 그룹 헤더, 숫자가 아닌 ID는 뺀다. 같은 ID는 한 번만.
 */
export function selectDownloadable(rows) {
  const seen = new Set();
  const out = [];
  for (const a of rows || []) {
    if (!a || a._text || a.isScanning || a.isDeleting || a._kind === 'group') continue;
    const id = String(a.id ?? '');
    if (!NUMERIC_ID_RE.test(id) || seen.has(id)) continue;
    seen.add(id);
    out.push(a);
  }
  return out;
}

/**
 * 상한 검사. 반환: { ok, files, tooLarge, totalBytes, count, reasons[] }
 * - 한 파일이 maxFileBytes를 넘으면 그 파일만 미리 빼고(tooLarge, 사유 file_too_large) 나머지로 계속한다.
 * - 남은 파일 수·총 크기가 상한을 넘으면 ok=false (too_many_files / too_large_total) → 선택을 줄이라고 안내.
 */
export function checkBulkLimits(files, limits = BULK_LIMITS) {
  const list = Array.isArray(files) ? files : [];
  const size = (a) => Math.max(0, Number(a?.size) || 0);
  const tooLarge = list.filter((a) => size(a) > limits.maxFileBytes);
  const ok = list.filter((a) => size(a) <= limits.maxFileBytes);
  const totalBytes = ok.reduce((n, a) => n + size(a), 0);
  const reasons = [];
  if (ok.length > limits.maxFiles) reasons.push('too_many_files');
  if (totalBytes > limits.maxTotalBytes) reasons.push('too_large_total');
  if (!ok.length) reasons.push('nothing_to_download');
  return { ok: reasons.length === 0, files: ok, tooLarge, totalBytes, count: ok.length, reasons };
}

/** 이슈 키 → ZIP 폴더 이름. 키 모양이 아니면 '_unknown'. */
export function safeFolder(issueKey) {
  const k = String(issueKey || '').trim().toUpperCase();
  return ISSUE_KEY_RE.test(k) ? k : '_unknown';
}

/**
 * 파일 이름 → ZIP 안에서 안전한 이름 하나(경로 없음).
 * - 경로 구분자(/ \)가 있으면 마지막 부분만 → ../ 경로 이탈이 생기지 않는다.
 * - 제어 문자와 Windows 금지 문자(<>:"|?*)는 '_', 앞의 점·공백과 끝의 점·공백은 뺀다('.', '..' 방지).
 * - 비면 'file', Windows 예약 이름(CON, NUL…)은 앞에 '_'. 너무 길면 확장자를 살려 자른다.
 */
export function safeFileName(name) {
  let s = String(name ?? '');
  s = s.split(/[/\\]/).pop();
  s = s.replace(/[\u0000-\u001f\u007f<>:"|?*]/g, '_');
  s = s.replace(/^[.\s]+/, '').replace(/[.\s]+$/, '');
  if (!s) s = 'file';
  const dot = s.lastIndexOf('.');
  const base = dot > 0 ? s.slice(0, dot) : s;
  const ext = dot > 0 ? s.slice(dot) : '';
  let out = WINDOWS_RESERVED.test(base) ? `_${base}${ext}` : s;
  if (out.length > MAX_NAME) {
    const keepExt = ext.length <= 20 ? ext : '';
    out = out.slice(0, MAX_NAME - keepExt.length) + keepExt;
  }
  return out;
}

/**
 * 파일마다 ZIP 안 경로 `<이슈키>/<파일이름>`. 같은 폴더에서 이름이 겹치면(대소문자 무시)
 * 'name (2).ext', 'name (3).ext'… 입력 순서를 지킨다. 반환: 입력과 같은 길이의 경로 배열.
 */
export function zipEntryNames(files) {
  const used = new Set();
  return (files || []).map((a) => {
    const folder = safeFolder(a?.issueKey);
    const name = safeFileName(a?.fileName);
    const dot = name.lastIndexOf('.');
    const base = dot > 0 ? name.slice(0, dot) : name;
    const ext = dot > 0 ? name.slice(dot) : '';
    let candidate = `${folder}/${name}`;
    for (let n = 2; used.has(candidate.toLowerCase()); n++) candidate = `${folder}/${base} (${n})${ext}`;
    used.add(candidate.toLowerCase());
    return candidate;
  });
}

/** ZIP 이름: pii-attachments-<project>-YYYYMMDD.zip (로컬 날짜) */
export function zipFileName(projectKey, date = new Date()) {
  const p = String(projectKey || '').toUpperCase().replace(/[^A-Z0-9_]/g, '') || 'project';
  const d = date instanceof Date && !Number.isNaN(date.getTime()) ? date : new Date();
  const ymd = `${d.getFullYear()}${String(d.getMonth() + 1).padStart(2, '0')}${String(d.getDate()).padStart(2, '0')}`;
  return `pii-attachments-${p}-${ymd}.zip`;
}

/** requestJira 응답 상태 → 실패 사유 코드 (성공이면 null) */
export function fetchFailureCode(status) {
  if (status >= 200 && status < 300) return null;
  if (status === 401 || status === 403) return 'download_forbidden';
  if (status === 404) return 'attachment_not_found';
  return `download_failed (${Number(status) || 0})`;
}

/**
 * 받은 바이트 수 검사. 파일당 상한을 넘으면 file_too_large, Jira가 알려준 크기와 다르면 download_size_mismatch
 * (바이너리가 텍스트로 해석돼 깨진 경우 등 — 깨진 파일을 ZIP에 넣지 않는다). 크기를 모르면(0·없음) 비교하지 않는다.
 */
export function receivedSizeCode(received, expected, limits = BULK_LIMITS) {
  const n = Number(received) || 0;
  if (n > limits.maxFileBytes) return 'file_too_large';
  const want = Number(expected);
  if (Number.isFinite(want) && want > 0 && n !== want) return 'download_size_mismatch';
  return null;
}

/** 첨부파일 내용 주소 (redirect=false: 미디어 서버로 넘기지 않고 Jira가 바로 내용을 준다) */
export function attachmentContentPath(id) {
  const s = String(id ?? '');
  if (!NUMERIC_ID_RE.test(s)) throw new Error('invalid_attachment_id');
  return `/rest/api/3/attachment/content/${s}?redirect=false`;
}

/** 감사 기록 요청(리졸버 recordBulkDownload) 본문 — ID만 보낸다. 이슈 키·파일 이름은 서버가 Jira에서 다시 읽는다. */
export function auditPayload(projectKey, downloaded) {
  return {
    projectKey: String(projectKey || ''),
    targets: (downloaded || []).map((a) => ({ attachmentId: String(a.id), issueId: String(a.issueId || a.issueKey || '') })),
  };
}

// ─── ZIP (무압축 STORE, UTF-8 이름) ───
// 첨부파일 대부분(PDF·Office·이미지·ZIP)은 이미 압축돼 있어 다시 압축해도 거의 줄지 않는다.
// 무압축이면 라이브러리 없이 수십 줄로 만들 수 있고, Blob 조각을 그대로 이어 붙여 큰 버퍼 복사가 없다.
// 상한(200MB, 50개)이 ZIP64 경계(4GB, 65535개)보다 훨씬 작아 ZIP64는 쓰지 않는다.

let CRC_TABLE = null;
function crcTable() {
  if (CRC_TABLE) return CRC_TABLE;
  CRC_TABLE = new Uint32Array(256);
  for (let n = 0; n < 256; n++) {
    let c = n;
    for (let k = 0; k < 8; k++) c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1;
    CRC_TABLE[n] = c >>> 0;
  }
  return CRC_TABLE;
}

export function crc32(bytes) {
  const table = crcTable();
  let c = 0xffffffff;
  for (let i = 0; i < bytes.length; i++) c = table[(c ^ bytes[i]) & 0xff] ^ (c >>> 8);
  return (c ^ 0xffffffff) >>> 0;
}

function dosDateTime(date) {
  const d = date instanceof Date && !Number.isNaN(date.getTime()) ? date : new Date();
  const year = Math.min(Math.max(d.getFullYear(), 1980), 2107);
  return {
    time: (d.getHours() << 11) | (d.getMinutes() << 5) | Math.floor(d.getSeconds() / 2),
    date: ((year - 1980) << 9) | ((d.getMonth() + 1) << 5) | d.getDate(),
  };
}

/**
 * entries: [{ name, bytes: Uint8Array }] → ZIP 조각 배열(Uint8Array). new Blob(parts)로 한 파일이 된다.
 * 데이터 조각은 입력 bytes를 그대로 쓴다(복사하지 않음).
 */
export function buildZipParts(entries, now = new Date()) {
  const enc = new TextEncoder();
  const { time, date } = dosDateTime(now);
  const parts = [];
  const central = [];
  let offset = 0;
  for (const e of entries || []) {
    const name = enc.encode(e.name);
    const data = e.bytes instanceof Uint8Array ? e.bytes : new Uint8Array(e.bytes || 0);
    const crc = crc32(data);
    const local = new Uint8Array(30 + name.length);
    const lv = new DataView(local.buffer);
    lv.setUint32(0, 0x04034b50, true);
    lv.setUint16(4, 20, true);        // version needed
    lv.setUint16(6, 0x0800, true);    // bit 11: UTF-8 이름
    lv.setUint16(8, 0, true);         // STORE
    lv.setUint16(10, time, true);
    lv.setUint16(12, date, true);
    lv.setUint32(14, crc, true);
    lv.setUint32(18, data.length, true);
    lv.setUint32(22, data.length, true);
    lv.setUint16(26, name.length, true);
    lv.setUint16(28, 0, true);
    local.set(name, 30);
    parts.push(local, data);

    const cd = new Uint8Array(46 + name.length);
    const cv = new DataView(cd.buffer);
    cv.setUint32(0, 0x02014b50, true);
    cv.setUint16(4, 20, true);
    cv.setUint16(6, 20, true);
    cv.setUint16(8, 0x0800, true);
    cv.setUint16(10, 0, true);
    cv.setUint16(12, time, true);
    cv.setUint16(14, date, true);
    cv.setUint32(16, crc, true);
    cv.setUint32(20, data.length, true);
    cv.setUint32(24, data.length, true);
    cv.setUint16(28, name.length, true);
    cv.setUint32(42, offset, true);
    cd.set(name, 46);
    central.push(cd);
    offset += local.length + data.length;
  }
  const cdSize = central.reduce((n, c) => n + c.length, 0);
  const end = new Uint8Array(22);
  const ev = new DataView(end.buffer);
  ev.setUint32(0, 0x06054b50, true);
  ev.setUint16(8, central.length, true);
  ev.setUint16(10, central.length, true);
  ev.setUint32(12, cdSize, true);
  ev.setUint32(16, offset, true);
  return [...parts, ...central, end];
}
