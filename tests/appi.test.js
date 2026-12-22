const { describe, it } = require('node:test');
const assert = require('node:assert');
const {
  APPI_PATTERNS, myNumberCheckDigit, validateMyNumber, corporateNumberCheckDigit, validateCorporateNumber, validateJpPhone,
} = require('../src/patterns/appi');
const { normalizeText } = require('../src/engine/normalize');
const { scanText } = require('../src/engine/scanner');
const {
  COUNTRY_PACKS, listPatterns, getAvailablePacks, defaultOffPatternIds, effectiveDisabledPatterns, splitPatternToggles,
} = require('../src/patterns');

// 모든 값은 시험용 가짜 값 (체크섬만 맞춘 값)
const JP = ['jp-appi'];
const counts = (text, opts = {}) => Object.fromEntries(
  Object.entries(scanText(text, { activePacks: JP, ...opts }).byPattern).map(([id, p]) => [id, p.count]));
const myNumber = (body11) => body11 + myNumberCheckDigit(body11);
const corp = (base12) => corporateNumberCheckDigit(base12) + base12;
const fullWidth = (s) => s.replace(/[0-9A-Za-z]/g, (c) => String.fromCharCode(c.charCodeAt(0) + 0xfee0)).replace(/-/g, '－');
const MN = myNumber('12345678901'); // 123456789018
const MN_BAD = MN.slice(0, 11) + ((Number(MN[11]) + 1) % 10);

describe('APPI: My Number check digit (総務省令第85号 第5条)', () => {
  it('computes the official mod-11 weighted check digit', () => {
    assert.strictEqual(MN, '123456789018');
    assert.strictEqual(validateMyNumber('123456789018'), true);
    assert.strictEqual(validateMyNumber('1234 5678 9018'), true);
    assert.strictEqual(validateMyNumber('1234-5678-9018'), true);
  });
  it('remainder 0 or 1 gives check digit 0', () => {
    // 모든 11자리에서 결과는 0–9 사이이고, 나머지가 0·1이면 0
    for (const body of ['00000000000', '10000000000', '00000000001', '99999999999']) {
      const c = myNumberCheckDigit(body);
      assert.ok(c >= 0 && c <= 9, `${body} → ${c}`);
    }
    assert.strictEqual(myNumberCheckDigit('00000000000'), 0); // 합 0 → 나머지 0
  });
  it('rejects a wrong check digit or wrong length', () => {
    assert.strictEqual(validateMyNumber(MN_BAD), false);
    assert.strictEqual(validateMyNumber('12345678901'), false);
  });
});

describe('APPI: Corporate Number check digit (国税庁)', () => {
  it('matches the NTA worked example 8700110005901', () => {
    assert.strictEqual(corporateNumberCheckDigit('700110005901'), 8);
    assert.strictEqual(validateCorporateNumber('8700110005901'), true);
  });
  it('rejects a wrong leading check digit', () => {
    assert.strictEqual(validateCorporateNumber('7700110005901'), false);
  });
});

