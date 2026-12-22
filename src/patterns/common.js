/**
 * 공통 PII 패턴 — 모든 국가 팩에서 공유
 * 이메일, 신용카드 (Luhn), 전화번호 (기본)
 */

const EMAIL_REGEX = /\b[A-Za-z0-9._%+-]+@[A-Za-z0-9.-]+\.[A-Za-z]{2,}\b/g;

// 신용카드 — Luhn 체크
const CARD_REGEX = /\b(?:4\d{3}|5[1-5]\d{2}|6(?:011|5\d{2})|3[47]\d{2}|3(?:0[0-5]|[68]\d)\d)[- ]?\d{4}[- ]?\d{4}[- ]?\d{1,4}\b/g;

function validateLuhn(numStr) {
  const digits = numStr.replace(/[- ]/g, '').split('').map(Number);
  if (digits.length < 13 || digits.length > 19) return false;
  let sum = 0;
  let alt = false;
  for (let i = digits.length - 1; i >= 0; i--) {
    let d = digits[i];
    if (alt) {
      d *= 2;
      if (d > 9) d -= 9;
    }
    sum += d;
    alt = !alt;
  }
  return sum % 10 === 0;
}

// 한국 전화번호 — 010, 02, 031 등
const PHONE_KR_REGEX = /\b(0(?:10|2|31|32|33|41|42|43|44|51|52|53|54|55|61|62|63|64|70))[- ]?(\d{3,4})[- ]?(\d{4})\b/g;

const COMMON_PATTERNS = [
  {
    id: 'common-email',
    name: '이메일',
    nameEn: 'Email Address',
    severity: 'low',
    regex: EMAIL_REGEX,
    validate: () => true,
    extract: (match) => match[0],
    mask: (val) => {
      // 아이디 첫 글자와 최상위 도메인만 (예: a***@e***.com)
      const [local, domain = ''] = val.split('@');
      const dot = domain.lastIndexOf('.');
      const tld = dot >= 0 ? domain.slice(dot) : '';
      return local.slice(0, 1) + '***@' + (domain[0] || '') + '***' + tld;
    },
  },
  {
    id: 'common-card',
    name: '신용카드번호',
    nameEn: 'Credit Card Number',
    severity: 'high',
    regex: CARD_REGEX,
    validate: (match) => validateLuhn(match[0]),
    extract: (match) => match[0].replace(/[- ]/g, ''),
    mask: (val) => '****-****-****-' + val.slice(-4),
  },
  {
    id: 'common-phone-kr',
    name: '전화번호',
    nameEn: 'Phone Number (KR)',
    severity: 'low',
    // 031-123-4567, 070-1234-5678처럼 한국·일본 형식이 같은 번호는 APPI 팩을 켜도 지금처럼 한국 번호로 한 번만 센다 (결정 21·24)
    overrides: ['jp-phone'],
    regex: PHONE_KR_REGEX,
    validate: () => true,
    extract: (match) => match[0].replace(/[- ]/g, ''),
    mask: (val) => val.slice(0, 3) + '-****-**' + val.slice(-2),
  },
];

module.exports = { COMMON_PATTERNS, validateLuhn };
