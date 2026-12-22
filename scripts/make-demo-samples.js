#!/usr/bin/env node
/**
 * 데모·심사용 가짜 샘플 파일 생성기 (samples/demo/)
 *
 * 모든 값은 시험용 가짜 값이다. 체크섬은 아래 도우미로 계산해 붙인다.
 * 출력은 결정적이다(ZIP 날짜 고정, 난수 없음). 같은 코드로 다시 돌리면 같은 바이트가 나온다.
 *
 * 사용:
 *   node scripts/make-demo-samples.js          # samples/demo/ 다시 쓰기
 *   node scripts/make-demo-samples.js --large  # 크기 제한(5MB) 데모 파일도 만들기 (커밋 금지, .gitignore 처리됨)
 *   node scripts/make-demo-samples.js --out <dir>
 *
 * 이 워크트리에 node_modules가 없으면 NODE_PATH로 기존 설치본을 가리킨다:
 *   NODE_PATH=/path/to/pii-scanner-jira/node_modules node scripts/make-demo-samples.js
 */
const fs = require('fs');
const path = require('path');
const JSZip = require('jszip');

const FIXED_DATE = new Date(Date.UTC(2026, 0, 1, 0, 0, 0));
const BANNER_EN = 'FAKE TEST DATA - every value below is synthetic, for PII Scanner demos only.';
const BANNER_KO = '시험용 가짜 데이터 - 아래 값은 모두 데모용으로 만든 가짜 값입니다.';
const BANNER_JA = 'SAMPLE / サンプル（架空のデータ）- 以下の値はすべてデモ用に作った偽の値です。実在の人物・番号ではありません。';

// ─── 체크섬 도우미 ───

/** 주민·외국인등록번호: 앞 6자리 + 뒤 6자리 → 마지막 검증 숫자 붙여 'YYMMDD-NNNNNNC' */
function rrn(front, back6) {
  const d = (front + back6).split('').map(Number);
  const w = [2, 3, 4, 5, 6, 7, 8, 9, 2, 3, 4, 5];
  const sum = w.reduce((a, x, i) => a + x * d[i], 0);
  return `${front}-${back6}${(11 - (sum % 11)) % 10}`;
}

/** 검증 숫자를 일부러 틀리게 */
function badRrn(front, back6) {
  const ok = rrn(front, back6);
  const c = Number(ok.slice(-1));
  return ok.slice(0, -1) + ((c + 1) % 10);
}

function luhnDigit(body) {
  let sum = 0;
  let alt = true;
  for (let i = body.length - 1; i >= 0; i--) {
    let n = Number(body[i]);
    if (alt) { n *= 2; if (n > 9) n -= 9; }
    sum += n;
    alt = !alt;
  }
  return (10 - (sum % 10)) % 10;
}

/** 16자리 카드번호(4-4-4-4): 앞 15자리 + Luhn */
function card(body15, bad = false) {
  const c = (luhnDigit(body15) + (bad ? 1 : 0)) % 10;
  const s = body15 + c;
  return s.match(/.{4}/g).join('-');
}

/** 사업자등록번호: 앞 9자리 + 검증 숫자 → 'NNN-NN-NNNNN' */
function brn(body9, bad = false) {
  const d = body9.split('').map(Number);
  const w = [1, 3, 7, 1, 3, 7, 1, 3, 5];
  let sum = w.reduce((a, x, i) => a + x * d[i], 0);
  sum += Math.floor((d[8] * 5) / 10);
  const c = ((10 - (sum % 10)) % 10 + (bad ? 1 : 0)) % 10;
  const s = body9 + c;
  return `${s.slice(0, 3)}-${s.slice(3, 5)}-${s.slice(5)}`;
}

/** IBAN: 국가코드 + BBAN → 검증 숫자 계산, 4자리씩 띄어 쓰기 */
function iban(country, bban, bad = false) {
  const rearranged = bban + country + '00';
  const numeric = rearranged.replace(/[A-Z]/g, (ch) => String(ch.charCodeAt(0) - 55));
  let rem = 0;
  for (const ch of numeric) rem = (rem * 10 + Number(ch)) % 97;
  let check = 98 - rem;
  if (bad) check = check === 98 ? 2 : check + 1;
  const s = country + String(check).padStart(2, '0') + bban;
  return s.match(/.{1,4}/g).join(' ');
}

/** ABA 라우팅번호: 앞 8자리 + 검증 숫자 */
function aba(body8) {
  const d = body8.split('').map(Number);
  const partial = 3 * (d[0] + d[3] + d[6]) + 7 * (d[1] + d[4] + d[7]) + (d[2] + d[5]);
  return body8 + ((10 - (partial % 10)) % 10);
}

/**
 * 마이넘버: 앞 11자리 + 검사 숫자 (総務省令第85号 第5条). 앱의 src/patterns/appi.js와 따로 계산해 서로 확인한다.
 * 'NNNN NNNN NNNN'으로 띄어 쓴다. bad면 검사 숫자를 일부러 틀리게.
 */
function myNumber(body11, { bad = false, sep = ' ' } = {}) {
  let sum = 0;
  for (let n = 1; n <= 11; n++) sum += Number(body11[11 - n]) * (n <= 6 ? n + 1 : n - 5);
  const r = sum % 11;
  const c = ((r <= 1 ? 0 : 11 - r) + (bad ? 1 : 0)) % 10;
  return (body11 + c).match(/.{4}/g).join(sep);
}

/** 법인번호: 검사 숫자(앞) + 기초번호 12자리 (国税庁「検査用数字の計算方法」) */
function corporateNumber(base12) {
  let sum = 0;
  for (let n = 1; n <= 12; n++) sum += Number(base12[12 - n]) * (n % 2 ? 1 : 2);
  return String(9 - (sum % 9)) + base12;
}

