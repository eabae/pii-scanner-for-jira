/**
 * HWP / HWPX 파서
 *
 * HWP (한글 2.0~5.0): OLE2 복합 문서. BodyText/Section0 등에서 텍스트 추출.
 * HWPX: ZIP 기반 XML (OASIS 기반). Contents/section*.xml에서 텍스트 추출.
 *
 * Forge 환경 제약: 10MB 이내, 5초 이내 처리 목표.
 * 경쟁사 0개가 지원하는 핵심 차별화 기능.
 */

const { inflate } = require('zlib');
const { readZipEntries } = require('./zip');
const { promisify } = require('util');

const inflateAsync = promisify(inflate);

// --- HWPX (ZIP 기반 XML) ---

async function parseHwpx(buffer) {
  // HWPX는 ZIP 파일 — section XML에서 텍스트 추출
  // 간이 ZIP 파서 (Forge에서 외부 라이브러리 최소화)
  const entries = readZipEntries(buffer);
  const texts = [];

  for (const entry of entries) {
    if (/Contents\/section\d+\.xml$/i.test(entry.name)) {
      const xml = entry.data.toString('utf-8');
      const extracted = extractTextFromHwpxXml(xml);
      if (extracted) texts.push(extracted);
    }
  }

  return texts.join('\n');
}

function extractTextFromHwpxXml(xml) {
  // <hp:t> 또는 <t> 태그에서 텍스트 추출
  const texts = [];
  const regex = /<(?:hp:)?t[^>]*>([^<]*)<\/(?:hp:)?t>/g;
  let match;
  while ((match = regex.exec(xml)) !== null) {
    if (match[1].trim()) texts.push(match[1]);
  }
  return texts.join(' ');
}

// --- HWP (OLE2 복합 문서) ---

async function parseHwpOle2(buffer) {
  // OLE2 (Compound File Binary Format) 파서
  const ole = parseOle2(buffer);
  if (!ole) throw new Error('Invalid HWP file');

  const texts = [];

  // FileHeader에서 압축 여부 확인
  const fileHeader = ole.getStream('FileHeader');
  const isCompressed = fileHeader ? (fileHeader[36] & 0x01) !== 0 : true;

  // BodyText/Section0, Section1, ... 에서 텍스트 추출
  for (let i = 0; i < 256; i++) {
    const sectionName = `BodyText/Section${i}`;
    const sectionData = ole.getStream(sectionName);
    if (!sectionData) break;

    let raw = sectionData;
    if (isCompressed) {
      try {
        raw = await inflateAsync(sectionData);
      } catch {
        continue; // 압축 해제 실패 시 스킵
      }
    }

    const sectionText = extractTextFromHwpSection(raw);
    if (sectionText) texts.push(sectionText);
  }

  return texts.join('\n');
}

function extractTextFromHwpSection(buf) {
  // HWP 바이너리 레코드에서 텍스트 추출
  // 레코드 구조: Tag(4bytes) | Level(10bits) | Size
  const texts = [];
  let pos = 0;

  while (pos + 4 <= buf.length) {
    const header = buf.readUInt32LE(pos);
    const tagId = header & 0x3ff;
    const size = (header >> 20) & 0xfff;

    const actualSize = size === 0xfff ? buf.readUInt32LE(pos + 4) : size;
    const dataStart = size === 0xfff ? pos + 8 : pos + 4;

    if (dataStart + actualSize > buf.length) break;

    // HWPTAG_PARA_TEXT = 67 (0x43)
    if (tagId === 67 && actualSize > 0) {
      const text = extractParaText(buf, dataStart, actualSize);
      if (text.trim()) texts.push(text);
    }

    pos = dataStart + actualSize;
  }

  return texts.join('\n');
}

