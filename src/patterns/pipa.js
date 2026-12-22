/**
 * PIPA (개인정보보호법) — 한국 PII 패턴
 * 주민등록번호, 사업자등록번호, 여권, 운전면허, 외국인등록번호, 건강보험번호
 */

// 주민등록번호 (RRN) — 체크섬 검증 포함
const RRN_REGEX = /\b(\d{2}(?:0[1-9]|1[0-2])(?:0[1-9]|[12]\d|3[01]))[- ]?([1-8]\d{6})\b/g;

function validateRRN(front, back) {
  const digits = (front + back).split('').map(Number);
  const weights = [2, 3, 4, 5, 6, 7, 8, 9, 2, 3, 4, 5];
  let sum = 0;
  for (let i = 0; i < 12; i++) {
    sum += digits[i] * weights[i];
  }
  const checkDigit = (11 - (sum % 11)) % 10;
  return checkDigit === digits[12];
}

// 사업자등록번호 (BRN) — 체크섬 검증 포함
const BRN_REGEX = /\b(\d{3})[- ]?(\d{2})[- ]?(\d{5})\b/g;

function validateBRN(digits10) {
  const d = digits10.split('').map(Number);
  if (d.length !== 10) return false;
  const weights = [1, 3, 7, 1, 3, 7, 1, 3, 5];
  let sum = 0;
  for (let i = 0; i < 9; i++) {
    sum += d[i] * weights[i];
  }
  sum += Math.floor((d[8] * 5) / 10);
  const checkDigit = (10 - (sum % 10)) % 10;
  return checkDigit === d[9];
}

// 여권번호 — M/S/R/G + 8자리
const PASSPORT_REGEX = /\b([MSRG]\d{8})\b/gi;

// 운전면허번호 — 지역코드 2자리 + 숫자 10자리 (다양한 형식)
const DRIVER_LICENSE_REGEX = /\b(\d{2})[- ]?(\d{2})[- ]?(\d{6})[- ]?(\d{2})\b/g;

function validateDriverLicense(match) {
  const regionCode = parseInt(match.slice(0, 2), 10);
  return regionCode >= 11 && regionCode <= 28;
}

// 외국인등록번호 — 주민번호와 형식 같되 뒷자리 첫 숫자가 5~8
const ALIEN_REG_REGEX = /\b(\d{2}(?:0[1-9]|1[0-2])(?:0[1-9]|[12]\d|3[01]))[- ]?([5-8]\d{6})\b/g;

// 건강보험번호 — 숫자 10자리 (지역별로 형식이 다를 수 있음)
const HEALTH_INSURANCE_REGEX = /\b\d{10}\b/g;

function mask(value, type) {
  if (!value) return '***';
  const v = String(value).replace(/[-\s]/g, '');
  switch (type) {
    case 'rrn':
    case 'alien_reg':
      // 생년월일·성별이 드러나지 않도록 앞 2자리만
      return v.slice(0, 2) + '****-*******';
    case 'brn':
      return v.slice(0, 3) + '-**-*****';
    case 'passport':
      return v[0] + '******' + v.slice(-2);
    case 'driver_license':
      return v.slice(0, 2) + '-**-******-**';
    default:
      return v.slice(0, 2) + '***';
  }
}

const PIPA_PATTERNS = [
  {
    id: 'kr-rrn',
    name: '주민등록번호',
    nameEn: 'Resident Registration Number',
    severity: 'high',
    regex: RRN_REGEX,
    validate: (match) => {
      const raw = match[0].replace(/[- ]/g, '');
      return validateRRN(raw.slice(0, 6), raw.slice(6));
    },
    extract: (match) => match[0].replace(/[- ]/g, ''),
    mask: (val) => mask(val, 'rrn'),
  },
  {
    id: 'kr-brn',
    name: '사업자등록번호',
    nameEn: 'Business Registration Number',
    severity: 'medium',
    // 하이픈 없는 10자리는 건강보험번호(숫자 10자리, 검증 없음)도 잡는다 → 체크섬이 맞으면 이쪽만 센다 (결정 21)
    overrides: ['kr-health-insurance'],
    regex: BRN_REGEX,
    validate: (match) => {
      const raw = match[0].replace(/[- ]/g, '');
      return validateBRN(raw);
    },
    extract: (match) => match[0].replace(/[- ]/g, ''),
    mask: (val) => mask(val, 'brn'),
  },
  {
    id: 'kr-passport',
    name: '여권번호',
    nameEn: 'Passport Number',
    severity: 'high',
    regex: PASSPORT_REGEX,
    validate: () => true,
    extract: (match) => match[0].toUpperCase(),
    mask: (val) => mask(val, 'passport'),
  },
  {
    id: 'kr-driver-license',
    name: '운전면허번호',
    nameEn: 'Driver License Number',
    severity: 'high',
    regex: DRIVER_LICENSE_REGEX,
    validate: (match) => {
      const raw = match[0].replace(/[- ]/g, '');
      return validateDriverLicense(raw);
    },
    extract: (match) => match[0].replace(/[- ]/g, ''),
    mask: (val) => mask(val, 'driver_license'),
  },
  {
    id: 'kr-alien-reg',
    name: '외국인등록번호',
    nameEn: 'Alien Registration Number',
    severity: 'high',
    // 형식이 주민등록번호와 같아(뒷자리 첫 숫자 5~8) 같은 숫자열을 kr-rrn도 잡는다 → 이쪽만 센다 (결정 21)
    overrides: ['kr-rrn'],
    regex: ALIEN_REG_REGEX,
    validate: (match) => {
      const raw = match[0].replace(/[- ]/g, '');
      return validateRRN(raw.slice(0, 6), raw.slice(6));
    },
    extract: (match) => match[0].replace(/[- ]/g, ''),
    mask: (val) => mask(val, 'alien_reg'),
  },
  {
    id: 'kr-health-insurance',
    name: '건강보험번호',
    nameEn: 'Health Insurance Number',
    severity: 'medium',
    regex: HEALTH_INSURANCE_REGEX,
    validate: () => true,
    extract: (match) => match[0],
    mask: (val) => String(val).slice(0, 2) + '*********',
  },
];

module.exports = { PIPA_PATTERNS, validateRRN, validateBRN, validateDriverLicense, mask };
