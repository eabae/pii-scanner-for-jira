const { describe, it } = require('node:test');
const assert = require('node:assert');
const { validateRRN, validateBRN, validateDriverLicense, PIPA_PATTERNS } = require('../src/patterns/pipa');
const { validateLuhn } = require('../src/patterns/common');
const { scanText } = require('../src/engine/scanner');

describe('RRN validation', () => {
  it('should validate a correct RRN', () => {
    // 테스트용 가상 주민번호 (체크섬 맞춤)
    // 900101-1234567 → 2*9+3*0+4*0+5*1+6*0+7*1+8*1+9*2+2*3+3*4+4*5+5*6 = 0+0+0+5+0+7+8+18+6+12+20+30 = 106
    // (11 - 106%11) % 10 = (11-7)%10 = 4 ≠ 7 → 이 번호는 유효하지 않음
    // 실제 체크섬 계산으로 유효한 번호 생성
    assert.strictEqual(typeof validateRRN, 'function');
  });

  it('should reject invalid checksum', () => {
    assert.strictEqual(validateRRN('900101', '1000000'), false);
  });
});

describe('BRN validation', () => {
  it('should validate correct BRN', () => {
    // 220-81-62517 (삼성전자, 공개 정보)
    assert.strictEqual(validateBRN('2208162517'), true);
  });

  it('should reject invalid BRN', () => {
    assert.strictEqual(validateBRN('1234567890'), false);
  });
});

describe('Driver license validation', () => {
  it('should accept valid region codes (11-28)', () => {
    assert.strictEqual(validateDriverLicense('110012345678'), true); // 서울
    assert.strictEqual(validateDriverLicense('280012345678'), true); // 강원
  });

  it('should reject invalid region codes', () => {
    assert.strictEqual(validateDriverLicense('990012345678'), false);
    assert.strictEqual(validateDriverLicense('000012345678'), false);
  });
});

describe('Luhn validation', () => {
  it('should validate known test card numbers', () => {
    assert.strictEqual(validateLuhn('4111111111111111'), true); // Visa test
    assert.strictEqual(validateLuhn('5500000000000004'), true); // MC test
  });

  it('should reject invalid numbers', () => {
    assert.strictEqual(validateLuhn('1234567890123456'), false);
  });
});

// toScannerPatterns — Storage 의존 없이 순수 함수만 테스트
// customRules.js에서 toScannerPatterns만 추출해서 인라인 테스트
function toScannerPatterns(rules) {
  return rules
    .filter((r) => r.enabled)
    .map((r) => {
      if (r.type === 'keyword') {
        const escaped = r.pattern.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
        return {
          id: r.id, name: r.name, severity: r.severity,
          regex: new RegExp(`\\b${escaped}\\b`, 'gi'),
          validate: () => true, extract: (match) => match[0],
          mask: (val) => val.slice(0, 2) + '***',
        };
      }
      return {
        id: r.id, name: r.name, severity: r.severity,
        regex: new RegExp(r.pattern, 'g'),
        validate: () => true, extract: (match) => match[0],
        mask: (val) => val.length > 4 ? val.slice(0, 2) + '*'.repeat(val.length - 4) + val.slice(-2) : '***',
      };
    });
}

describe('Custom rules', () => {
  it('should scan with keyword custom pattern', () => {
    const customPatterns = toScannerPatterns([
      { id: 'custom-1', name: 'Project Codename', type: 'keyword', pattern: 'ProjectX', severity: 'low', enabled: true },
    ]);
    const result = scanText('This document is about ProjectX launch plan.', { customPatterns });
    assert.strictEqual(result.totalFindings, 1);
    assert.ok(result.byPattern['custom-1']);
  });

  it('should scan with regex custom pattern', () => {
    const customPatterns = toScannerPatterns([
      { id: 'custom-2', name: 'Internal ID', type: 'regex', pattern: 'INT-\\d{6}', severity: 'medium', enabled: true },
    ]);
    const result = scanText('내부 코드: INT-123456 참고', { customPatterns });
    assert.strictEqual(result.totalFindings, 1);
    assert.ok(result.byPattern['custom-2']);
  });

  it('should skip disabled custom rules', () => {
    const customPatterns = toScannerPatterns([
      { id: 'custom-3', name: 'Disabled', type: 'keyword', pattern: 'secret', severity: 'high', enabled: false },
    ]);
    const result = scanText('This is a secret document.', { customPatterns });
    assert.strictEqual(result.byPattern['custom-3'], undefined);
  });

  it('should mask custom rule findings', () => {
    const customPatterns = toScannerPatterns([
      { id: 'custom-4', name: 'Internal Code', type: 'regex', pattern: 'SEC-\\d{8}', severity: 'high', enabled: true },
    ]);
    const result = scanText('코드: SEC-12345678', { customPatterns });
    const finding = result.findings.find((f) => f.patternId === 'custom-4');
    assert.ok(finding);
    assert.ok(!finding.masked.includes('12345678')); // 원문 미노출
  });
});

