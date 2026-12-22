/**
 * 탐지 전 텍스트 정리 — 전각(full-width) 숫자·영문·기호와 여러 가지 대시를 반각으로 (결정 24)
 *
 * 일본어(그리고 일부 한국어·중국어) 문서는 번호를 "０９０－１２３４－５６７８", "ＡＢ１２３４５６７８ＣＤ"처럼
 * 전각으로 쓰는 일이 많다. 정규식은 반각만 보므로 엔진(scanText)에서 모든 팩에 앞서 한 번 바꾼다.
 *
 * 글자 수를 바꾸지 않는다(한 UTF-16 코드 단위 → 한 코드 단위). 그래서 탐지 위치(offset·length)와
 * 겹침 규칙(결정 21)은 원문 기준 그대로다. 마스킹 값은 반각으로 정리된 값에서 만든다.
 *
 * - U+FF01–U+FF5E(！–～, ０–９, Ａ–Ｚ, ａ–ｚ, －, ＋, ＠, （ ） …) → U+0021–U+007E
 * - U+3000(전각 공백) → ' '
 * - 하이픈 계열 ‐ ‑ ‒ − ﹣ → '-'  (항상)
 * - – — ― ー ｰ → '-'  (앞뒤가 모두 숫자일 때만. "パスポート"의 장음 부호나 영어 문장의 대시는 그대로)
 */

const ALWAYS_DASH = new Set(['‐', '‑', '‒', '−', '﹣']);
const DIGIT_DASH = new Set(['–', '—', '―', 'ー', 'ｰ']);

const toHalf = (ch) => {
  const c = ch.charCodeAt(0);
  if (c >= 0xff01 && c <= 0xff5e) return String.fromCharCode(c - 0xfee0);
  if (c === 0x3000) return ' ';
  if (ALWAYS_DASH.has(ch)) return '-';
  return ch;
};

const isDigit = (ch) => ch >= '0' && ch <= '9';

/** 길이를 유지하며 반각으로. 바꿀 글자가 없으면 원문을 그대로 돌려준다. */
function normalizeText(text) {
  if (typeof text !== 'string' || text === '') return typeof text === 'string' ? text : '';
  // 빠른 길: 바꿀 후보가 하나도 없으면 그대로
  if (!/[！-～　‐-―−﹣ーｰ]/.test(text)) return text;
  const out = new Array(text.length);
  for (let i = 0; i < text.length; i++) out[i] = toHalf(text[i]);
  for (let i = 0; i < out.length; i++) {
    if (DIGIT_DASH.has(out[i]) && i > 0 && i < out.length - 1 && isDigit(out[i - 1]) && isDigit(toHalf(out[i + 1]))) {
      out[i] = '-';
    }
  }
  return out.join('');
}

module.exports = { normalizeText };
