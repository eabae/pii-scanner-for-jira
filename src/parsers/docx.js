/**
 * DOCX 파서 — mammoth로 텍스트 추출
 */
const mammoth = require('mammoth');

async function parseDocx(buffer) {
  const result = await mammoth.extractRawText({ buffer });
  return result.value;
}

module.exports = { parseDocx };
