/**
 * 앱 알림 댓글 문구 (영어·한국어) — 순수 함수 (결정 23)
 *
 * - 댓글 언어는 관리자 설정 commentLanguage('en' | 'ko', 기본 'en')를 따른다. 화면 언어와는 따로다.
 * - 패턴 표시 이름은 패턴 ID로 찾는다(화면 i18n의 patterns.<id>와 같은 이름). 커스텀 룰 등 모르는 ID는 저장된 이름을 쓴다.
 * - 건수만 쓴다. 탐지 값·마스킹 값은 넣지 않는다(결정 1).
 */

const COMMENT_LANGUAGES = ['en', 'ko'];
const DEFAULT_COMMENT_LANGUAGE = 'en';

/** 이 앱 댓글 첫 줄 표식. 지금 언어와 이전(한국어) 댓글을 모두 알아본다. */
const APP_COMMENT_MARKERS = ['[PII detected]', '[개인정보 탐지]'];

// static/main/src/en.json·ko.json의 "patterns"와 같아야 한다 (tests/commentText.test.js가 확인)
const PATTERN_NAMES = {
  en: {
    'common-email': 'Email address',
    'common-card': 'Credit card number',
    'common-phone-kr': 'Phone number (KR)',
    'kr-rrn': 'Resident registration no. (KR)',
    'kr-brn': 'Business registration no. (KR)',
    'kr-passport': 'Passport no. (KR)',
    'kr-driver-license': "Driver's license no. (KR)",
    'kr-alien-reg': 'Alien registration no. (KR)',
    'kr-health-insurance': 'Health insurance no. (KR)',
    'eu-iban': 'IBAN',
    'de-steuer-id': 'German tax ID (Steuer-ID)',
    'fr-nir': 'French social security no. (NIR)',
    'es-dni-nie': 'Spanish ID (DNI/NIE)',
    'it-codice-fiscale': 'Italian tax code (Codice Fiscale)',
    'nl-bsn': 'Dutch citizen service no. (BSN)',
    'pl-pesel': 'Polish ID (PESEL)',
    'uk-nino': 'UK National Insurance no. (NINO)',
    'us-ssn': 'US Social Security no. (SSN)',
    'us-itin': 'US taxpayer ID (ITIN)',
    'us-mbi': 'US Medicare no. (MBI)',
    'us-passport': 'US passport no.',
    'us-driver-license': "US driver's license no.",
    'us-aba-routing': 'US bank routing no. (ABA)',
    'us-phone': 'US phone number',
    'jp-my-number': 'My Number (JP)',
    'jp-corporate-number': 'Corporate number (JP)',
    'jp-residence-card': 'Residence card no. (JP)',
    'jp-passport': 'Passport no. (JP)',
    'jp-driver-license': "Driver's license no. (JP)",
    'jp-pension': 'Basic pension no. (JP)',
    'jp-health-insurance': 'Health insurance no. (JP)',
    'jp-phone': 'Phone number (JP)',
  },
  ko: {
    'common-email': '이메일',
    'common-card': '신용카드번호',
    'common-phone-kr': '전화번호',
    'kr-rrn': '주민등록번호',
    'kr-brn': '사업자등록번호',
    'kr-passport': '여권번호',
    'kr-driver-license': '운전면허번호',
    'kr-alien-reg': '외국인등록번호',
    'kr-health-insurance': '건강보험번호',
    'eu-iban': 'IBAN 계좌번호',
    'de-steuer-id': '독일 납세자번호 (Steuer-ID)',
    'fr-nir': '프랑스 사회보장번호 (NIR)',
    'es-dni-nie': '스페인 신분증번호 (DNI/NIE)',
    'it-codice-fiscale': '이탈리아 납세자번호 (Codice Fiscale)',
    'nl-bsn': '네덜란드 시민번호 (BSN)',
    'pl-pesel': '폴란드 주민번호 (PESEL)',
    'uk-nino': '영국 국민보험번호 (NINO)',
    'us-ssn': '미국 사회보장번호 (SSN)',
    'us-itin': '미국 개인납세자번호 (ITIN)',
    'us-mbi': '미국 Medicare 번호 (MBI)',
    'us-passport': '미국 여권번호',
    'us-driver-license': '미국 운전면허번호',
    'us-aba-routing': '미국 은행 라우팅번호',
    'us-phone': '미국 전화번호',
    'jp-my-number': '마이넘버 (일본 개인번호)',
    'jp-corporate-number': '일본 법인번호',
    'jp-residence-card': '일본 재류카드번호',
    'jp-passport': '일본 여권번호',
    'jp-driver-license': '일본 운전면허번호',
    'jp-pension': '일본 기초연금번호',
    'jp-health-insurance': '일본 건강보험 피보험자번호',
    'jp-phone': '일본 전화번호',
  },
};

