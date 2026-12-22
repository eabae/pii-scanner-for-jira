/**
 * PPTX 파서 — ZIP 안의 슬라이드·발표자 노트 XML에서 <a:t> 텍스트 추출
 */
const { readZipEntries, isZip } = require('./zip');

const TARGET = /^ppt\/(slides\/slide|notesSlides\/notesSlide)(\d+)\.xml$/i;

function decodeXml(s) {
  return s
    .replace(/&lt;/g, '<').replace(/&gt;/g, '>').replace(/&quot;/g, '"').replace(/&apos;/g, "'")
    .replace(/&#x([0-9a-f]+);/gi, (_, h) => String.fromCodePoint(parseInt(h, 16)))
    .replace(/&#(\d+);/g, (_, d) => String.fromCodePoint(parseInt(d, 10)))
    .replace(/&amp;/g, '&');
}

function extractParagraphs(xml) {
  const out = [];
  for (const para of xml.split(/<\/a:p>/)) {
    const runs = [...para.matchAll(/<a:t(?:\s[^>]*)?>([\s\S]*?)<\/a:t>/g)].map((m) => decodeXml(m[1]));
    if (runs.length) out.push(runs.join(''));
  }
  return out.join('\n');
}

async function parsePptx(buffer) {
  if (!isZip(buffer)) throw new Error('invalid_pptx');
  const entries = readZipEntries(buffer, (name) => TARGET.test(name));
  if (!entries.length) throw new Error('no_slides');

  entries.sort((a, b) => {
    const [, ka, na] = a.name.match(TARGET);
    const [, kb, nb] = b.name.match(TARGET);
    return Number(na) - Number(nb) || (ka.startsWith('slides') ? -1 : 1) - (kb.startsWith('slides') ? -1 : 1);
  });
  return entries.map((e) => extractParagraphs(e.data.toString('utf-8'))).filter(Boolean).join('\n\n');
}

module.exports = { parsePptx };
