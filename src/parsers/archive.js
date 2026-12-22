/**
 * ZIP 압축 파일 파서 — 안에 든 지원 형식 파일을 각각 텍스트로 뽑아 이어 붙인다 (결정 22)
 *
 * 압축 폭탄·과도한 작업을 막는 제한:
 * - 중앙 디렉터리 항목 수 > MAX_ENTRIES            → archive_limit (파일 전체를 검사 불가로)
 * - 풀어 낸 바이트 합계 > MAX_TOTAL_BYTES (중첩 포함) → archive_limit
 * - 항목 하나가 MAX_FILE_SIZE(5MB) 초과              → 그 항목만 건너뜀
 * - zip 안의 zip은 MAX_NESTING 단계까지, 더 깊으면    → 그 항목만 건너뜀
 * - 검사하는 파일은 MAX_FILES개까지, 나머지는          → 건너뜀
 * 암호가 걸린 항목, 지원하지 않는 형식, 깨진 항목도 건너뛴다.
 *
 * 결과
 * - 하나도 검사하지 못함: 암호 항목이 있으면 encrypted, 아니면 archive_no_supported (깨끗함으로 보지 않는다)
 * - 일부를 건너뛰거나 일부만 검사함: 경고 archive_skipped:<건너뛴 수>/<전체 파일 수>
 * 파일 이름은 텍스트에 넣지 않는다(이름 때문에 생기는 탐지를 막는다).
 */
const { listZipEntries, inflateEntryLimited } = require('./zip');

const MAX_ENTRIES = 1000;
const MAX_FILES = 100;
const MAX_TOTAL_BYTES = 20 * 1024 * 1024;
const MAX_NESTING = 1; // zip 안의 zip까지 허용, zip 안 zip 안의 zip은 건너뜀
const MAX_FILE_SIZE = 5 * 1024 * 1024;

const LIMITS = { MAX_ENTRIES, MAX_FILES, MAX_TOTAL_BYTES, MAX_NESTING, MAX_FILE_SIZE };

function extOf(name) {
  const base = name.split('/').pop();
  const i = base.lastIndexOf('.');
  return i > 0 ? base.slice(i).toLowerCase() : '';
}

/** 폴더 항목과 OS가 붙이는 메타데이터 파일은 파일 수에 넣지 않는다 */
function isJunk(name) {
  if (name.endsWith('/')) return true;
  if (/(^|\/)__MACOSX\//.test(name)) return true;
  const base = name.split('/').pop();
  return base === '.DS_Store' || base === 'Thumbs.db' || base === 'desktop.ini';
}

function limitError() {
  return new Error('archive_limit');
}

async function walk(buffer, ctx, depth, deps) {
  const list = listZipEntries(buffer);
  if (!list) {
    if (depth === 0) throw new Error('invalid_zip');
    ctx.total++; ctx.skipped++; // 중첩 zip이 깨졌으면 그 항목만 건너뜀
    return;
  }
  if (list.count > MAX_ENTRIES) throw limitError();

  for (const e of list.entries) {
    if (isJunk(e.name)) continue;
    const ext = extOf(e.name);
    const nested = ext === '.zip';
    ctx.total++;

    if (e.encrypted) { ctx.skipped++; ctx.encrypted++; continue; }
    if (!nested && !deps.isSupported(ext)) { ctx.skipped++; continue; }
    if (nested && depth >= MAX_NESTING) { ctx.skipped++; continue; }
    if (ctx.scanned >= MAX_FILES) { ctx.skipped++; continue; }
    if (e.size > MAX_FILE_SIZE) { ctx.skipped++; continue; }

    const budget = MAX_TOTAL_BYTES - ctx.bytes;
    if (budget <= 0) throw limitError();
    const max = Math.min(MAX_FILE_SIZE, budget);
    const r = inflateEntryLimited(buffer, e, max);
    if (!r.ok) {
      if (r.error === 'too_large' && max < MAX_FILE_SIZE) throw limitError();
      ctx.skipped++;
      continue;
    }
    ctx.bytes += r.data.length;

    if (nested) {
      ctx.total--; // 안쪽 zip은 그 안의 파일로 센다
      await walk(r.data, ctx, depth + 1, deps);
      continue;
    }

    const ex = await deps.extractText(r.data, e.name.split('/').pop());
    if (!ex.ok) {
      ctx.skipped++;
      if (ex.error === 'encrypted') ctx.encrypted++;
      continue;
    }
    ctx.scanned++;
    if (ex.warning) ctx.skipped++; // 일부만 검사한 파일(예: 이미지 쪽이 있는 PDF)
    if (ex.text) ctx.texts.push(ex.text);
  }
}

/**
 * @param {Buffer} buffer
 * @param {{ extractText: Function, isSupported: (ext: string) => boolean }} deps
 * @returns {Promise<{ text: string, warning: string|null }>}
 */
async function parseZipArchive(buffer, deps) {
  const ctx = { texts: [], total: 0, skipped: 0, scanned: 0, encrypted: 0, bytes: 0 };
  await walk(buffer, ctx, 0, deps);

  if (ctx.scanned === 0) {
    throw new Error(ctx.encrypted > 0 ? 'encrypted' : 'archive_no_supported');
  }
  const warning = ctx.skipped > 0 ? `archive_skipped:${ctx.skipped}/${ctx.total}` : null;
  return { text: ctx.texts.join('\n\n'), warning };
}

module.exports = { parseZipArchive, LIMITS };
