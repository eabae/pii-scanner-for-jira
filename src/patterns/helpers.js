/**
 * 패턴 공용 도우미 — 문맥 키워드 확인, 마스킹
 */

/**
 * 매치 앞뒤 일정 거리 안에 키워드가 있는지.
 * 숫자만으로는 다른 번호와 구분이 안 되는 패턴(BSN, PESEL, 무구분 SSN 등)에 쓴다.
 */
function hasContext(match, keywordRegex, before = 120, after = 40) {
  const text = match.input || '';
  const start = Math.max(0, match.index - before);
  const end = Math.min(text.length, match.index + match[0].length + after);
  const re = new RegExp(keywordRegex.source, keywordRegex.flags.replace('g', ''));
  return re.test(text.slice(start, match.index)) || re.test(text.slice(match.index + match[0].length, end));
}

/** 앞 head자, 뒤 tail자만 남기고 가리기 (구분자 제거 후) */
function keep(value, head = 2, tail = 0) {
  const v = String(value).replace(/[\s-]/g, '');
  if (v.length <= head + tail) return '*'.repeat(v.length || 3);
  return v.slice(0, head) + '*'.repeat(v.length - head - tail) + (tail ? v.slice(-tail) : '');
}

const digitsOf = (s) => String(s).replace(/\D/g, '');

module.exports = { hasContext, keep, digitsOf };