/** 반각 → 전각 (숫자·영문·하이픈) */
const fullWidth = (s) => s.replace(/[0-9A-Za-z]/g, (c) => String.fromCharCode(c.charCodeAt(0) + 0xfee0)).replace(/-/g, '－');

// ─── 가짜 값 ───

const KR = {
  rrn1: rrn('900101', '123456'),
  rrn2: rrn('850315', '234567'),
  rrn3: rrn('010704', '345678'),
  rrn4: rrn('770920', '198765'),
  card1: '4111-1111-1111-1111', // 결제 시험용으로 널리 쓰이는 번호
  card2: card('550000000000000'),
  brn: brn('123456789'),
  passport: 'M12345678',
  dl: '11-12-345678-90',
  health: '5123456789',
  phone1: '010-0000-0000',
  phone2: '02-0000-0000',
  email1: 'test@example.com',
  email2: 'demo.user@example.org',
};

const JPV = {
  myNumber1: myNumber('31415926535'),
  myNumber2: myNumber('27182818284'),
  myNumberBad: myNumber('31415926535', { bad: true }),
  corporate: corporateNumber('123456789012'),
  residenceCard: 'AB12345678CD',
  passport: 'TK1234567',
  driverLicense: '301234567890',
  pension: '1234-567890',
  insurer: '06123456',
  mobile: '090-0000-0000',
  landline: '03-0000-0000',
  email: 'taro.sample@example.jp',
};

// ─── 파일 형식 쓰기 ───

const xmlEsc = (s) => String(s).replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;');

async function zipFiles(files) {
  const zip = new JSZip();
  for (const [name, content] of files) {
    zip.file(name, content, { date: FIXED_DATE, createFolders: false });
  }
  return zip.generateAsync({ type: 'nodebuffer', compression: 'DEFLATE', compressionOptions: { level: 9 }, platform: 'UNIX' });
}

// ─── 암호 ZIP (ZipCrypto) — 검사 불가(encrypted) 데모용 ───
// JSZip은 암호화를 지원하지 않아 직접 쓴다. 저장(무압축) 방식, 날짜·암호 헤더 고정으로 결정적.

const CRC_TABLE = Array.from({ length: 256 }, (_, n) => {
  let c = n;
  for (let k = 0; k < 8; k++) c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1;
  return c >>> 0;
});
function crc32(buf, crc = 0xffffffff) {
  for (const b of buf) crc = CRC_TABLE[(crc ^ b) & 0xff] ^ (crc >>> 8);
  return crc >>> 0;
}
const crcByte = (crc, b) => (CRC_TABLE[(crc ^ b) & 0xff] ^ (crc >>> 8)) >>> 0;

function zipCryptoEncrypt(data, password, header11) {
  let k0 = 0x12345678; let k1 = 0x23456789; let k2 = 0x34567890;
  const update = (b) => {
    k0 = crcByte(k0, b);
    k1 = (Math.imul((k1 + (k0 & 0xff)) >>> 0, 134775813) + 1) >>> 0;
    k2 = crcByte(k2, k1 >>> 24);
  };
  for (const b of Buffer.from(password, 'latin1')) update(b);
  const out = Buffer.alloc(data.length);
  data.forEach((b, i) => {
    const t = (k2 | 2) & 0xffff;
    out[i] = b ^ ((Math.imul(t, t ^ 1) >>> 8) & 0xff);
    update(b);
  });
  return out;
}

/** 암호가 걸린 ZIP (ZipCrypto, 무압축). 암호는 README에 적는다 */
function makeEncryptedZip(files, password) {
  const DOS_TIME = 0; // 00:00:00
  const DOS_DATE = ((2026 - 1980) << 9) | (1 << 5) | 1; // 2026-01-01
  const locals = [];
  const centrals = [];
  let offset = 0;
  for (const [name, content] of files) {
    const data = Buffer.isBuffer(content) ? content : Buffer.from(content, 'utf-8');
    const nameBuf = Buffer.from(name, 'utf-8');
    const crc = crc32(data) ^ 0xffffffff;
    const crcU = crc >>> 0;
    // 12바이트 암호 헤더: 앞 11바이트 고정 값 + 마지막 바이트 = CRC 최상위 바이트(암호 확인용)
    const header = Buffer.concat([Buffer.from('FAKEDEMO-ZC', 'latin1'), Buffer.from([crcU >>> 24])]);
    const enc = zipCryptoEncrypt(Buffer.concat([header, data]), password);
    const flags = 0x0001 | 0x0800; // 암호화 + 파일 이름 UTF-8
    const lh = Buffer.alloc(30);
    lh.writeUInt32LE(0x04034b50, 0); lh.writeUInt16LE(20, 4); lh.writeUInt16LE(flags, 6); lh.writeUInt16LE(0, 8);
    lh.writeUInt16LE(DOS_TIME, 10); lh.writeUInt16LE(DOS_DATE, 12); lh.writeUInt32LE(crcU, 14);
    lh.writeUInt32LE(enc.length, 18); lh.writeUInt32LE(data.length, 22); lh.writeUInt16LE(nameBuf.length, 26); lh.writeUInt16LE(0, 28);
    const ch = Buffer.alloc(46);
    ch.writeUInt32LE(0x02014b50, 0); ch.writeUInt16LE(20, 4); ch.writeUInt16LE(20, 6); ch.writeUInt16LE(flags, 8);
    ch.writeUInt16LE(0, 10); ch.writeUInt16LE(DOS_TIME, 12); ch.writeUInt16LE(DOS_DATE, 14); ch.writeUInt32LE(crcU, 16);
    ch.writeUInt32LE(enc.length, 20); ch.writeUInt32LE(data.length, 24); ch.writeUInt16LE(nameBuf.length, 28);
    ch.writeUInt32LE(offset, 42);
    locals.push(lh, nameBuf, enc);
    centrals.push(ch, nameBuf);
    offset += 30 + nameBuf.length + enc.length;
  }
  const cd = Buffer.concat(centrals);
  const eocd = Buffer.alloc(22);
  eocd.writeUInt32LE(0x06054b50, 0); eocd.writeUInt16LE(files.length, 8); eocd.writeUInt16LE(files.length, 10);
  eocd.writeUInt32LE(cd.length, 12); eocd.writeUInt32LE(offset, 16);
  return Buffer.concat([...locals, cd, eocd]);
}

