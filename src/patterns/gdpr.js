/**
 * GDPR (EU·영국) 팩 — 주요 국가 개인 식별번호 + IBAN
 * 체크섬이 있는 번호는 체크섬으로 검증하고, 숫자만으로 구분이 어려운 번호는 문맥 키워드를 요구한다.
 */
const { hasContext, keep, digitsOf } = require('./helpers');

// ─── 검증 함수 ───

const IBAN_LENGTHS = {
  AT: 20, BE: 16, BG: 22, CH: 21, CY: 28, CZ: 24, DE: 22, DK: 18, EE: 20, ES: 24, FI: 18, FR: 27,
  GB: 22, GR: 27, HR: 21, HU: 28, IE: 22, IS: 26, IT: 27, LI: 21, LT: 20, LU: 20, LV: 21, MT: 31,
  NL: 18, NO: 15, PL: 28, PT: 25, RO: 24, SE: 24, SI: 19, SK: 24,
};

function validateIban(raw) {
  const iban = raw.replace(/\s/g, '').toUpperCase();
  const len = IBAN_LENGTHS[iban.slice(0, 2)];
  if (!len || iban.length !== len) return false;
  const rearranged = iban.slice(4) + iban.slice(0, 4);
  let rem = 0;
  for (const ch of rearranged) {
    const v = ch >= 'A' && ch <= 'Z' ? String(ch.charCodeAt(0) - 55) : ch;
    for (const d of v) rem = (rem * 10 + Number(d)) % 97;
  }
  return rem === 1;
}

// 독일 납세자번호(Steuer-ID): ISO 7064 MOD 11,10
function validateSteuerId(raw) {
  const d = digitsOf(raw).split('').map(Number);
  if (d.length !== 11 || d[0] === 0) return false;
  // 앞 10자리 중 정확히 한 숫자만 2~3번 나오고 나머지는 한 번씩
  const counts = {};
  d.slice(0, 10).forEach((x) => { counts[x] = (counts[x] || 0) + 1; });
  const multi = Object.values(counts).filter((c) => c > 1);
  if (multi.length !== 1 || multi[0] > 3) return false;
  let product = 10;
  for (let i = 0; i < 10; i++) {
    let sum = (d[i] + product) % 10;
    if (sum === 0) sum = 10;
    product = (sum * 2) % 11;
  }
  let check = 11 - product;
  if (check === 10) check = 0;
  return check === d[10];
}

// 프랑스 NIR(INSEE): key = 97 - (앞 13자리 mod 97), 코르시카 2A→19, 2B→18
function validateNir(raw) {
  const v = raw.replace(/\s/g, '').toUpperCase();
  if (v.length !== 15) return false;
  const body = v.slice(0, 13).replace('2A', '19').replace('2B', '18');
  if (!/^\d{13}$/.test(body)) return false;
  const key = 97 - Number(BigInt(body) % 97n);
  return key === Number(v.slice(13));
}

// 스페인 DNI / NIE: 숫자 mod 23 → 확인 문자
const DNI_LETTERS = 'TRWAGMYFPDXBNJZSQVHLCKE';
function validateDniNie(raw) {
  const v = raw.replace(/-/g, '').toUpperCase();
  const num = v.replace(/^[XYZ]/, (c) => String('XYZ'.indexOf(c)));
  const n = Number(num.slice(0, 8));
  return DNI_LETTERS[n % 23] === v.slice(-1);
}

// 이탈리아 Codice Fiscale: 홀짝 위치별 값표로 확인 문자 계산
const CF_ODD = [1, 0, 5, 7, 9, 13, 15, 17, 19, 21, 2, 4, 18, 20, 11, 3, 6, 8, 12, 14, 16, 10, 22, 25, 24, 23];
function cfIndex(ch) {
  return ch >= '0' && ch <= '9' ? ch.charCodeAt(0) - 48 : ch.charCodeAt(0) - 65;
}
function validateCodiceFiscale(raw) {
  const v = raw.toUpperCase();
  let sum = 0;
  for (let i = 0; i < 15; i++) {
    const idx = cfIndex(v[i]);
    // 1번째, 3번째...(0-based 짝수)는 홀수 위치 표 사용
    sum += i % 2 === 0 ? CF_ODD[idx] : idx;
  }
  return String.fromCharCode(65 + (sum % 26)) === v[15];
}

// 네덜란드 BSN: 11-proof
function validateBsn(raw) {
  const d = digitsOf(raw).split('').map(Number);
  if (d.length !== 9) return false;
  let sum = 0;
  for (let i = 0; i < 8; i++) sum += d[i] * (9 - i);
  sum -= d[8];
  return sum % 11 === 0 && sum !== 0;
}