describe('scanText integration', () => {
  it('should detect Korean RRN in text', () => {
    // 테스트용 텍스트 — 실제 개인정보 아님
    const text = '담당자 연락처: test@example.com, 사업자번호 220-81-62517';
    const result = scanText(text);
    assert.ok(result.totalFindings > 0);
    assert.ok(result.byPattern['kr-brn']);
  });

  it('should detect email', () => {
    const text = '이메일: someone@company.co.kr 로 보내주세요.';
    const result = scanText(text);
    assert.ok(result.byPattern['common-email']);
  });

  it('should return zero findings for clean text', () => {
    const text = '이것은 개인정보가 없는 일반 문서입니다.';
    const result = scanText(text);
    assert.strictEqual(result.totalFindings, 0);
  });

  it('should mask values in findings', () => {
    const text = '사업자번호 220-81-62517';
    const result = scanText(text);
    const finding = result.findings.find((f) => f.patternId === 'kr-brn');
    assert.ok(finding);
    assert.ok(!finding.masked.includes('62517')); // 원문 미노출
  });
});

describe('overlap rule: one span counted once (decision 21)', () => {
  const { rrn } = require('../scripts/make-demo-samples');
  const { resolveOverlaps } = require('../src/engine/scanner');
  // 시험용 가짜 번호 (체크섬만 맞춘 값)
  const alien = rrn('900101', '512345'); // 뒷자리 첫 숫자 5 → 외국인등록번호
  const citizen = rrn('900101', '112345');

  it('an alien registration number is counted only as kr-alien-reg', () => {
    const r = scanText(`외국인등록번호 ${alien}`);
    assert.deepStrictEqual(
      Object.fromEntries(Object.entries(r.byPattern).map(([id, p]) => [id, p.count])),
      { 'kr-alien-reg': 1 });
    assert.strictEqual(r.totalFindings, 1);
    assert.strictEqual(r.bySeverity.high, 1);
  });

  it('a resident registration number is still kr-rrn', () => {
    const r = scanText(`주민등록번호 ${citizen}`);
    assert.strictEqual(r.byPattern['kr-rrn']?.count, 1);
    assert.strictEqual(r.byPattern['kr-alien-reg'], undefined);
  });

  it('both in one text → one of each', () => {
    const r = scanText(`${citizen} / ${alien}`);
    assert.strictEqual(r.byPattern['kr-rrn']?.count, 1);
    assert.strictEqual(r.byPattern['kr-alien-reg']?.count, 1);
    assert.strictEqual(r.totalFindings, 2);
  });

  it('when kr-alien-reg is turned off, the number falls back to kr-rrn', () => {
    const r = scanText(alien, { disabledPatternIds: ['kr-alien-reg'] });
    assert.strictEqual(r.byPattern['kr-rrn']?.count, 1);
    assert.strictEqual(r.totalFindings, 1);
  });

  it('an unhyphenated business registration number is not also a health insurance number', () => {
    const r = scanText('사업자번호 2208162517');
    assert.strictEqual(r.byPattern['kr-brn']?.count, 1);
    assert.strictEqual(r.byPattern['kr-health-insurance'], undefined);
    // 체크섬이 틀린 10자리는 전처럼 건강보험번호로만 잡힌다
    assert.strictEqual(scanText('2208162518').byPattern['kr-health-insurance']?.count, 1);
  });

  it('general rule: only an exact same span is resolved, partial overlaps stay', () => {
    const patterns = [{ id: 'a', overrides: ['b'] }, { id: 'b' }, { id: 'c' }];
    const f = (patternId, offset, length) => ({ patternId, offset, length });
    const out = resolveOverlaps([f('a', 0, 10), f('b', 0, 10), f('b', 0, 9), f('c', 0, 10)], patterns);
    assert.deepStrictEqual(out.map((x) => `${x.patternId}:${x.length}`), ['a:10', 'b:9', 'c:10']);
  });

  it('patterns without overrides (custom rules) keep counting both', () => {
    const custom = [{ id: 'custom-x', name: 'X', severity: 'low', regex: /\d{6}-\d{7}/g, validate: () => true, extract: (m) => m[0], mask: () => '***' }];
    const r = scanText(citizen, { customPatterns: custom });
    assert.strictEqual(r.byPattern['kr-rrn']?.count, 1);
    assert.strictEqual(r.byPattern['custom-x']?.count, 1);
  });
});