const DEMO_ZIP_PASSWORD = 'fake-demo';

const XML_HEAD = '<?xml version="1.0" encoding="UTF-8" standalone="yes"?>\n';
const REL_NS = 'http://schemas.openxmlformats.org/officeDocument/2006/relationships';
const PKG_REL_NS = 'http://schemas.openxmlformats.org/package/2006/relationships';

function rels(list) {
  return XML_HEAD + `<Relationships xmlns="${PKG_REL_NS}">`
    + list.map(([id, type, target]) => `<Relationship Id="${id}" Type="${REL_NS}/${type}" Target="${target}"/>`).join('')
    + '</Relationships>';
}

/** 시트: { name, rows: string[][] } 배열 → xlsx (모든 셀을 문자열로) */
async function makeXlsx(sheets) {
  const colName = (i) => String.fromCharCode(65 + i);
  const files = [];
  files.push(['[Content_Types].xml', XML_HEAD
    + '<Types xmlns="http://schemas.openxmlformats.org/package/2006/content-types">'
    + '<Default Extension="rels" ContentType="application/vnd.openxmlformats-package.relationships+xml"/>'
    + '<Default Extension="xml" ContentType="application/xml"/>'
    + '<Override PartName="/xl/workbook.xml" ContentType="application/vnd.openxmlformats-officedocument.spreadsheetml.sheet.main+xml"/>'
    + sheets.map((_, i) => `<Override PartName="/xl/worksheets/sheet${i + 1}.xml" ContentType="application/vnd.openxmlformats-officedocument.spreadsheetml.worksheet+xml"/>`).join('')
    + '</Types>']);
  files.push(['_rels/.rels', rels([['rId1', 'officeDocument', 'xl/workbook.xml']])]);
  files.push(['xl/workbook.xml', XML_HEAD
    + `<workbook xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main" xmlns:r="${REL_NS}"><sheets>`
    + sheets.map((s, i) => `<sheet name="${xmlEsc(s.name)}" sheetId="${i + 1}" r:id="rId${i + 1}"/>`).join('')
    + '</sheets></workbook>']);
  files.push(['xl/_rels/workbook.xml.rels', rels(sheets.map((_, i) => [`rId${i + 1}`, 'worksheet', `worksheets/sheet${i + 1}.xml`]))]);
  sheets.forEach((s, si) => {
    const rowsXml = s.rows.map((row, ri) => `<row r="${ri + 1}">`
      + row.map((v, ci) => (v === '' ? '' : `<c r="${colName(ci)}${ri + 1}" t="inlineStr"><is><t xml:space="preserve">${xmlEsc(v)}</t></is></c>`)).join('')
      + '</row>').join('');
    files.push([`xl/worksheets/sheet${si + 1}.xml`, XML_HEAD
      + '<worksheet xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main">'
      + `<sheetData>${rowsXml}</sheetData></worksheet>`]);
  });
  return zipFiles(files);
}

/** 문단 배열 → docx */
async function makeDocx(paragraphs) {
  const body = paragraphs.map((p) => (p === ''
    ? '<w:p/>'
    : `<w:p><w:r><w:t xml:space="preserve">${xmlEsc(p)}</w:t></w:r></w:p>`)).join('');
  return zipFiles([
    ['[Content_Types].xml', XML_HEAD
      + '<Types xmlns="http://schemas.openxmlformats.org/package/2006/content-types">'
      + '<Default Extension="rels" ContentType="application/vnd.openxmlformats-package.relationships+xml"/>'
      + '<Default Extension="xml" ContentType="application/xml"/>'
      + '<Override PartName="/word/document.xml" ContentType="application/vnd.openxmlformats-officedocument.wordprocessingml.document.main+xml"/>'
      + '</Types>'],
    ['_rels/.rels', rels([['rId1', 'officeDocument', 'word/document.xml']])],
    ['word/document.xml', XML_HEAD
      + '<w:document xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main">'
      + `<w:body>${body}<w:sectPr><w:pgSz w:w="11906" w:h="16838"/><w:pgMar w:top="1440" w:right="1440" w:bottom="1440" w:left="1440" w:header="708" w:footer="708" w:gutter="0"/></w:sectPr></w:body></w:document>`],
  ]);
}