// 폴란드 PESEL: 가중치 1,3,7,9 반복
function validatePesel(raw) {
  const d = digitsOf(raw).split('').map(Number);
  if (d.length !== 11) return false;
  const w = [1, 3, 7, 9, 1, 3, 7, 9, 1, 3];
  const sum = w.reduce((acc, x, i) => acc + x * d[i], 0);
  return (10 - (sum % 10)) % 10 === d[10];
}

// ─── 패턴 ───

const GDPR_PATTERNS = [
  {
    id: 'eu-iban',
    name: 'IBAN 계좌번호',
    nameEn: 'IBAN',
    severity: 'high',
    regex: /\b[A-Z]{2}\d{2}(?: ?[A-Z0-9]{4}){2,7}(?: ?[A-Z0-9]{1,3})?\b/g,
    validate: (m) => validateIban(m[0]),
    extract: (m) => m[0].replace(/\s/g, ''),
    mask: (v) => keep(v, 4, 2),
  },
  {
    id: 'de-steuer-id',
    name: '독일 납세자번호 (Steuer-ID)',
    nameEn: 'German Tax ID',
    severity: 'high',
    regex: /(?<![\d-])[1-9]\d(?: ?\d{3}){3}(?![\d-])/g,
    validate: (m) => validateSteuerId(m[0]) && hasContext(m, /steuer|idnr|identifikationsnummer|\bTIN\b|tax ?id/i),
    extract: (m) => digitsOf(m[0]),
    mask: (v) => keep(v, 2),
  },
  {
    id: 'fr-nir',
    name: '프랑스 사회보장번호 (NIR)',
    nameEn: 'French Social Security Number (NIR)',
    severity: 'high',
    regex: /(?<![\dA-Z])[12] ?\d{2} ?(?:0[1-9]|1[0-2]|[2-9]\d) ?(?:\d{2}|2[AB]) ?\d{3} ?\d{3} ?\d{2}(?![\dA-Z])/g,
    validate: (m) => validateNir(m[0]),
    extract: (m) => m[0].replace(/\s/g, ''),
    mask: (v) => keep(v, 1),
  },
  {
    id: 'es-dni-nie',
    name: '스페인 신분증번호 (DNI/NIE)',
    nameEn: 'Spanish DNI/NIE',
    severity: 'high',
    regex: /\b(?:\d{8}|[XYZ]\d{7})-?[A-Z]\b/g,
    validate: (m) => validateDniNie(m[0]),
    extract: (m) => m[0].replace(/-/g, ''),
    mask: (v) => keep(v, 1, 1),
  },
  {
    id: 'it-codice-fiscale',
    name: '이탈리아 납세자번호 (Codice Fiscale)',
    nameEn: 'Italian Codice Fiscale',
    severity: 'high',
    regex: /\b[A-Z]{6}\d{2}[A-EHLMPR-T]\d{2}[A-Z]\d{3}[A-Z]\b/g,
    validate: (m) => validateCodiceFiscale(m[0]),
    extract: (m) => m[0],
    mask: (v) => keep(v, 3),
  },
  {
    id: 'nl-bsn',
    name: '네덜란드 시민번호 (BSN)',
    nameEn: 'Dutch BSN',
    severity: 'high',
    regex: /(?<![\d-])\d{4}\.?\d{2}\.?\d{3}(?![\d-])/g,
    validate: (m) => validateBsn(m[0]) && hasContext(m, /\bBSN\b|burgerservicenummer|sofi-?nummer/i),
    extract: (m) => digitsOf(m[0]),
    mask: (v) => keep(v, 2),
  },
  {
    id: 'pl-pesel',
    name: '폴란드 주민번호 (PESEL)',
    nameEn: 'Polish PESEL',
    severity: 'high',
    regex: /(?<![\d-])\d{11}(?![\d-])/g,
    validate: (m) => validatePesel(m[0]) && hasContext(m, /PESEL/i),
    extract: (m) => m[0],
    mask: (v) => keep(v, 2),
  },
  {
    id: 'uk-nino',
    name: '영국 국민보험번호 (NINO)',
    nameEn: 'UK National Insurance Number',
    severity: 'high',
    regex: /\b(?!BG|GB|NK|KN|TN|NT|ZZ)[A-CEGHJ-PR-TW-Z][A-CEGHJ-NPR-TW-Z] ?\d{2} ?\d{2} ?\d{2} ?[A-D]\b/g,
    validate: () => true,
    extract: (m) => m[0].replace(/\s/g, ''),
    mask: (v) => keep(v, 2),
  },
];

module.exports = {
  GDPR_PATTERNS,
  validateIban, validateSteuerId, validateNir, validateDniNie, validateCodiceFiscale, validateBsn, validatePesel,
};
