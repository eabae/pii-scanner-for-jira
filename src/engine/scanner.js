/**
 * PII 스캔 엔진 — 텍스트에서 패턴 매칭 + 검증
 */
const { loadPatterns } = require('../patterns');
const { strings, countList } = require('../commentText');
const { normalizeText } = require('./normalize');

/**
 * @param {string} text
 * @param {object} options
 *   optInPatternIds: 기본 꺼짐 패턴(defaultOff, 예: jp-corporate-number) 중 켤 것 = settings.enabledPatterns
 */
function scanText(input, options = {}) {
  const { activePacks = ['kr-pipa'], enabledPatternIds = null, disabledPatternIds = [], optInPatternIds = [], customPatterns = [] } = options;
  const disabled = new Set(disabledPatternIds);
  const optIn = new Set(optInPatternIds || []);
  // 전각 숫자·영문·대시 → 반각 (글자 수 유지 → offset은 원문 기준 그대로, 결정 24)
  const text = normalizeText(input);
  const patterns = [...loadPatterns(activePacks), ...customPatterns];
  const findings = [];

  for (const pattern of patterns) {
    if (enabledPatternIds && !enabledPatternIds.includes(pattern.id)) continue;
    if (disabled.has(pattern.id)) continue;
    if (pattern.defaultOff && !optIn.has(pattern.id)) continue;

    // regex를 복제해 lastIndex 리셋
    // g 플래그가 없으면 exec가 같은 위치를 반복하므로 강제한다
    const flags = pattern.regex.flags.includes('g') ? pattern.regex.flags : pattern.regex.flags + 'g';
    const regex = new RegExp(pattern.regex.source, flags);
    let match;

    while ((match = regex.exec(text)) !== null) {
      // 빈 문자열에 맞는 정규식(예: a*)은 lastIndex가 멈춰 무한 반복 → 한 칸 전진
      if (match[0].length === 0) { regex.lastIndex++; continue; }
      if (!pattern.validate(match)) continue;

      const rawValue = pattern.extract(match);
      findings.push({
        patternId: pattern.id,
        patternName: pattern.name,
        severity: pattern.severity,
        masked: pattern.mask(rawValue),
        offset: match.index,
        length: match[0].length,
        // 원문은 저장하지 않음 — 보안 원칙
      });
    }
  }

  // 중복 제거 + 같은 위치를 잡은 여러 패턴 중 더 구체적인 것만 남김
  const unique = resolveOverlaps(deduplicateFindings(findings), patterns);

  return {
    totalFindings: unique.length,
    findings: unique,
    bySeverity: groupBySeverity(unique),
    byPattern: groupByPattern(unique),
  };
}

function deduplicateFindings(findings) {
  const seen = new Set();
  return findings.filter((f) => {
    const key = `${f.patternId}:${f.offset}:${f.length}`;
    if (seen.has(key)) return false;
    seen.add(key);
    return true;
  });
}

/**
 * 겹침 규칙 (결정 21): 같은 구간(offset·length가 같은 문자열)을 여러 패턴이 잡았을 때,
 * 그 구간을 잡은 다른 패턴이 `overrides`에 이 패턴을 적어 두었으면 이 탐지는 뺀다.
 * 예: 외국인등록번호(kr-alien-reg)는 주민등록번호(kr-rrn)를 overrides → 한 건만 센다.
 * - 구간이 조금이라도 다르면(부분 겹침) 둘 다 남긴다.
 * - overrides가 없는 패턴끼리(사용자 정의 룰 포함)는 지금처럼 둘 다 센다.
 */
function resolveOverlaps(findings, patterns) {
  const overrides = new Map();
  for (const p of patterns) {
    if (Array.isArray(p.overrides) && p.overrides.length) overrides.set(p.id, new Set(p.overrides));
  }
  if (!overrides.size) return findings;

  const bySpan = new Map();
  for (const f of findings) {
    const key = `${f.offset}:${f.length}`;
    if (!bySpan.has(key)) bySpan.set(key, []);
    bySpan.get(key).push(f.patternId);
  }
  return findings.filter((f) => {
    const others = bySpan.get(`${f.offset}:${f.length}`);
    return !others.some((id) => id !== f.patternId && overrides.get(id)?.has(f.patternId));
  });
}

function groupBySeverity(findings) {
  const groups = { high: 0, medium: 0, low: 0 };
  for (const f of findings) {
    groups[f.severity] = (groups[f.severity] || 0) + 1;
  }
  return groups;
}

function groupByPattern(findings) {
  const groups = {};
  for (const f of findings) {
    if (!groups[f.patternId]) {
      // 위험도는 패턴 정의 값(값이 아님). 알림 댓글 표의 위험도 열에 쓴다.
      groups[f.patternId] = { name: f.patternName, count: 0, ...(f.severity ? { severity: f.severity } : {}) };
    }
    groups[f.patternId].count++;
  }
  return groups;
}

/** 첨부파일 탐지 댓글 (유형별 건수만). lang: 설정 commentLanguage ('en' | 'ko', 기본 'en') */
function formatComment(result, fileName, lang) {
  if (result.totalFindings === 0) return null;
  const s = strings(lang);
  return [
    `${s.marker} ${s.attachmentHead(fileName)}`,
    `${countList(result.byPattern, lang)} ${s.notShown}`,
    s.attachmentFoot,
  ].join('\n');
}

module.exports = { scanText, formatComment, resolveOverlaps };