/** 슬라이드별 문단 배열 → pptx (마스터·레이아웃·테마 최소 구성) */
async function makePptx(slides) {
  const P = 'xmlns:a="http://schemas.openxmlformats.org/drawingml/2006/main" '
    + `xmlns:r="${REL_NS}" xmlns:p="http://schemas.openxmlformats.org/presentationml/2006/main"`;
  const grpSp = '<p:nvGrpSpPr><p:cNvPr id="1" name=""/><p:cNvGrpSpPr/><p:nvPr/></p:nvGrpSpPr>'
    + '<p:grpSpPr><a:xfrm><a:off x="0" y="0"/><a:ext cx="0" cy="0"/><a:chOff x="0" y="0"/><a:chExt cx="0" cy="0"/></a:xfrm></p:grpSpPr>';
  const clrMap = 'bg1="lt1" tx1="dk1" bg2="lt2" tx2="dk2" accent1="accent1" accent2="accent2" accent3="accent3" accent4="accent4" accent5="accent5" accent6="accent6" hlink="hlink" folHlink="folHlink"';
  const clr = (n, v) => `<a:${n}><a:srgbClr val="${v}"/></a:${n}>`;
  const fill = '<a:solidFill><a:schemeClr val="phClr"/></a:solidFill>';
  const ln = `<a:ln w="9525">${fill}</a:ln>`;
  const theme = XML_HEAD
    + '<a:theme xmlns:a="http://schemas.openxmlformats.org/drawingml/2006/main" name="Demo"><a:themeElements>'
    + '<a:clrScheme name="Demo">'
    + clr('dk1', '000000') + clr('lt1', 'FFFFFF') + clr('dk2', '1F2937') + clr('lt2', 'F3F4F6')
    + clr('accent1', '2563EB') + clr('accent2', 'DC2626') + clr('accent3', '16A34A') + clr('accent4', 'CA8A04')
    + clr('accent5', '7C3AED') + clr('accent6', '0891B2') + clr('hlink', '2563EB') + clr('folHlink', '7C3AED')
    + '</a:clrScheme>'
    + '<a:fontScheme name="Demo"><a:majorFont><a:latin typeface="Arial"/><a:ea typeface=""/><a:cs typeface=""/></a:majorFont>'
    + '<a:minorFont><a:latin typeface="Arial"/><a:ea typeface=""/><a:cs typeface=""/></a:minorFont></a:fontScheme>'
    + '<a:fmtScheme name="Demo">'
    + `<a:fillStyleLst>${fill}${fill}${fill}</a:fillStyleLst>`
    + `<a:lnStyleLst>${ln}${ln}${ln}</a:lnStyleLst>`
    + '<a:effectStyleLst><a:effectStyle><a:effectLst/></a:effectStyle><a:effectStyle><a:effectLst/></a:effectStyle><a:effectStyle><a:effectLst/></a:effectStyle></a:effectStyleLst>'
    + `<a:bgFillStyleLst>${fill}${fill}${fill}</a:bgFillStyleLst>`
    + '</a:fmtScheme></a:themeElements></a:theme>';

  const textBox = (paras) => '<p:sp><p:nvSpPr><p:cNvPr id="2" name="Text"/><p:cNvSpPr txBox="1"/><p:nvPr/></p:nvSpPr>'
    + '<p:spPr><a:xfrm><a:off x="457200" y="457200"/><a:ext cx="8229600" cy="5943600"/></a:xfrm><a:prstGeom prst="rect"><a:avLst/></a:prstGeom></p:spPr>'
    + '<p:txBody><a:bodyPr wrap="square"/><a:lstStyle/>'
    + paras.map((t) => (t === '' ? '<a:p><a:endParaRPr lang="en-US" sz="1600"/></a:p>'
      : `<a:p><a:r><a:rPr lang="ko-KR" sz="1600"/><a:t>${xmlEsc(t)}</a:t></a:r></a:p>`)).join('')
    + '</p:txBody></p:sp>';

  const files = [
    ['[Content_Types].xml', XML_HEAD
      + '<Types xmlns="http://schemas.openxmlformats.org/package/2006/content-types">'
      + '<Default Extension="rels" ContentType="application/vnd.openxmlformats-package.relationships+xml"/>'
      + '<Default Extension="xml" ContentType="application/xml"/>'
      + '<Override PartName="/ppt/presentation.xml" ContentType="application/vnd.openxmlformats-officedocument.presentationml.presentation.main+xml"/>'
      + '<Override PartName="/ppt/slideMasters/slideMaster1.xml" ContentType="application/vnd.openxmlformats-officedocument.presentationml.slideMaster+xml"/>'
      + '<Override PartName="/ppt/slideLayouts/slideLayout1.xml" ContentType="application/vnd.openxmlformats-officedocument.presentationml.slideLayout+xml"/>'
      + '<Override PartName="/ppt/theme/theme1.xml" ContentType="application/vnd.openxmlformats-officedocument.theme+xml"/>'
      + slides.map((_, i) => `<Override PartName="/ppt/slides/slide${i + 1}.xml" ContentType="application/vnd.openxmlformats-officedocument.presentationml.slide+xml"/>`).join('')
      + '</Types>'],
    ['_rels/.rels', rels([['rId1', 'officeDocument', 'ppt/presentation.xml']])],
    ['ppt/presentation.xml', XML_HEAD
      + `<p:presentation ${P}>`
      + '<p:sldMasterIdLst><p:sldMasterId id="2147483648" r:id="rId1"/></p:sldMasterIdLst>'
      + '<p:sldIdLst>' + slides.map((_, i) => `<p:sldId id="${256 + i}" r:id="rId${i + 2}"/>`).join('') + '</p:sldIdLst>'
      + '<p:sldSz cx="9144000" cy="6858000" type="screen4x3"/><p:notesSz cx="6858000" cy="9144000"/>'
      + '</p:presentation>'],
    ['ppt/_rels/presentation.xml.rels', rels([
      ['rId1', 'slideMaster', 'slideMasters/slideMaster1.xml'],
      ...slides.map((_, i) => [`rId${i + 2}`, 'slide', `slides/slide${i + 1}.xml`]),
      [`rId${slides.length + 2}`, 'theme', 'theme/theme1.xml'],
    ])],
    ['ppt/slideMasters/slideMaster1.xml', XML_HEAD
      + `<p:sldMaster ${P}><p:cSld><p:spTree>${grpSp}</p:spTree></p:cSld>`
      + `<p:clrMap ${clrMap}/>`
      + '<p:sldLayoutIdLst><p:sldLayoutId id="2147483649" r:id="rId1"/></p:sldLayoutIdLst></p:sldMaster>'],
    ['ppt/slideMasters/_rels/slideMaster1.xml.rels', rels([
      ['rId1', 'slideLayout', '../slideLayouts/slideLayout1.xml'],
      ['rId2', 'theme', '../theme/theme1.xml'],
    ])],
    ['ppt/slideLayouts/slideLayout1.xml', XML_HEAD
      + `<p:sldLayout ${P} type="blank" preserve="1"><p:cSld name="Blank"><p:spTree>${grpSp}</p:spTree></p:cSld>`
      + '<p:clrMapOvr><a:masterClrMapping/></p:clrMapOvr></p:sldLayout>'],
    ['ppt/slideLayouts/_rels/slideLayout1.xml.rels', rels([['rId1', 'slideMaster', '../slideMasters/slideMaster1.xml']])],
    ['ppt/theme/theme1.xml', theme],
  ];
  slides.forEach((paras, i) => {
    files.push([`ppt/slides/slide${i + 1}.xml`, XML_HEAD
      + `<p:sld ${P}><p:cSld><p:spTree>${grpSp}${textBox(paras)}</p:spTree></p:cSld>`
      + '<p:clrMapOvr><a:masterClrMapping/></p:clrMapOvr></p:sld>']);
    files.push([`ppt/slides/_rels/slide${i + 1}.xml.rels`, rels([['rId1', 'slideLayout', '../slideLayouts/slideLayout1.xml']])]);
  });
  return zipFiles(files);
}

