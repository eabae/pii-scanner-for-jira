/**
 * APPI (個人情報の保護に関する法律, 일본 개인정보보호법) 팩 — 일본 개인 식별번호
 * 마이넘버(개인번호), 법인번호(기본 꺼짐), 재류카드번호, 여권, 운전면허, 기초연금번호, 건강보험, 전화번호
 *
 * 체크섬이 공개된 번호(마이넘버·법인번호)는 체크섬으로, 공식 검증 방식이 공개되지 않았거나 숫자만으로
 * 다른 번호와 구분되지 않는 번호는 문맥 키워드(일본어·영어)로 확인한다(결정 4·24).
 * 전각 숫자·영문·대시는 엔진이 먼저 반각으로 바꾼다(src/engine/normalize.js) — 여기 정규식은 반각만 본다.
 * 일본어는 띄어쓰기가 없으므로 정규식은 \b 대신 숫자·영문 기준 앞뒤 검사((?<!…)·(?!…))를 쓴다.
 *
 * 모든 예시 값은 가짜다.
 */
const { hasContext, keep, digitsOf } = require('./helpers');

// ─── 검증 함수 ───

/**
 * 마이넘버(個人番号) 검사용 숫자 — 12자리 중 마지막 1자리.
 * 출처: 「行政手続における特定の個人を識別するための番号の利用等に関する法律の規定による通知カード及び
 *       個人番号カード並びに情報提供ネットワークシステムによる特定個人情報の提供等に関する省令」
 *       (平成26年総務省令第85号) 第5条.
 *   検査用数字 = 11 − (Σ_{n=1..11} Pn × Qn を 11 で除した余り)  ※余りが 1 以下なら 0
 *   Pn: 最下位の桁(検査用数字を除く)を 1 桁目とした n 桁目の数字
 *   Qn: 1≦n≦6 のとき n+1, 7≦n≦11 のとき n−5
 */
function myNumberCheckDigit(body11) {
  const d = String(body11);
  if (!/^\d{11}$/.test(d)) return -1;
  let sum = 0;
  for (let n = 1; n <= 11; n++) {
    const p = Number(d[11 - n]);
    const q = n <= 6 ? n + 1 : n - 5;
    sum += p * q;
  }
  const r = sum % 11;
  return r <= 1 ? 0 : 11 - r;
}

function validateMyNumber(raw) {
  const d = digitsOf(raw);
  return d.length === 12 && myNumberCheckDigit(d.slice(0, 11)) === Number(d[11]);
}

/**
 * 법인번호(法人番号) 검사용 숫자 — 13자리 중 첫 1자리.
 * 출처: 国税庁 法人番号公表サイト「検査用数字（チェックデジット）の計算方法」
 *       https://www.houjin-bangou.nta.go.jp/documents/checkdigit.pdf
 *       (法人番号の指定等に関する省令(平成26年財務省令第70号) 第2条)
 *   検査用数字 = 9 − (Σ_{n=1..12} Pn × Qn を 9 で除した余り)
 *   Pn: 基礎番号(12桁)の最下位の桁を 1 桁目とした n 桁目の数字
 *   Qn: n が奇数のとき 1, 偶数のとき 2
 *   例(国税庁): 基礎番号 700110005901 → 検査用数字 8 → 法人番号 8700110005901
 */
function corporateNumberCheckDigit(base12) {
  const d = String(base12);
  if (!/^\d{12}$/.test(d)) return -1;
  let sum = 0;
  for (let n = 1; n <= 12; n++) sum += Number(d[12 - n]) * (n % 2 === 1 ? 1 : 2);
  return 9 - (sum % 9);
}

function validateCorporateNumber(raw) {
  const d = digitsOf(raw);
  return d.length === 13 && corporateNumberCheckDigit(d.slice(1)) === Number(d[0]);
}

