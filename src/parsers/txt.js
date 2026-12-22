/**
 * 텍스트 계열 파서
 * - txt, csv, tsv, log, json, md: 그대로 읽기
 * - xml, html: 태그를 걷어내고 읽기
 * UTF-16 BOM(엑셀 "유니코드 텍스트" 저장 등)은 UTF-16으로 해석한다.
 * 한국 PII 패턴은 숫자·영문 위주라 CP949 파일도 숫자는 그대로 잡힌다.
 */
function decode(buffer) {
  if (buffer.length >= 2 && buffer[0] === 0xff && buffer[1] === 0xfe) {
    return buffer.subarray(2).toString('utf16le');
  }
  if (buffer.length >= 2 && buffer[0] === 0xfe && buffer[1] === 0xff) {
    const swapped = Buffer.from(buffer.subarray(2));
    swapped.swap16();
    return swapped.toString('utf16le');
  }
  if (buffer.length >= 3 && buffer[0] === 0xef && buffer[1] === 0xbb && buffer[2] === 0xbf) {
    return buffer.subarray(3).toString('utf-8');
  }
  return buffer.toString('utf-8');
}

async function parseTxt(buffer) {
  return decode(buffer);
}

const ENTITIES = { amp: '&', lt: '<', gt: '>', quot: '"', apos: "'", nbsp: ' ' };

function stripMarkup(src) {
  return src
    .replace(/<(script|style)[\s\S]*?<\/\1>/gi, ' ')
    .replace(/<!--[\s\S]*?-->/g, ' ')
    .replace(/<[^>]+>/g, ' ')
    .replace(/&(#x[0-9a-f]+|#\d+|[a-z]+);/gi, (m, e) => {
      if (e[0] === '#') {
        const code = e[1].toLowerCase() === 'x' ? parseInt(e.slice(2), 16) : parseInt(e.slice(1), 10);
        return Number.isFinite(code) ? String.fromCodePoint(code) : ' ';
      }
      return ENTITIES[e.toLowerCase()] ?? m;
    });
}

async function parseMarkup(buffer) {
  return stripMarkup(decode(buffer));
}

module.exports = { parseTxt, parseMarkup, stripMarkup };