/** 한 쪽짜리 PDF (Helvetica, ASCII 줄만) — 손으로 쓴 최소 구조 */
function makePdf(lines) {
  const esc = (s) => s.replace(/\\/g, '\\\\').replace(/\(/g, '\\(').replace(/\)/g, '\\)');
  if (lines.some((l) => /[^\x20-\x7e]/.test(l))) throw new Error('PDF lines must be ASCII');
  const content = 'BT\n/F1 11 Tf\n'
    + lines.map((l, i) => `1 0 0 1 56 ${790 - i * 18} Tm (${esc(l)}) Tj`).join('\n')
    + '\nET\n';
  const objs = [
    '<< /Type /Catalog /Pages 2 0 R >>',
    '<< /Type /Pages /Kids [3 0 R] /Count 1 >>',
    '<< /Type /Page /Parent 2 0 R /MediaBox [0 0 595 842] /Resources << /Font << /F1 4 0 R >> >> /Contents 5 0 R >>',
    '<< /Type /Font /Subtype /Type1 /BaseFont /Helvetica /Encoding /WinAnsiEncoding >>',
    `<< /Length ${Buffer.byteLength(content, 'latin1')} >>\nstream\n${content}endstream`,
  ];
  // 패딩 없이 작게 만든다. 4KB 미만 PDF도 앱 파서가 읽어야 한다(src/parsers/pdf.js toPdfData).
  let out = '%PDF-1.4\n% FAKE TEST DATA\n';
  const offsets = [];
  objs.forEach((o, i) => {
    offsets.push(Buffer.byteLength(out, 'latin1'));
    out += `${i + 1} 0 obj\n${o}\nendobj\n`;
  });
  const xref = Buffer.byteLength(out, 'latin1');
  out += `xref\n0 ${objs.length + 1}\n0000000000 65535 f \n`
    + offsets.map((n) => `${String(n).padStart(10, '0')} 00000 n \n`).join('')
    + `trailer\n<< /Size ${objs.length + 1} /Root 1 0 R >>\nstartxref\n${xref}\n%%EOF\n`;
  return Buffer.from(out, 'latin1');
}

/** 최소 HWPX (ZIP + Contents/section0.xml). 앱 파서용 — 한글 프로그램에서 열리는 것은 보장하지 않음 */
async function makeHwpx(paragraphs) {
  const NS = 'xmlns:hp="http://www.hancom.co.kr/hwpml/2011/paragraph" xmlns:hs="http://www.hancom.co.kr/hwpml/2011/section"';
  return zipFiles([
    ['mimetype', 'application/hwp+zip'],
    ['META-INF/container.xml', XML_HEAD
      + '<ocf:container xmlns:ocf="urn:oasis:names:tc:opendocument:xmlns:container"><ocf:rootfiles>'
      + '<ocf:rootfile full-path="Contents/content.hpf" media-type="application/hwpml-package+xml"/></ocf:rootfiles></ocf:container>'],
    ['Contents/content.hpf', XML_HEAD
      + '<opf:package xmlns:opf="http://www.idpf.org/2007/opf/" version="" unique-identifier="" id="">'
      + '<opf:manifest><opf:item id="section0" href="Contents/section0.xml" media-type="application/xml"/></opf:manifest>'
      + '<opf:spine><opf:itemref idref="section0" linear="yes"/></opf:spine></opf:package>'],
    ['Contents/section0.xml', XML_HEAD + `<hs:sec ${NS}>`
      + paragraphs.map((p, i) => `<hp:p id="${i}" paraPrIDRef="0" styleIDRef="0"><hp:run charPrIDRef="0"><hp:t>${xmlEsc(p)}</hp:t></hp:run></hp:p>`).join('')
      + '</hs:sec>'],
  ]);
}

const txt = (lines) => Buffer.from(lines.join('\n') + '\n', 'utf-8');