function extractParaText(buf, offset, length) {
  const chars = [];
  let i = offset;
  const end = offset + length;

  while (i + 1 < end) {
    const code = buf.readUInt16LE(i);
    i += 2;

    if (code === 0) break; // null terminator

    // HWP 특수 문자 코드 처리
    if (code < 32) {
      switch (code) {
        case 1: // 예약
        case 2: // 구역/단 정의
        case 3: // 필드 시작
          i += 12; // 확장 바이트 스킵
          break;
        case 4: // 필드 끝
        case 5: // 예약
        case 6: // 예약
        case 7: // 예약
        case 8: // 예약
          break;
        case 9: // 탭
          chars.push('\t');
          break;
        case 10: // 줄 바꿈
          chars.push('\n');
          break;
        case 11: // 그리기 개체/표
        case 12: // 예약
          i += 12;
          break;
        case 13: // 문단 나눔
          chars.push('\n');
          break;
        case 24: // 하이픈
          chars.push('-');
          break;
        default:
          break;
      }
    } else {
      chars.push(String.fromCharCode(code));
    }
  }

  return chars.join('');
}

// --- 간이 OLE2 파서 ---

function parseOle2(buffer) {
  // 매직 넘버 확인: D0 CF 11 E0 A1 B1 1A E1
  if (buffer.length < 512) return null;
  const magic = buffer.readUInt32LE(0);
  if (magic !== 0xe011cfd0) return null;

  const sectorSize = 1 << buffer.readUInt16LE(30);
  const fatSectors = buffer.readUInt32LE(44);
  const dirStart = buffer.readInt32LE(48);

  // FAT 테이블 읽기
  const fatEntries = [];
  for (let i = 0; i < 109 && i < fatSectors; i++) {
    const fatSectorId = buffer.readInt32LE(76 + i * 4);
    if (fatSectorId < 0) break;
    const fatOffset = (fatSectorId + 1) * sectorSize;
    for (let j = 0; j < sectorSize / 4; j++) {
      if (fatOffset + j * 4 + 4 <= buffer.length) {
        fatEntries.push(buffer.readInt32LE(fatOffset + j * 4));
      }
    }
  }

  function getChain(startSector) {
    const chain = [];
    let s = startSector;
    const visited = new Set();
    while (s >= 0 && !visited.has(s) && s < fatEntries.length) {
      visited.add(s);
      chain.push(s);
      s = fatEntries[s];
    }
    return chain;
  }

  function readStream(chain) {
    const parts = [];
    for (const s of chain) {
      const offset = (s + 1) * sectorSize;
      if (offset + sectorSize <= buffer.length) {
        parts.push(buffer.subarray(offset, offset + sectorSize));
      }
    }
    return Buffer.concat(parts);
  }

  // 디렉토리 엔트리 읽기
  const dirChain = getChain(dirStart);
  const dirData = readStream(dirChain);
  const entries = {};

  for (let i = 0; i < dirData.length; i += 128) {
    const nameLen = dirData.readUInt16LE(i + 64);
    if (nameLen <= 2) continue;
    const name = dirData.subarray(i, i + nameLen - 2).toString('utf16le');
    const startSector = dirData.readInt32LE(i + 116);
    const streamSize = dirData.readUInt32LE(i + 120);

    if (startSector >= 0 && streamSize > 0) {
      entries[name] = { startSector, streamSize };
    }
  }

  return {
    getStream(path) {
      // "BodyText/Section0" → "BodyText" 디렉토리 아래 "Section0"
      // 간이 구현: 이름에 path의 마지막 부분이 포함된 엔트리 찾기
      const parts = path.split('/');
      const target = parts[parts.length - 1];

      for (const [name, entry] of Object.entries(entries)) {
        if (name === target || name.includes(target)) {
          const chain = getChain(entry.startSector);
          const data = readStream(chain);
          return data.subarray(0, entry.streamSize);
        }
      }
      return null;
    },
  };
}

// --- 간이 ZIP 파서 (HWPX용) ---

// --- 메인 함수 ---

async function parseHwp(buffer) {
  // 매직 넘버로 HWP vs HWPX 판별
  const magic = buffer.readUInt32LE(0);

  if (magic === 0xe011cfd0) {
    // OLE2 = HWP
    return parseHwpOle2(buffer);
  }

  if (magic === 0x04034b50) {
    // ZIP = HWPX
    return parseHwpx(buffer);
  }

  throw new Error('Not a valid HWP/HWPX file');
}

module.exports = { parseHwp, parseHwpOle2, parseHwpx };
