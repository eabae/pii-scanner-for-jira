/**
 * XLSX 파서 — SheetJS로 셀 텍스트 추출
 */
const XLSX = require('xlsx');

async function parseXlsx(buffer) {
  const workbook = XLSX.read(buffer, { type: 'buffer' });
  const texts = [];

  for (const sheetName of workbook.SheetNames) {
    const sheet = workbook.Sheets[sheetName];
    const rows = XLSX.utils.sheet_to_json(sheet, { header: 1, defval: '' });
    for (const row of rows) {
      const line = row.map(String).filter(Boolean).join(' ');
      if (line) texts.push(line);
    }
  }

  return texts.join('\n');
}

module.exports = { parseXlsx };
