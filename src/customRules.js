/**
 * 사용자 커스텀 룰 — Forge Storage CRUD + 스캔 엔진 통합
 * Free: 최대 3개 / Pro: 무제한 (해커톤은 Free 3개 제한)
 */
import { kvs } from '@forge/kvs';

const MAX_CUSTOM_RULES_FREE = 3;
const STORAGE_KEY = 'custom-rules';

/**
 * 저장된 커스텀 룰 전체 조회
 */
async function getCustomRules() {
  const rules = await kvs.get(STORAGE_KEY);
  return rules || [];
}

/**
 * 커스텀 룰 추가
 * @param {object} rule - { name, pattern (regex string), severity, type: 'regex'|'keyword' }
 * @returns {{ ok: boolean, error?: string, rule?: object }}
 */
async function addCustomRule(rule) {
  const rules = await getCustomRules();

  if (rules.length >= MAX_CUSTOM_RULES_FREE) {
    return { ok: false, code: 'rule_limit', params: { max: MAX_CUSTOM_RULES_FREE }, error: `Free 플랜은 최대 ${MAX_CUSTOM_RULES_FREE}개까지 추가할 수 있습니다.` };
  }

  if (!rule.name || !String(rule.name).trim()) {
    return { ok: false, code: 'rule_name_required', error: '룰 이름을 입력해 주세요.' };
  }
  if (!rule.pattern || !String(rule.pattern).trim()) {
    return { ok: false, code: 'rule_pattern_required', error: '패턴을 입력해 주세요.' };
  }
  if (String(rule.pattern).length > 200) {
    return { ok: false, code: 'rule_pattern_too_long', error: '패턴은 200자 이내로 입력해 주세요.' };
  }
  if (!['regex', 'keyword'].includes(rule.type || 'regex')) {
    return { ok: false, code: 'rule_type_invalid', error: '룰 종류가 올바르지 않습니다.' };
  }
  if (!['high', 'medium', 'low'].includes(rule.severity || 'medium')) {
    return { ok: false, code: 'rule_severity_invalid', error: '위험도가 올바르지 않습니다.' };
  }

  // regex 유효성 검사
  if (rule.type === 'regex') {
    let re;
    try {
      re = new RegExp(rule.pattern, 'g');
    } catch (e) {
      return { ok: false, code: 'rule_regex_invalid', params: { detail: e.message }, error: `정규식이 올바르지 않습니다: ${e.message}` };
    }
    if (re.test('')) {
      return { ok: false, code: 'rule_regex_empty_match', error: '빈 문자열에도 맞는 정규식은 쓸 수 없습니다 (예: a* 대신 a+).' };
    }
  }

  const newRule = {
    id: `custom-${Date.now()}-${Math.random().toString(36).slice(2, 8)}`,
    name: String(rule.name).trim().slice(0, 50),
    type: rule.type || 'regex',
    pattern: String(rule.pattern).trim(),
    severity: rule.severity || 'medium',
    enabled: true,
    createdAt: new Date().toISOString(),
  };

  rules.push(newRule);
  await kvs.set(STORAGE_KEY, rules);
  return { ok: true, rule: newRule };
}

/**
 * 커스텀 룰 삭제
 */
async function deleteCustomRule(ruleId) {
  const rules = await getCustomRules();
  const filtered = rules.filter((r) => r.id !== ruleId);

  if (filtered.length === rules.length) {
    return { ok: false, code: 'rule_not_found', error: '해당 룰을 찾을 수 없습니다.' };
  }

  await kvs.set(STORAGE_KEY, filtered);
  return { ok: true };
}

/**
 * 커스텀 룰 활성화/비활성화 토글
 */
async function toggleCustomRule(ruleId) {
  const rules = await getCustomRules();
  const rule = rules.find((r) => r.id === ruleId);

  if (!rule) {
    return { ok: false, code: 'rule_not_found', error: '해당 룰을 찾을 수 없습니다.' };
  }

  rule.enabled = !rule.enabled;
  await kvs.set(STORAGE_KEY, rules);
  return { ok: true, enabled: rule.enabled };
}

/**
 * 커스텀 룰을 스캔 엔진 패턴 형식으로 변환
 * scanner.js의 scanText()에서 내장 패턴과 함께 사용
 */
function toScannerPatterns(rules) {
  return rules
    .filter((r) => r.enabled)
    .map((r) => {
      if (r.type === 'keyword') {
        // 키워드 → 단어 경계 정규식으로 변환 (특수문자 이스케이프)
        const escaped = r.pattern.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
        return {
          id: r.id,
          name: r.name,
          severity: r.severity,
          // 영문·숫자 키워드만 단어 경계 사용. 한글은 \b가 동작하지 않고 조사가 붙으므로 부분 일치
        regex: /^[A-Za-z0-9_]+$/.test(r.pattern)
          ? new RegExp(`\\b${escaped}\\b`, 'gi')
          : new RegExp(escaped, 'gi'),
          validate: () => true,
          extract: (match) => match[0],
          mask: (val) => val.slice(0, 2) + '***',
        };
      }

      // regex 타입
      return {
        id: r.id,
        name: r.name,
        severity: r.severity,
        regex: new RegExp(r.pattern, 'g'),
        validate: () => true,
        extract: (match) => match[0],
        mask: (val) => val.length > 4 ? val.slice(0, 2) + '*'.repeat(val.length - 2) : '***',
      };
    });
}

export {
  getCustomRules,
  addCustomRule,
  deleteCustomRule,
  toggleCustomRule,
  toScannerPatterns,
  MAX_CUSTOM_RULES_FREE,
};