/**
 * 일본 전화번호 — 총무성 전기통신번호계획(電気通信番号計画), 「電気通信番号」
 *   https://www.soumu.go.jp/main_sosiki/joho_tsusin/top/tel_number/
 *   https://www.soumu.go.jp/main_sosiki/joho_tsusin/top/tel_number/060keitai.html (060 추가, C≠0)
 * - 휴대전화 060/070/080/090, IP 전화 050: 0 포함 11자리
 * - 고정전화: 0 + 시외국번 + 시내국번 + 가입자번호 = 0 포함 10자리. 한 자리 시외국번은 03(도쿄)·06(오사카)뿐
 * - 0120·0800(무료), 0570(내비다이얼), 0990, 0180 등은 사업자 서비스 번호라 개인정보로 보지 않는다
 * - 국제 형식 +81: 앞 0을 빼고 쓴다(+81 90-1234-5678, +81-3-1234-5678, +81 (0)3 …)
 */
const SERVICE_PREFIX = /^0(?:120|800|570|990|180|170)/;
function validateJpPhone(raw) {
  const s = String(raw);
  let national;
  if (s.startsWith('+81')) {
    national = '0' + digitsOf(s.slice(3).replace(/\(0\)/, ''));
  } else {
    national = digitsOf(s);
    // 하이픈으로 나눈 고정전화는 시외국번 길이를 본다: "0X-"는 03·06만 (02-…는 한국 서울 번호)
    const area = /^(0\d{1,4})[-(]/.exec(s);
    if (area && area[1].length === 2 && !/^0[36]$/.test(area[1])) return false;
  }
  if (national[1] === '0' || SERVICE_PREFIX.test(national)) return false;
  if (/^0[5-9]0/.test(national)) return national.length === 11 && !/^0600/.test(national);
  return national.length === 10;
}

// ─── 문맥 ───

// 일본어는 띄어쓰기가 없어 문맥 범위가 좁아야 같은 줄의 다른 번호까지 끌어오지 않는다
const CTX_BEFORE = 40;
const CTX_AFTER = 12;

const MY_NUMBER_CTX = /マイナンバー|個人番号|my ?number|individual number/i;
// 주문·송장·추적 번호 등 12자리 업무 번호 (택배 송장번호도 12자리가 많다)
const BUSINESS_NUMBER_CTX = /注文|受注|発注|伝票|追跡|問い?合わ?せ番号|請求|領収|納品|管理番号|会員番号|予約番号|口座|order|invoice|tracking|shipment|receipt|booking/i;

// 12자리 숫자가 날짜·시각(yyyyMMddHHmm)으로 읽히면 마이넘버로 보지 않는다(문맥이 있으면 예외)
function looksLikeTimestamp(d12) {
  return /^(?:19|20)\d{2}(?:0[1-9]|1[0-2])(?:0[1-9]|[12]\d|3[01])(?:[01]\d|2[0-3])[0-5]\d$/.test(d12);
}

/** 매치에서 가장 가까운 키워드까지의 글자 수 (범위 안에 없으면 Infinity) */
function contextDistance(m, keywordRegex, before = CTX_BEFORE, after = CTX_AFTER) {
  const text = m.input || '';
  const re = new RegExp(keywordRegex.source, keywordRegex.flags.includes('g') ? keywordRegex.flags : keywordRegex.flags + 'g');
  const start = Math.max(0, m.index - before);
  const end = Math.min(text.length, m.index + m[0].length + after);
  let best = Infinity;
  for (const k of text.slice(start, m.index).matchAll(re)) best = Math.min(best, m.index - (start + k.index + k[0].length));
  for (const k of text.slice(m.index + m[0].length, end).matchAll(re)) best = Math.min(best, k.index);
  return best;
}

// 마이넘버 문맥과 업무 번호 문맥이 둘 다 있으면 더 가까운 쪽을 따른다
// (예: "個人番号…\n注文番号：123456789018"의 주문번호는 마이넘버가 아니다)
function myNumberValidate(m) {
  if (!validateMyNumber(m[0])) return false;
  const pos = contextDistance(m, MY_NUMBER_CTX);
  const neg = contextDistance(m, BUSINESS_NUMBER_CTX);
  if (pos !== Infinity || neg !== Infinity) return pos <= neg;
  return !looksLikeTimestamp(digitsOf(m[0]));
}

// 숫자·영문 뒤/앞에 붙어 있지 않은 경계 (CJK 문자 옆은 경계로 본다)
const NB = '(?<![0-9A-Za-z-])';
const NA = '(?![0-9A-Za-z-])';

// ─── 패턴 ───

const APPI_PATTERNS = [
  {
    id: 'jp-my-number',
    name: '마이넘버 (일본 개인번호)',
    nameEn: 'My Number (JP Individual Number)',
    severity: 'high',
    // 12자리, 4-4-4로 띄우거나 하이픈으로 나눈 형식도 받는다(구분자는 한 가지로 통일)
    regex: new RegExp(`${NB}\\d{4}([- ]?)\\d{4}\\1\\d{4}${NA}`, 'g'),
    // 12자리 무구분은 한국 운전면허번호(지역코드만 검사)와 같은 구간을 잡는다 → 체크섬이 맞으면 이쪽만 (결정 21)
    overrides: ['kr-driver-license'],
    validate: myNumberValidate,
    extract: (m) => digitsOf(m[0]),
    mask: (v) => '****-****-**' + digitsOf(v).slice(-2),
  },
  {
    id: 'jp-corporate-number',
    name: '일본 법인번호',
    nameEn: 'Corporate Number (JP)',
    severity: 'low',
    // 법인에 공개적으로 부여되는 번호(国税庁 법인번호 공표 사이트에서 누구나 검색)로 개인정보가 아니다.
    // 팩을 켜도 이 패턴은 꺼져 있고, 관리자가 패턴 설정에서 켤 때만 찾는다.
    defaultOff: true,
    regex: new RegExp(`${NB}[1-9]\\d{12}${NA}`, 'g'),
    validate: (m) => validateCorporateNumber(m[0]),
    extract: (m) => m[0],
    mask: (v) => keep(v, 1, 4),
  },
  {
    id: 'jp-residence-card',
    name: '일본 재류카드번호',
    nameEn: 'Residence Card Number (JP)',
    severity: 'high',
    // 영문 2 + 숫자 8 + 영문 2 (12자리 영숫자, 카드 오른쪽 위).
    // 출처: 出入国在留管理庁「在留カード等読取アプリケーション」·「在留カード等番号失効情報照会」(在留カード番号 = 12桁の英数字)
    //   https://www.moj.go.jp/isa/applications/procedures/rcc-support.html
    //   영문2·숫자8·영문2 배열: Microsoft Purview "Japan residence card number" 정의
    //   https://learn.microsoft.com/purview/sit-defn-japan-residence-card-number
    // 공개된 검증 숫자 계산식이 없어 형식만 본다(형식 자체가 드물어 문맥 없이 탐지).
    regex: new RegExp(`${NB}[A-Z]{2}\\d{8}[A-Z]{2}${NA}`, 'g'),
    validate: () => true,
    extract: (m) => m[0],
    mask: (v) => keep(v, 2),
  },
  {
    id: 'jp-passport',
    name: '일본 여권번호',
    nameEn: 'Passport Number (JP)',
    severity: 'high',
    // 영문 2 + 숫자 7 (예: TK1234567). 출처: 外務省 旅券番号の表記(英字2桁+数字7桁)
    //   https://www.mofa.go.jp/mofaj/ca/pss/page24_000652.html
    // 다른 관리번호와 구분되지 않으므로 문맥(旅券, パスポート, passport)이 있을 때만
    regex: new RegExp(`${NB}[A-Z]{2}\\d{7}${NA}`, 'g'),
    validate: (m) => hasContext(m, /旅券|パスポート|passport/i, CTX_BEFORE, CTX_AFTER),
    extract: (m) => m[0],
    mask: (v) => keep(v, 2, 1),
  },
  {
    id: 'jp-driver-license',
    name: '일본 운전면허번호',
    nameEn: "Driver's License Number (JP)",
    severity: 'high',
    // 12자리: 1–2 처음 면허를 받은 공안위원회, 3–4 취득 연도 끝 두 자리, 5–10 일련번호, 11 검사 숫자, 12 재교부 횟수.
    // 11번째 자리가 검사 숫자라는 것은 알려져 있으나 경찰청(警察庁)이 계산식을 공식 공개하지 않았다 →
    // 체크섬은 검사하지 않고 문맥(運転免許, 免許証, driver's license)이 있을 때만 탐지한다.
    regex: new RegExp(`${NB}\\d{12}${NA}`, 'g'),
    // 문맥이 있는 12자리는 체크섬이 우연히 맞아도 마이넘버가 아니라 이쪽으로 센다 (결정 21)
    overrides: ['jp-my-number', 'kr-driver-license'],
    validate: (m) => hasContext(m, /運転免許|免許証|driver'?s?\s*licen[cs]e/i, CTX_BEFORE, CTX_AFTER),
    extract: (m) => m[0],
    mask: (v) => keep(v, 2, 1),
  },
  {
    id: 'jp-pension',
    name: '일본 기초연금번호',
    nameEn: 'Basic Pension Number (JP)',
    severity: 'high',
    // 10자리 = 4자리 기호 + 6자리 번호 (####-######).
    // 출처: 日本年金機構「基礎年金番号を確認する方法」 (基礎年金番号は 4桁の記号と 6桁の番号の 10桁)
    //   https://www.nenkin.go.jp/faq/seidozenpan/kisoban/kisonenkinbango/kakuninhoho.html
    // 검사 숫자 없음 → 문맥(年金, 基礎年金, pension)이 있을 때만
    regex: new RegExp(`${NB}\\d{4}[- ]?\\d{6}${NA}`, 'g'),
    // 10자리 무구분은 한국 사업자등록번호·건강보험번호, 일본 건강보험 패턴과 같은 구간을 잡는다 → 연금 문맥이면 이쪽만
    overrides: ['kr-health-insurance', 'kr-brn', 'jp-health-insurance'],
    validate: (m) => hasContext(m, /年金|pension/i, CTX_BEFORE, CTX_AFTER),
    extract: (m) => digitsOf(m[0]),
    mask: (v) => '****-****' + digitsOf(v).slice(-2),
  },
  {
    id: 'jp-health-insurance',
    name: '일본 건강보험 피보험자번호',
    nameEn: 'Health Insurance Number (JP)',
    severity: 'medium',
    // 保険者番号(6자리 국민건강보험·8자리 직장보험)와 被保険者 記号・番号(길이가 보험자마다 다름).
    // 被保険者 記号・番号는 보험자마다 형식이 달라(健康保険法施行規則 등) 공통 형식·공개 검사 숫자가 없다 →
    // 문맥(被保険者, 保険証, 保険者番号)이 바로 앞에 있을 때만, 날짜·금액(年·月·日·円 …)은 뺀다.
    regex: new RegExp(`${NB}(?:\\d{4,8}|\\d{1,8}[-・]\\d{1,8})(?![0-9A-Za-z-]|[年月日円件歳時分/:.])`, 'g'),
    validate: (m) => hasContext(m, /被保険者|保険証|保険者番号|health insurance/i, 25, 0),
    extract: (m) => m[0],
    mask: (v) => keep(v, 1, 1),
  },
  {
    id: 'jp-phone',
    name: '일본 전화번호',
    nameEn: 'Phone Number (JP)',
    severity: 'low',
    regex: new RegExp(`(?<![0-9A-Za-z+-])(?:${[
      '0[5-9]0([- ]?)\\d{4}\\1\\d{4}',                  // 휴대전화·IP 전화 (11자리)
      '0\\d{1,4}-\\d{1,4}-\\d{4}',                         // 고정전화 하이픈 (자릿수는 validate)
      '0\\d{1,4}\\(\\d{1,4}\\)\\d{4}',                     // 03(1234)5678
      '\\+81[- ]?(?:\\(0\\)[- ]?)?\\d{1,4}[- ]?\\d{1,4}[- ]?\\d{4}', // +81
    ].join('|')})${NA}`, 'g'),
    validate: (m) => validateJpPhone(m[0]),
    extract: (m) => m[0].startsWith('+81') ? '0' + digitsOf(m[0].slice(3).replace(/\(0\)/, '')) : digitsOf(m[0]),
    mask: (v) => digitsOf(v).slice(0, 3) + '-****-**' + digitsOf(v).slice(-2),
  },
];

module.exports = {
  APPI_PATTERNS,
  myNumberCheckDigit, validateMyNumber, corporateNumberCheckDigit, validateCorporateNumber, validateJpPhone,
  looksLikeTimestamp,
};