const STRINGS = {
  en: {
    marker: APP_COMMENT_MARKERS[0],
    attachmentHead: (file) => `Possible personal data was found in attachment \`${file}\`.`,
    textHead: 'Possible personal data was found in the issue text.',
    count: (name, n) => `${name} ${n}`,
    notShown: '(values are not shown)',
    attachmentFoot: 'Review the file and delete or replace it if needed.',
    textFoot: "Review and edit if needed. Jira's change history may keep earlier text.",
    source: { summary: 'Summary', description: 'Description', comment: 'Comment' },
    comments: (n) => `${n} comments`,
    diffLine: (file, body) => `New version of ${file} (vs. previous file with the same name): ${body}`,
    unchanged: 'no change',
    // 이슈 본문 알림 댓글(ADF 패널, 결정 29)
    panelTitle: (n) => `PII Scanner: ${n} possible personal data item${n === 1 ? '' : 's'} found`,
    columns: { location: 'Location', type: 'Type', count: 'Count', severity: 'Risk' },
    severity: { high: 'HIGH', medium: 'MEDIUM', low: 'LOW' },
    valuesNotStored: 'Detected values are not shown or stored.',
    textAction: "Remove or edit the flagged text. Jira's change history may still keep the earlier text.",
    panelHint: 'Details are in the PII Scanner panel on this issue. If a finding is a false positive, mark it as an exception there.',
    resolvedTitle: '✅ PII Scanner: personal data is no longer found',
    resolvedBody: 'The issue text was scanned again and this comment was updated.',
  },
  ko: {
    marker: APP_COMMENT_MARKERS[1],
    attachmentHead: (file) => `첨부파일 \`${file}\`에서 개인정보로 의심되는 항목이 발견되었습니다.`,
    textHead: '이슈 본문에서 개인정보로 의심되는 항목이 발견되었습니다.',
    count: (name, n) => `${name} ${n}건`,
    notShown: '(원문은 표시하지 않습니다)',
    attachmentFoot: '확인 후 필요하면 파일을 삭제하거나 교체해 주세요.',
    textFoot: '확인 후 필요하면 내용을 수정해 주세요. Jira 변경 기록에는 이전 내용이 남을 수 있습니다.',
    source: { summary: '요약', description: '설명', comment: '댓글' },
    comments: (n) => `댓글 ${n}개`,
    diffLine: (file, body) => `${file} 새 버전(같은 이름의 직전 파일 대비): ${body}`,
    unchanged: '변화 없음',
    panelTitle: (n) => `PII Scanner: 개인정보 ${n}건 발견`,
    columns: { location: '위치', type: '유형', count: '건수', severity: '위험도' },
    severity: { high: '높음', medium: '중간', low: '낮음' },
    valuesNotStored: '탐지된 값은 표시·저장하지 않습니다.',
    textAction: '해당 부분을 지우거나 고쳐 주세요. Jira 변경 이력에는 이전 내용이 남을 수 있습니다.',
    panelHint: '자세한 내용은 이 이슈의 PII Scanner 패널에서 볼 수 있습니다. 오탐이면 그곳에서 예외로 지정하세요.',
    resolvedTitle: '✅ PII Scanner: 개인정보가 더 이상 발견되지 않습니다',
    resolvedBody: '이슈 본문을 다시 검사해 이 댓글을 고쳤습니다.',
  },
};

/** 설정 값 → 댓글 언어. 없거나 모르는 값이면 영어. */
function commentLanguage(value) {
  return COMMENT_LANGUAGES.includes(value) ? value : DEFAULT_COMMENT_LANGUAGE;
}

function strings(lang) {
  return STRINGS[commentLanguage(lang)];
}

/** 패턴 ID → 언어별 표시 이름. 모르는 ID(커스텀 룰)는 저장된 이름, 그것도 없으면 ID. */
function patternName(id, fallbackName, lang) {
  const names = PATTERN_NAMES[commentLanguage(lang)];
  if (id && Object.prototype.hasOwnProperty.call(names, id)) return names[id];
  return fallbackName || String(id || '');
}

/** byPattern({ [id]: { name, count } }) → "Email address 2, Credit card number 1" (많은 순) */
function countList(byPattern, lang) {
  const s = strings(lang);
  return Object.entries(byPattern || {})
    .sort((a, b) => (b[1].count || 0) - (a[1].count || 0))
    .map(([id, p]) => s.count(patternName(id, p.name, lang), p.count))
    .join(', ');
}

/**
 * JQL piiType(이슈 집계 types)에 넣을 값 (결정 23): 기본 패턴은 언어와 무관한 패턴 ID(예: 'kr-rrn'),
 * 커스텀 룰은 관리자가 지은 룰 이름(ID는 'custom-<시각>-…'이라 검색에 쓸 수 없다).
 */
function jqlTypeValue(id, name) {
  if (id && Object.prototype.hasOwnProperty.call(PATTERN_NAMES.en, id)) return String(id);
  return String(name || id || '');
}

/** 텍스트가 이 앱 댓글 표식(영어·한국어)으로 시작하는지 */
function startsWithAppMarker(text) {
  const t = String(text || '').trimStart();
  return APP_COMMENT_MARKERS.some((m) => t.startsWith(m));
}

module.exports = {
  COMMENT_LANGUAGES,
  DEFAULT_COMMENT_LANGUAGE,
  APP_COMMENT_MARKERS,
  PATTERN_NAMES,
  commentLanguage,
  strings,
  patternName,
  countList,
  jqlTypeValue,
  startsWithAppMarker,
};