// ─── 샘플 정의 ───
// expected: 앱 스캐너가 내야 할 유형(patternId)별 건수. packs: 검증에 켜는 국가 팩.
// expected가 null이면 검사 불가(error 코드)가 나와야 한다.

const KR_PACKS = ['kr-pipa'];
const ALL_PACKS = ['kr-pipa', 'eu-gdpr', 'us-ccpa'];
const JP_PACKS = ['jp-appi'];

const koLines = [
  BANNER_EN,
  BANNER_KO,
  '',
  '[고객 상담 메모 - 가상 인물]',
  `이름: 홍길동(가명) / 주민등록번호: ${KR.rrn1}`,
  `이름: 김시험(가명) / 주민등록번호: ${KR.rrn2}`,
  `연락처: ${KR.phone1}, 사무실 ${KR.phone2}`,
  `이메일: ${KR.email1}`,
  `결제 카드: ${KR.card1}`,
  `거래처 사업자등록번호: ${KR.brn}`,
  `여권번호: ${KR.passport}`,
  `운전면허번호: ${KR.dl}`,
  `건강보험증 번호: ${KR.health}`,
];
const koExpected = {
  'kr-rrn': 2, 'common-phone-kr': 2, 'common-email': 1, 'common-card': 1, 'kr-brn': 1,
  'kr-passport': 1, 'kr-driver-license': 1, 'kr-health-insurance': 1,
};

function customerRows(rrns) {
  const names = ['고객A(가명)', '고객B(가명)', '고객C(가명)'];
  return [
    [BANNER_EN],
    [BANNER_KO],
    ['이름', '주민등록번호', '등급'],
    ...rrns.map((r, i) => [names[i], r, '일반']),
  ];
}

