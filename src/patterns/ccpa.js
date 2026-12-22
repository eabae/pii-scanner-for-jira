/**
 * CCPA (미국 캘리포니아) 팩 — SSN, ITIN, Medicare(MBI), 여권, 운전면허, 은행 라우팅번호, 전화번호
 * CCPA·CPRA의 "민감한 개인정보"에 해당하는 정부 발급 번호와 금융·의료 식별자 위주.
 */
const { hasContext, keep, digitsOf } = require('./helpers');

// SSN: 지역 000·666·900번대 불가, 그룹 00 불가, 일련 0000 불가
function validSsnParts(area, group, serial) {
  const a = Number(area);
  return a !== 0 && a !== 666 && a < 900 && group !== '00' && serial !== '0000';
}

// ITIN: 9로 시작, 가운데 두 자리가 50–65, 70–88, 90–92, 94–99
function validItinGroup(group) {
  const g = Number(group);
  return (g >= 50 && g <= 65) || (g >= 70 && g <= 88) || (g >= 90 && g <= 92) || (g >= 94 && g <= 99);
}

// ABA 라우팅번호: 가중치 3,7,1 체크섬 + 앞 두 자리 범위
function validateAba(raw) {
  const d = digitsOf(raw).split('').map(Number);
  if (d.length !== 9) return false;
  const prefix = d[0] * 10 + d[1];
  const prefixOk = prefix <= 12 || (prefix >= 21 && prefix <= 32) || (prefix >= 61 && prefix <= 72) || prefix === 80;
  const sum = 3 * (d[0] + d[3] + d[6]) + 7 * (d[1] + d[4] + d[7]) + (d[2] + d[5] + d[8]);
  return prefixOk && sum % 10 === 0;
}

// MBI 문자 집합: S, L, O, I, B, Z 제외
const A = '[AC-HJKMNP-RT-Y]';
const AN = '[AC-HJKMNP-RT-Y0-9]';

const CCPA_PATTERNS = [
  {
    id: 'us-ssn',
    name: '미국 사회보장번호 (SSN)',
    nameEn: 'US Social Security Number',
    severity: 'high',
    regex: /(?<![\d-])(\d{3})([- ]?)(\d{2})\2(\d{4})(?![\d-])/g,
    validate: (m) => {
      if (m[1][0] === '9' || !validSsnParts(m[1], m[3], m[4])) return false;
      // 하이픈 형식(123-45-6789)만 바로 인정. 공백·무구분은 일반 숫자와 헷갈리므로 문맥 필요
      return m[2] === '-' || hasContext(m, /\bSSN\b|social security/i);
    },
    extract: (m) => m[1] + m[3] + m[4],
    mask: (v) => '***-**-' + digitsOf(v).slice(-2).padStart(4, '*'),
  },
  {
    id: 'us-itin',
    name: '미국 개인납세자번호 (ITIN)',
    nameEn: 'US ITIN',
    severity: 'high',
    regex: /(?<![\d-])9\d{2}([- ]?)(\d{2})\1\d{4}(?![\d-])/g,
    validate: (m) => validItinGroup(m[2]) && (m[1] === '-' || hasContext(m, /\bITIN\b|taxpayer/i)),
    extract: (m) => digitsOf(m[0]),
    mask: (v) => '9**-**-**' + digitsOf(v).slice(-2),
  },
  {
    id: 'us-mbi',
    name: '미국 Medicare 번호 (MBI)',
    nameEn: 'US Medicare Beneficiary Identifier',
    severity: 'high',
    regex: new RegExp(`\\b[1-9]${A}${AN}\\d-?${A}${AN}\\d-?${A}{2}\\d{2}\\b`, 'g'),
    validate: () => true,
    extract: (m) => m[0].replace(/-/g, ''),
    mask: (v) => keep(v, 1),
  },
  {
    id: 'us-passport',
    name: '미국 여권번호',
    nameEn: 'US Passport Number',
    severity: 'high',
    regex: /\b[A-Z]?\d{8,9}\b/g,
    validate: (m) => hasContext(m, /passport/i, 60, 20),
    extract: (m) => m[0],
    mask: (v) => keep(v, 1, 2),
  },
  {
    id: 'us-driver-license',
    name: '미국 운전면허번호',
    nameEn: 'US Driver License Number',
    severity: 'medium',
    regex: /\b(?=[A-Z0-9-]*\d)[A-Z0-9][A-Z0-9-]{4,14}\b/g,
    validate: (m) => hasContext(m, /driver'?s?\s*licen[cs]e|\bDLN?\b|\bD\.L\.|license\s*(?:no|number|#)/i, 40, 0),
    extract: (m) => m[0],
    mask: (v) => keep(v, 1, 2),
  },
  {
    id: 'us-aba-routing',
    name: '미국 은행 라우팅번호',
    nameEn: 'US ABA Routing Number',
    severity: 'medium',
    regex: /(?<![\d-])\d{9}(?![\d-])/g,
    validate: (m) => validateAba(m[0]) && hasContext(m, /routing|\bABA\b|\bRTN\b/i),
    extract: (m) => m[0],
    mask: (v) => keep(v, 0, 2),
  },
  {
    id: 'us-phone',
    name: '미국 전화번호',
    nameEn: 'US Phone Number',
    severity: 'low',
    regex: /(?<![\d-])(?:\+1[ .-]?)?(?:\([2-9]\d{2}\)\s?|[2-9]\d{2}[ .-])[2-9]\d{2}[ .-]\d{4}(?![\d-])/g,
    validate: () => true,
    extract: (m) => digitsOf(m[0]).replace(/^1(?=\d{10}$)/, ''),
    mask: (v) => digitsOf(v).slice(0, 3) + '-***-**' + digitsOf(v).slice(-2),
  },
];

module.exports = { CCPA_PATTERNS, validateAba, validSsnParts, validItinGroup };
