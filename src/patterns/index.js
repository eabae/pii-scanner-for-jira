/**
 * 정책 파일 — 국가 팩 플러그인 구조
 * 활성화된 국가 팩의 패턴을 로드하고 통합
 */
const { PIPA_PATTERNS } = require('./pipa');
const { COMMON_PATTERNS } = require('./common');
const { GDPR_PATTERNS } = require('./gdpr');
const { CCPA_PATTERNS } = require('./ccpa');
const { APPI_PATTERNS } = require('./appi');

// 국가 팩 레지스트리
const COUNTRY_PACKS = {
  'kr-pipa': {
    id: 'kr-pipa',
    name: 'PIPA (한국)',
    nameEn: 'PIPA (South Korea)',
    patterns: PIPA_PATTERNS,
  },
  'eu-gdpr': {
    id: 'eu-gdpr',
    name: 'GDPR (EU·영국)',
    nameEn: 'GDPR (European Union)',
    patterns: GDPR_PATTERNS,
  },
  'us-ccpa': {
    id: 'us-ccpa',
    name: 'CCPA (미국)',
    nameEn: 'CCPA (United States)',
    patterns: CCPA_PATTERNS,
  },
  // 일본. 다른 추가 팩(GDPR·CCPA)처럼 기본 꺼짐 — 설정에서 켠다 (결정 24)
  'jp-appi': {
    id: 'jp-appi',
    name: 'APPI (일본)',
    nameEn: 'APPI (Japan)',
    patterns: APPI_PATTERNS,
  },
};

function loadPatterns(activePacks = ['kr-pipa']) {
  const patterns = [...COMMON_PATTERNS];

  for (const packId of activePacks) {
    const pack = COUNTRY_PACKS[packId];
    if (pack) {
      patterns.push(...pack.patterns);
    }
  }

  return patterns;
}

function getAvailablePacks() {
  return Object.values(COUNTRY_PACKS).map(({ id, name, nameEn, patterns }) => ({
    id,
    name,
    nameEn,
    patternCount: patterns.length,
    available: patterns.length > 0,
  }));
}

/** 설정 화면용 패턴 목록 (공통 + 각 국가 팩) */
function listPatterns() {
  const pick = (p, packId) => ({
    id: p.id, name: p.name, nameEn: p.nameEn, severity: p.severity, packId, ...(p.defaultOff ? { defaultOff: true } : {}),
  });
  const out = COMMON_PATTERNS.map((p) => pick(p, 'common'));
  for (const pack of Object.values(COUNTRY_PACKS)) {
    for (const p of pack.patterns) out.push(pick(p, pack.id));
  }
  return out;
}

/**
 * 기본으로 꺼진 패턴 (팩을 켜도 관리자가 따로 켜야 찾는다. 예: 일본 법인번호 — 개인정보가 아님)
 * 저장 모양: settings.disabledPatterns(사용자가 끈 패턴) + settings.enabledPatterns(기본 꺼짐 패턴 중 켠 것).
 * 화면·보고서·감사 로그는 계속 disabledPatterns 하나만 본다 → 읽을 때 기본 꺼짐 패턴을 합친다.
 * enabledPatterns가 없는 기존 설치는 기본 꺼짐 패턴이 꺼진 채로 읽힌다(동작 변화 없음).
 */
function defaultOffPatternIds() {
  return listPatterns().filter((p) => p.defaultOff).map((p) => p.id);
}

/** 저장된 설정 → 실제로 꺼진 패턴 목록 */
function effectiveDisabledPatterns(saved = {}) {
  const off = new Set(defaultOffPatternIds());
  const optIn = new Set(Array.isArray(saved.enabledPatterns) ? saved.enabledPatterns : []);
  const disabled = (Array.isArray(saved.disabledPatterns) ? saved.disabledPatterns : []).filter((id) => !off.has(id));
  return [...disabled, ...[...off].filter((id) => !optIn.has(id))];
}

/** 화면이 보낸 disabledPatterns(꺼진 패턴 전체) → 저장할 { disabledPatterns, enabledPatterns } */
function splitPatternToggles(disabledInput, knownIds) {
  const known = knownIds || new Set(listPatterns().map((p) => p.id));
  const disabledPatterns = [...new Set((Array.isArray(disabledInput) ? disabledInput : []).filter((id) => known.has(id)))];
  const enabledPatterns = defaultOffPatternIds().filter((id) => !disabledPatterns.includes(id));
  return { disabledPatterns, enabledPatterns };
}

module.exports = {
  loadPatterns, getAvailablePacks, listPatterns, COUNTRY_PACKS,
  defaultOffPatternIds, effectiveDisabledPatterns, splitPatternToggles,
};