describe('APPI: full-width normalization (shared engine path)', () => {
  it('maps full-width digits, letters, hyphens and dashes to half-width', () => {
    assert.strictEqual(normalizeText('０９０－１２３４－５６７８'), '090-1234-5678');
    assert.strictEqual(normalizeText('ＡＢ１２３４５６７８ＣＤ'), 'AB12345678CD');
    assert.strictEqual(normalizeText('090ー1234ｰ5678'), '090-1234-5678');
    assert.strictEqual(normalizeText('1234‐5678−9018'), '1234-5678-9018');
    assert.strictEqual(normalizeText('番号　１２'), '番号 12');
  });
  it('keeps the length (offsets stay the original ones)', () => {
    const s = 'メモ：個人番号は' + fullWidth('1234-5678-9018') + 'です';
    assert.strictEqual(normalizeText(s).length, s.length);
    const f = scanText(s, { activePacks: JP }).findings[0];
    assert.strictEqual(f.offset, s.indexOf('１'));
    assert.strictEqual(f.length, 14);
  });
  it('leaves katakana long vowel marks and English dashes between words alone', () => {
    assert.strictEqual(normalizeText('パスポート'), 'パスポート');
    assert.strictEqual(normalizeText('SSN—123-45-6789'), 'SSN—123-45-6789');
    assert.strictEqual(normalizeText('plain text'), 'plain text');
  });
  it('detects full-width values in every pack (APPI, PIPA, common)', () => {
    assert.deepStrictEqual(counts('個人番号：' + fullWidth(MN)), { 'jp-my-number': 1 });
    assert.deepStrictEqual(counts('在留カード ' + fullWidth('AB12345678CD')), { 'jp-residence-card': 1 });
    assert.deepStrictEqual(counts('携帯 ' + fullWidth('090-1234-5678')), { 'jp-phone': 1 });
    assert.deepStrictEqual(counts('携帯 ０９０ー１２３４ー５６７８'), { 'jp-phone': 1 });
    // 다른 팩도 같은 정리를 받는다
    const kr = scanText('사업자번호 ' + fullWidth('220-81-62517'), { activePacks: ['kr-pipa'] });
    assert.strictEqual(kr.byPattern['kr-brn']?.count, 1);
    const mail = scanText('ｔｅｓｔ＠ｅｘａｍｐｌｅ．ｃｏｍ', { activePacks: ['kr-pipa'] });
    assert.strictEqual(mail.byPattern['common-email']?.count, 1);
  });
  it('masked values contain no original digits beyond what the mask keeps', () => {
    const f = scanText('マイナンバー ' + fullWidth(MN), { activePacks: JP }).findings[0];
    assert.strictEqual(f.masked, '****-****-**18');
  });
});

describe('APPI: My Number in text', () => {
  it('with and without separators, with CJK text glued on (no spaces)', () => {
    assert.deepStrictEqual(counts(`個人番号${MN}です`), { 'jp-my-number': 1 });
    assert.deepStrictEqual(counts('マイナンバー: 1234 5678 9018'), { 'jp-my-number': 1 });
    assert.deepStrictEqual(counts('my number 1234-5678-9018'), { 'jp-my-number': 1 });
    assert.deepStrictEqual(counts(`社員メモ ${MN}`), { 'jp-my-number': 1 });
  });
  it('a wrong check digit or mixed separators are not My Number', () => {
    assert.deepStrictEqual(counts(`個人番号 ${MN_BAD}`), {});
    assert.deepStrictEqual(counts('個人番号 1234-5678 9018'), {});
  });
  it('no false positives on order / tracking numbers and timestamps', () => {
    assert.deepStrictEqual(counts(`注文番号：${MN}`), {});
    assert.deepStrictEqual(counts(`Order #${MN} shipped`), {});
    assert.deepStrictEqual(counts(`お問い合わせ番号 ${MN}`), {});
    // 202612081230 (yyyyMMddHHmm) — 체크섬이 맞는 시각을 골라 시험
    const ts = ['202612081230', '202501010000', '202403151745', '201912312359'];
    const hit = ts.find((t) => validateMyNumber(t));
    if (hit) assert.deepStrictEqual(counts(`更新 ${hit}`), {});
    assert.deepStrictEqual(counts('日付 2026-12-08 / 2026/12/08 / 20261208'), {});
  });
  it('when both kinds of context are near, the nearest one decides', () => {
    assert.deepStrictEqual(counts(`個人番号の欄は空欄\n注文番号：${MN}`), {});
    assert.deepStrictEqual(counts(`注文番号 A-1 / 個人番号：${MN}`), { 'jp-my-number': 1 });
  });
});

describe('APPI: Corporate Number is off by default', () => {
  const c = corp('700110005901');
  it('is not found unless opted in', () => {
    assert.deepStrictEqual(counts(`法人番号 ${c}`), {});
    assert.deepStrictEqual(counts(`法人番号 ${c}`, { optInPatternIds: ['jp-corporate-number'] }), { 'jp-corporate-number': 1 });
  });
  it('rejects a wrong check digit when opted in', () => {
    assert.deepStrictEqual(counts('法人番号 7700110005901', { optInPatternIds: ['jp-corporate-number'] }), {});
  });
  it('is low severity and marked defaultOff in the settings list', () => {
    const p = listPatterns().find((x) => x.id === 'jp-corporate-number');
    assert.strictEqual(p.severity, 'low');
    assert.strictEqual(p.defaultOff, true);
    assert.deepStrictEqual(defaultOffPatternIds(), ['jp-corporate-number']);
  });
});