async function buildSamples() {
  const samples = [];
  // expected가 null이면 검사 불가여야 하고, error를 주면 그 오류 코드여야 한다.
  // optIn: 기본 꺼짐 패턴 중 켜고 검사할 것 (설정 enabledPatterns, 예: jp-corporate-number)
  const add = (file, buffer, packs, expected, show, error, optIn) => samples.push({ file, buffer, packs, expected, show, error, optIn });

  // 1. 형식별 "의심" 샘플 (한국 팩)
  add('suspect-ko.txt', txt(koLines), KR_PACKS, koExpected,
    'Every Korean PIPA type plus the common types in one plain-text file.');

  add('suspect-ko.csv', txt([
    `# ${BANNER_EN}`,
    `# ${BANNER_KO}`,
    'name,rrn,phone,email,card',
    `고객A(가명),${KR.rrn1},${KR.phone1},${KR.email1},${KR.card1}`,
    `고객B(가명),${KR.rrn2},${KR.phone2},${KR.email2},${KR.card2}`,
    `고객C(가명),${KR.rrn3},,,`,
  ]), KR_PACKS, { 'kr-rrn': 3, 'common-phone-kr': 2, 'common-email': 2, 'common-card': 2 },
  'A customer table as CSV (rows of RRN, phone, email, card).');

  add('suspect-ko.xlsx', await makeXlsx([
    { name: '고객', rows: [
      [BANNER_EN], [BANNER_KO],
      ['이름', '주민등록번호', '휴대폰', '이메일'],
      ['고객A(가명)', KR.rrn1, KR.phone1, KR.email1],
      ['고객B(가명)', KR.rrn2, KR.phone2, KR.email2],
    ] },
    { name: '결제', rows: [
      [BANNER_EN],
      ['카드번호', '사업자등록번호'],
      [KR.card1, KR.brn],
      [KR.card2, ''],
    ] },
  ]), KR_PACKS, { 'kr-rrn': 2, 'common-phone-kr': 2, 'common-email': 2, 'common-card': 2, 'kr-brn': 1 },
  'Two sheets; findings on both are summed per type.');

  add('suspect-ko.docx', await makeDocx([
    BANNER_EN, BANNER_KO, '',
    '입사 서류 접수 메모 (가상 인물)',
    `지원자: 박가짜(가명), 주민등록번호 ${KR.rrn4}`,
    `연락처 ${KR.phone1} / ${KR.email1}`,
    `여권번호 ${KR.passport}`,
    `급여 계좌 대신 카드 ${KR.card2}`,
  ]), KR_PACKS, { 'kr-rrn': 1, 'common-phone-kr': 1, 'common-email': 1, 'kr-passport': 1, 'common-card': 1 },
  'A Word document with an RRN, passport and card number in body text.');

  add('suspect-ko.pdf', makePdf([
    BANNER_EN,
    '(Korean banner omitted: this hand-made PDF uses a Latin-only font.)',
    '',
    'Customer intake form (fictional person)',
    `Resident registration no.: ${KR.rrn3}`,
    `Mobile: ${KR.phone1}`,
    `Email: ${KR.email2}`,
    `Card: ${KR.card1}`,
  ]), KR_PACKS, { 'kr-rrn': 1, 'common-phone-kr': 1, 'common-email': 1, 'common-card': 1 },
  'A PDF with a text layer (scanned image PDFs would show "no text layer" instead).');

  add('suspect-ko.pptx', await makePptx([
    [BANNER_EN, BANNER_KO, '', '고객 지원 현황 보고 (가상)'],
    ['담당 고객 연락처 (가명)', `고객A: ${KR.phone1} / ${KR.email1}`, `고객B 주민등록번호: ${KR.rrn2}`],
  ]), KR_PACKS, { 'common-phone-kr': 1, 'common-email': 1, 'kr-rrn': 1 },
  'Slide text across two slides.');

  add('suspect-ko.hwpx', await makeHwpx([
    BANNER_EN, BANNER_KO,
    '민원 접수 대장 (가상 인물)',
    `신청인 주민등록번호: ${KR.rrn1}`,
    `연락처: ${KR.phone1}`,
    `운전면허번호: ${KR.dl}`,
  ]), KR_PACKS, { 'kr-rrn': 1, 'common-phone-kr': 1, 'kr-driver-license': 1 },
  'Hangul HWPX (minimal file built for the scanner; may not open in the Hangul app).');

  // ZIP 압축 파일: 안의 txt + xlsx를 각각 검사해 유형별로 더한다 (결정 22)
  const xlsxExpected = samples.find((s) => s.file === 'suspect-ko.xlsx').expected;
  const zipExpected = { ...koExpected };
  for (const [id, n] of Object.entries(xlsxExpected)) zipExpected[id] = (zipExpected[id] || 0) + n;
  add('archive-ko.zip', await zipFiles([
    ['suspect-ko.txt', txt(koLines)],
    ['suspect-ko.xlsx', samples.find((s) => s.file === 'suspect-ko.xlsx').buffer],
  ]), KR_PACKS, zipExpected,
  'The txt and xlsx inside the archive are scanned and their counts are added up per type.');

  // 암호가 걸린 ZIP: 열 수 없으므로 깨끗함이 아니라 검사 불가(encrypted)로 표시
  add('archive-encrypted-ko.zip', makeEncryptedZip([['suspect-ko.txt', txt(koLines)]], DEMO_ZIP_PASSWORD),
    KR_PACKS, null,
    `A password-protected ZIP (password: ${DEMO_ZIP_PASSWORD}) is marked unscannable (encrypted), not clean.`,
    'encrypted');

  // 영어 샘플 (GDPR + CCPA 팩)
  add('suspect-gdpr-ccpa-en.txt', txt([
    BANNER_EN,
    'Enable the GDPR and CCPA country packs in settings before uploading.',
    '',
    '== EU / UK (fictional people) ==',
    `IBAN (DE): ${iban('DE', '370400440532013000')}`,
    `IBAN (GB): ${iban('GB', 'WEST12345698765432')}`,
    'Steuer-ID: 86095742719',
    'NIR (securite sociale): 285077512345655',
    'DNI: 12345678Z',
    'Codice Fiscale: TSTPRS90A01H501Z',
    'BSN: 111222333',
    'PESEL: 90010112349',
    'National Insurance number: AB 12 34 56 C',
    '',
    '== United States (fictional people) ==',
    'SSN: 123-45-6789',
    'ITIN: 912-70-1234',
    'Medicare MBI: 1EG4-TE5-MK73',
    `Bank routing (ABA): ${aba('01100001')}`,
    'Phone: (415) 555-0100',
    'Passport: C12345678',
    'Email: jane.doe@example.com',
    '',
    "Driver's license: D1234567",
  ]), ALL_PACKS, {
    'eu-iban': 2, 'de-steuer-id': 1, 'fr-nir': 1, 'es-dni-nie': 1, 'it-codice-fiscale': 1, 'nl-bsn': 1,
    'pl-pesel': 1, 'uk-nino': 1, 'us-ssn': 1, 'us-itin': 1, 'us-mbi': 1, 'us-passport': 1,
    'us-aba-routing': 1, 'us-phone': 1, 'common-email': 1, 'us-driver-license': 1,
  }, 'GDPR and CCPA identifiers (IBAN, NIR, PESEL, SSN, ITIN, MBI …), checked with all three packs on.');

  // 일본 샘플 (APPI 팩) — 전각 숫자, 띄어쓰기 없는 일본어 문맥 포함
  const jpLines = [
    BANNER_EN,
    BANNER_KO,
    BANNER_JA,
    'Enable the APPI (Japan) country pack in settings before uploading.',
    '',
    '【顧客対応メモ - 架空の人物】',
    `氏名：山田サンプル（仮名）／個人番号：${JPV.myNumber1}`,
    `氏名：鈴木テスト（仮名）／マイナンバー${fullWidth(JPV.myNumber2.replace(/ /g, '-'))}（全角）`,
    `在留カード番号：${fullWidth(JPV.residenceCard)}`,
    `パスポート番号：${JPV.passport}`,
    `運転免許証番号：${JPV.driverLicense}`,
    `基礎年金番号：${JPV.pension}`,
    `保険者番号：${JPV.insurer}`,
    `携帯：${fullWidth(JPV.mobile).replace(/－/g, 'ー')}／会社：+81 ${JPV.landline.slice(1)}`,
    `メール：${JPV.email}`,
    `取引先の法人番号：${JPV.corporate}（法人番号は個人情報ではないため既定では検出しません）`,
  ];
  const jpExpected = {
    'jp-my-number': 2, 'jp-residence-card': 1, 'jp-passport': 1, 'jp-driver-license': 1, 'jp-pension': 1,
    'jp-health-insurance': 1, 'jp-phone': 2, 'common-email': 1,
  };
  add('suspect-jp.txt', txt(jpLines), JP_PACKS, jpExpected,
    'Japanese APPI identifiers (My Number, residence card, passport, licence, pension, insurance, phone), some in full-width digits. Corporate number is off by default.');
  add('suspect-jp-corporate-on.txt', txt(jpLines), JP_PACKS, { ...jpExpected, 'jp-corporate-number': 1 },
    'Same text with the default-off corporate-number pattern turned on in settings.', undefined, ['jp-corporate-number']);

  // 2. 깨끗한 샘플 (체크섬이 틀린 비슷한 값)
  add('clean-lookalikes-ko.txt', txt([
    BANNER_EN,
    BANNER_KO,
    '',
    '[아래 값은 모양만 비슷하고 검증 숫자가 틀린 값입니다 - 탐지 0건이어야 정상]',
    `주민등록번호 모양: ${badRrn('900101', '123456')}`,
    `주민등록번호 모양: ${badRrn('850315', '234567')}`,
    `카드번호 모양: ${card('411111111111111', true)}`,
    `카드번호 모양: ${card('550000000000000', true)}`,
    `사업자등록번호 모양: ${brn('123456789', true)}`,
    '날짜·버전: 2026-01-15, v3.2.1, 회의실 A-301',
  ]), KR_PACKS, {},
  'Look-alike numbers whose check digits fail: zero findings (false-positive guard).');

  add('clean-lookalikes-en.txt', txt([
    BANNER_EN,
    '',
    'These look like identifiers but fail validation - expect zero findings with all packs on.',
    `IBAN-like: ${iban('DE', '370400440532013000', true)}`,
    'SSN-like: 000-12-3456 (area 000 is never issued)',
    'SSN-like: 666-12-3456 (area 666 is never issued)',
    'Eleven digits with no keyword nearby: 86095742719',
    'Codice-Fiscale-like: TSTPRS90A01H501A',
    'Build number 2026.01.15, ticket REL-4821',
  ]), ALL_PACKS, {},
  'Same idea for GDPR/CCPA: bad IBAN check digits, never-issued SSN areas, numbers without context words.');

  add('clean-lookalikes-jp.txt', txt([
    BANNER_EN,
    BANNER_KO,
    BANNER_JA,
    '',
    '【以下は番号に似ているが個人情報ではない値です - 検出 0 件が正常】',
    `個人番号に似た値（検査用数字が違う）：${JPV.myNumberBad}`,
    `注文番号：${myNumber('31415926535', { sep: '' })}（検査用数字は合うが注文番号）`,
    `配送伝票の追跡番号 ${myNumber('27182818284', { sep: '-' })}`,
    '製品コード TK1234567 / 部品番号 1234-567890 / 在庫番号 06123456',
    '受付窓口 0120-000-000、更新日 2026年12月08日、2026-12-08、2026/12/08',
    `法人番号 ${JPV.corporate}（既定ではオフ）`,
  ]), JP_PACKS, {},
  'Japanese look-alikes: bad My Number check digit, order/tracking numbers, product codes, dates, toll-free number, default-off corporate number.');

  // 3. 재업로드 비교 (같은 파일명, 다른 폴더)
  add('reupload/v1/customer-list.xlsx', await makeXlsx([{ name: '고객', rows: customerRows([KR.rrn1, KR.rrn2, KR.rrn3]) }]),
    KR_PACKS, { 'kr-rrn': 3 }, 'Upload first: 3 RRNs.');
  add('reupload/v2/customer-list.xlsx', await makeXlsx([{ name: '고객', rows: customerRows([KR.rrn1, '삭제됨', '삭제됨']) }]),
    KR_PACKS, { 'kr-rrn': 1 }, 'Re-upload with the same name: 1 RRN, the comment shows the change (3 → 1).');

  // 4. 예외(오탐) 데모: 주문번호가 우연히 카드 Luhn 체크를 통과
  add('false-positive-order-ko.txt', txt([
    BANNER_EN,
    BANNER_KO,
    '',
    '[쇼핑몰 주문 내역 - 개인정보 없음]',
    `주문번호: ${card('400012345678901')}  (사내 주문 시스템 번호이며 카드번호가 아님)`,
    '상품: 무선 마우스 2개, 배송 상태: 출고 완료',
  ]), KR_PACKS, { 'common-card': 1 },
  'An order number that happens to pass the card Luhn check: register it as an exception.');

  return samples;
}

