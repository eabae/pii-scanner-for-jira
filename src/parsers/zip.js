/**
 * 간이 ZIP 리더 (hwpx, pptx, .zip 압축 파일 공용)
 * 중앙 디렉터리를 기준으로 읽어 data descriptor를 쓰는 파일도 처리한다.
 * 압축 폭탄 방지를 위해 항목별 해제 크기를 제한한다.
 */
const { inflateRawSync } = require('zlib');

const MAX_ENTRY_BYTES = 50 * 1024 * 1024;

function findEocd(buf) {
  const min = Math.max(0, buf.length - 0xffff - 22);
  for (let i = buf.length - 22; i >= min; i--) {
    if (buf.readUInt32LE(i) === 0x06054b50) return i;
  }
  return -1;
}

function inflateEntry(method, raw) {
  if (method === 0) return raw;
  if (method === 8) {
    try {
      return inflateRawSync(raw, { maxOutputLength: MAX_ENTRY_BYTES });
    } catch {
      return Buffer.alloc(0);
    }
  }
  return Buffer.alloc(0);
}

/**
 * 중앙 디렉터리의 항목 정보만 읽는다(압축은 풀지 않음). 중앙 디렉터리가 없으면 null.
 * 반환: { count, entries: [{ name, method, flags, encrypted, compSize, size, start }] }
 * - count: 중앙 디렉터리에 적힌 항목 수(실제 읽은 수보다 클 수 있음)
 * - start: 압축 데이터 시작 위치. 로컬 헤더가 깨졌으면 -1
 */
function listZipEntries(buffer) {
  const eocd = buffer.length >= 22 ? findEocd(buffer) : -1;
  if (eocd < 0) return null;

  const count = buffer.readUInt16LE(eocd + 10);
  let p = buffer.readUInt32LE(eocd + 16);
  const entries = [];

  for (let i = 0; i < count && p + 46 <= buffer.length; i++) {
    if (buffer.readUInt32LE(p) !== 0x02014b50) break;
    const flags = buffer.readUInt16LE(p + 8);
    const method = buffer.readUInt16LE(p + 10);
    const compSize = buffer.readUInt32LE(p + 20);
    const size = buffer.readUInt32LE(p + 24);
    const nameLen = buffer.readUInt16LE(p + 28);
    const extraLen = buffer.readUInt16LE(p + 30);
    const commentLen = buffer.readUInt16LE(p + 32);
    const localOffset = buffer.readUInt32LE(p + 42);
    const name = buffer.subarray(p + 46, p + 46 + nameLen).toString('utf-8');
    p += 46 + nameLen + extraLen + commentLen;

    let start = -1;
    if (localOffset + 30 <= buffer.length && buffer.readUInt32LE(localOffset) === 0x04034b50) {
      const lNameLen = buffer.readUInt16LE(localOffset + 26);
      const lExtraLen = buffer.readUInt16LE(localOffset + 28);
      const s = localOffset + 30 + lNameLen + lExtraLen;
      if (s + compSize <= buffer.length) start = s;
    }
    // 일반 목적 플래그 bit 0 = 암호화 (ZipCrypto·AES 모두)
    entries.push({ name, method, flags, encrypted: (flags & 1) === 1, compSize, size, start });
  }
  return { count, entries };
}

/**
 * 항목 하나의 압축을 푼다. maxBytes를 넘으면 { ok:false, error:'too_large' },
 * 지원하지 않는 압축 방식·깨진 데이터는 { ok:false, error:'bad_entry' }.
 */
function inflateEntryLimited(buffer, entry, maxBytes) {
  if (entry.start < 0) return { ok: false, error: 'bad_entry' };
  const raw = buffer.subarray(entry.start, entry.start + entry.compSize);
  if (entry.method === 0) {
    return raw.length > maxBytes ? { ok: false, error: 'too_large' } : { ok: true, data: raw };
  }
  if (entry.method !== 8) return { ok: false, error: 'bad_entry' };
  try {
    // maxBytes + 1까지 풀어 보고 넘으면 한도 초과로 본다(선언된 크기는 믿지 않는다)
    const data = inflateRawSync(raw, { maxOutputLength: maxBytes + 1 });
    return data.length > maxBytes ? { ok: false, error: 'too_large' } : { ok: true, data };
  } catch (err) {
    if (err && (err.code === 'ERR_BUFFER_TOO_LARGE' || err instanceof RangeError)) return { ok: false, error: 'too_large' };
    return { ok: false, error: 'bad_entry' };
  }
}

/** 이름 필터에 맞는 항목만 { name, data }로 반환 */
function readZipEntries(buffer, filter = () => true) {
  const list = listZipEntries(buffer);
  if (!list) return readByLocalHeaders(buffer, filter);

  const entries = [];
  for (const e of list.entries) {
    if (!filter(e.name) || e.start < 0) continue;
    entries.push({ name: e.name, data: inflateEntry(e.method, buffer.subarray(e.start, e.start + e.compSize)) });
  }
  return entries;
}

/** 중앙 디렉터리가 없을 때(손상된 파일) 로컬 헤더를 따라 읽기 */
function readByLocalHeaders(buffer, filter) {
  const entries = [];
  let pos = 0;
  while (pos + 30 <= buffer.length && buffer.readUInt32LE(pos) === 0x04034b50) {
    const method = buffer.readUInt16LE(pos + 8);
    const compSize = buffer.readUInt32LE(pos + 18);
    const nameLen = buffer.readUInt16LE(pos + 26);
    const extraLen = buffer.readUInt16LE(pos + 28);
    const name = buffer.subarray(pos + 30, pos + 30 + nameLen).toString('utf-8');
    const start = pos + 30 + nameLen + extraLen;
    if (start + compSize > buffer.length) break;
    if (filter(name)) entries.push({ name, data: inflateEntry(method, buffer.subarray(start, start + compSize)) });
    pos = start + compSize;
  }
  return entries;
}

function isZip(buffer) {
  return buffer.length >= 4 && buffer.readUInt32LE(0) === 0x04034b50;
}

module.exports = { readZipEntries, listZipEntries, inflateEntryLimited, isZip };