describe('APPI: settings toggles for default-off patterns', () => {
  it('existing installs (no enabledPatterns) read the corporate number as off', () => {
    assert.deepStrictEqual(effectiveDisabledPatterns({ disabledPatterns: ['kr-rrn'] }), ['kr-rrn', 'jp-corporate-number']);
    assert.deepStrictEqual(effectiveDisabledPatterns({}), ['jp-corporate-number']);
  });
  it('turning it on in the UI (removing it from disabledPatterns) stores an opt-in', () => {
    const known = new Set(listPatterns().map((p) => p.id));
    assert.deepStrictEqual(splitPatternToggles(['kr-rrn'], known), { disabledPatterns: ['kr-rrn'], enabledPatterns: ['jp-corporate-number'] });
    const off = splitPatternToggles(['kr-rrn', 'jp-corporate-number', 'nope'], known);
    assert.deepStrictEqual(off, { disabledPatterns: ['kr-rrn', 'jp-corporate-number'], enabledPatterns: [] });
    // 저장 → 읽기 왕복
    assert.deepStrictEqual(effectiveDisabledPatterns({ disabledPatterns: ['kr-rrn'], enabledPatterns: ['jp-corporate-number'] }), ['kr-rrn']);
    assert.deepStrictEqual(effectiveDisabledPatterns(off), ['kr-rrn', 'jp-corporate-number']);
  });
});

describe('APPI: residence card', () => {
  it('2 letters + 8 digits + 2 letters', () => {
    assert.deepStrictEqual(counts('在留カード番号：AB12345678CD'), { 'jp-residence-card': 1 });
    assert.deepStrictEqual(counts('AB12345678CD'), { 'jp-residence-card': 1 });
    assert.deepStrictEqual(counts('AB1234567CD / AB123456789CD / ab12345678cd / XAB12345678CD'), {});
  });
});

describe('APPI: context-only patterns', () => {
  it('passport needs 旅券 / パスポート / passport nearby', () => {
    assert.deepStrictEqual(counts('パスポート番号：TK1234567'), { 'jp-passport': 1 });
    assert.deepStrictEqual(counts('旅券番号TK1234567'), { 'jp-passport': 1 });
    assert.deepStrictEqual(counts('Passport No. TK1234567'), { 'jp-passport': 1 });
    assert.deepStrictEqual(counts('製品コード TK1234567'), {});
  });
  it("driver's license needs 運転免許 / 免許証 and wins over My Number on the same digits", () => {
    assert.deepStrictEqual(counts('運転免許証番号 301234567890'), { 'jp-driver-license': 1 });
    assert.deepStrictEqual(counts(`免許証の番号は${MN}`), { 'jp-driver-license': 1 });
    assert.deepStrictEqual(counts('管理コード 301234567890'), {});
  });
  it('basic pension number needs 年金 / 基礎年金', () => {
    assert.deepStrictEqual(counts('基礎年金番号：1234-567890'), { 'jp-pension': 1 });
    assert.deepStrictEqual(counts('年金番号 1234567890'), { 'jp-pension': 1 });
    assert.deepStrictEqual(counts('部品番号 1234-567890'), {});
  });
  it('health insurance needs 被保険者 / 保険証 / 保険者番号 right before it, dates excluded', () => {
    assert.deepStrictEqual(counts('保険者番号 06123456'), { 'jp-health-insurance': 1 });
    assert.deepStrictEqual(counts('被保険者記号・番号 12-345'), { 'jp-health-insurance': 1 });
    assert.deepStrictEqual(counts('保険証の有効期限 2026年3月31日'), {});
    assert.deepStrictEqual(counts('保険証 2026-12-08'), {});
    assert.deepStrictEqual(counts('在庫番号 06123456'), {});
  });
  it('context words far away (outside the window) do not count', () => {
    const filler = 'あ'.repeat(60);
    assert.deepStrictEqual(counts(`パスポート${filler}TK1234567`), {});
  });
});