/** 5MB 초과 파일 (커밋 금지) */
function buildLarge() {
  const line = `${BANNER_EN} padding line without identifiers.\n`;
  const target = 5 * 1024 * 1024 + 64 * 1024;
  return Buffer.from(line.repeat(Math.ceil(target / Buffer.byteLength(line))), 'utf-8');
}

async function main() {
  const args = process.argv.slice(2);
  const outIdx = args.indexOf('--out');
  const outDir = outIdx >= 0 ? path.resolve(args[outIdx + 1]) : path.join(__dirname, '..', 'samples', 'demo');
  const samples = await buildSamples();

  for (const s of samples) {
    const p = path.join(outDir, s.file);
    fs.mkdirSync(path.dirname(p), { recursive: true });
    fs.writeFileSync(p, s.buffer);
    console.log(`${String(s.buffer.length).padStart(7)}  ${s.file}`);
  }
  const expected = Object.fromEntries(samples.map((s) => [s.file, {
    packs: s.packs, ...(s.optIn ? { optIn: s.optIn } : {}), expected: s.expected, ...(s.error ? { error: s.error } : {}),
  }]));
  fs.writeFileSync(path.join(outDir, 'expected.json'), JSON.stringify(expected, null, 2) + '\n');

  if (args.includes('--large')) {
    const p = path.join(outDir, 'large', 'oversize-5mb.txt');
    fs.mkdirSync(path.dirname(p), { recursive: true });
    const buf = buildLarge();
    fs.writeFileSync(p, buf);
    console.log(`${String(buf.length).padStart(7)}  large/oversize-5mb.txt (do not commit)`);
  }
}

module.exports = {
  buildSamples, buildLarge, makePdf, zipFiles, makeEncryptedZip, DEMO_ZIP_PASSWORD, KR, JPV, rrn, card, brn, iban, aba,
  myNumber, corporateNumber, fullWidth,
};

if (require.main === module) {
  main().catch((err) => { console.error(err); process.exit(1); });
}
