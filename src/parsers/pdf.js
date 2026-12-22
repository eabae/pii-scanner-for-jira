/**
 * PDF 파서 — pdf-parse로 텍스트 레이어 추출
 *
 * 스캔한 PDF(이미지만 있는 쪽)는 글자가 나오지 않는다. 이를 "탐지 0건 = 안전"으로
 * 보면 신분증 사본 같은 가장 위험한 파일을 놓치므로 쪽별로 확인한다.
 * - 모든 쪽에 글자가 없음 → no_text_layer 오류 (검사 안 됨)
 * - 일부 쪽만 글자가 없음 → 글자 있는 쪽은 검사하고 경고를 붙임
 */
const pdfParse = require('pdf-parse');

const MIN_CHARS_PER_PAGE = 10;

function renderPage(pageData) {
  return pageData.getTextContent({ normalizeWhitespace: false, disableCombineTextItems: false })
    .then((textContent) => {
      let lastY;
      let text = '';
      for (const item of textContent.items) {
        text += (lastY === item.transform[5] || lastY === undefined) ? item.str : '\n' + item.str;
        lastY = item.transform[5];
      }
      return text;
    });
}

/**
 * pdf-parse(pdf.js 1.10)는 넘겨받은 배열의 바탕 ArrayBuffer를 처음부터 읽는다.
 * Node는 4KB 미만 Buffer를 공용 풀(8KB)의 한 조각으로 잡으므로 byteOffset이 0이 아니고,
 * 그대로 넘기면 앞쪽의 다른 데이터를 PDF로 읽어 'bad XRef entry'로 실패한다.
 * 그래서 offset 0에서 시작하는 Uint8Array 복사본을 넘긴다.
 */
function toPdfData(buffer) {
  return new Uint8Array(buffer);
}

async function parsePdf(buffer) {
  const pages = [];
  let data;
  try {
    data = await pdfParse(toPdfData(buffer), {
      pagerender: (pageData) => renderPage(pageData).then((t) => { pages.push(t); return t; }),
    });
  } catch (err) {
    const msg = String(err?.message || err);
    if (/password/i.test(msg) || err?.name === 'PasswordException') throw new Error('encrypted');
    throw err;
  }

  const total = data.numpages || pages.length;
  const emptyPages = pages.filter((t) => t.replace(/\s/g, '').length < MIN_CHARS_PER_PAGE).length;

  if (total > 0 && emptyPages >= total) {
    throw new Error('no_text_layer');
  }
  const warning = emptyPages > 0 ? `image_pages:${emptyPages}/${total}` : null;
  return { text: data.text, warning };
}

module.exports = { parsePdf, toPdfData };