describe('APPI: Japanese phone numbers', () => {
  it('mobile, IP, landline and +81 forms', () => {
    for (const t of ['090-1234-5678', '08012345678', '080 1234 5678', '060-1234-5678', '050-1234-5678', '03-1234-5678', '06-1234-5678',
      '045-123-4567', '0123-45-6789', '01234-5-6789', '03(1234)5678', '+81 90-1234-5678', '+81-3-1234-5678', '+81 (0)3 1234 5678']) {
      assert.deepStrictEqual(counts(`連絡先：${t}`), { 'jp-phone': 1 }, t);
    }
  });
  it('rejects wrong lengths, service numbers and Korean-only shapes', () => {
    assert.strictEqual(validateJpPhone('090-1234-567'), false);
    assert.strictEqual(validateJpPhone('03-1234-56789'), false);
    assert.strictEqual(validateJpPhone('0120-123-456'), false);
    assert.strictEqual(validateJpPhone('0570-123-456'), false);
    assert.strictEqual(validateJpPhone('02-1234-5678'), false); // 일본에 한 자리 시외국번 2는 없다(서울 02)
    assert.deepStrictEqual(counts('受付 0120-123-456'), {});
  });
  it('numbers shaped like both KR and JP phones stay one KR phone (decision 21)', () => {
    const r = scanText('031-123-4567 / 070-1234-5678 / 090-1234-5678', { activePacks: ['kr-pipa', 'jp-appi'] });
    assert.strictEqual(r.byPattern['common-phone-kr']?.count, 2);
    assert.strictEqual(r.byPattern['jp-phone']?.count, 1);
    assert.strictEqual(r.totalFindings, 3);
  });
  it('dates and order numbers are not phones', () => {
    assert.deepStrictEqual(counts('2026-12-08 / 注文 0000-1234-5678 / v0.12.3456'), {});
  });
});

describe('APPI: registration and defaults', () => {
  it('pack is registered as APPI (Japan) with all patterns', () => {
    assert.strictEqual(COUNTRY_PACKS['jp-appi'].nameEn, 'APPI (Japan)');
    const pack = getAvailablePacks().find((p) => p.id === 'jp-appi');
    assert.strictEqual(pack.patternCount, APPI_PATTERNS.length);
    assert.deepStrictEqual(APPI_PATTERNS.map((p) => p.id), [
      'jp-my-number', 'jp-corporate-number', 'jp-residence-card', 'jp-passport', 'jp-driver-license', 'jp-pension',
      'jp-health-insurance', 'jp-phone']);
  });
  it('is off by default: the default packs do not find Japanese identifiers', () => {
    assert.strictEqual(scanText(`個人番号 ${MN} / 在留カード AB12345678CD`).byPattern['jp-my-number'], undefined);
    assert.strictEqual(scanText('在留カード AB12345678CD').totalFindings, 0);
  });
  it('a 12-digit My Number is not also counted as a Korean driver licence when both packs are on', () => {
    const body = '11' + '123456789';
    const mn = myNumber(body);
    const r = scanText(`個人番号 ${mn}`, { activePacks: ['kr-pipa', 'jp-appi'] });
    assert.deepStrictEqual(Object.keys(r.byPattern), ['jp-my-number']);
  });
  it('a hyphenated pension number is not also a JP health insurance number', () => {
    assert.deepStrictEqual(counts('被保険者の基礎年金番号 1234-567890'), { 'jp-pension': 1 });
  });
  it('severities follow the spec', () => {
    const sev = Object.fromEntries(APPI_PATTERNS.map((p) => [p.id, p.severity]));
    assert.deepStrictEqual(sev, {
      'jp-my-number': 'high', 'jp-corporate-number': 'low', 'jp-residence-card': 'high', 'jp-passport': 'high',
      'jp-driver-license': 'high', 'jp-pension': 'high', 'jp-health-insurance': 'medium', 'jp-phone': 'low',
    });
  });
});
