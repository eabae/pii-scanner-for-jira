// 스캔 대상(댓글·요약·설명·첨부파일) 화면 규칙 — 순수 함수 (테스트: tests/scanTargets.test.js)
// 끈 대상(결정 15): 저장된 결과는 지우지 않고 흐리게 '스캔 대상 꺼짐'으로 보여주고, 상태 카드·필터에서는 'off'로 센다.

export const TARGETS = ['comments', 'summary', 'description', 'attachments'];
export const TEXT_TARGETS = ['summary', 'description', 'comments'];

/** 서버 값 → { comments, summary, description, attachments } (모르면 켜짐) */
export function normalizeTargets(input) {
  const src = input && typeof input === 'object' ? input : {};
  const out = {};
  for (const k of TARGETS) out[k] = src[k] !== false;
  return out;
}

/** 화면에서 쓰는 요약 */
export function targetsView(input) {
  const t = normalizeTargets(input);
  const textOn = TEXT_TARGETS.filter((k) => t[k]);
  return {
    targets: t,
    textOn,
    textAllOff: textOn.length === 0,
    attachmentsOff: !t.attachments,
    allOff: TARGETS.every((k) => !t[k]),
    off: TARGETS.filter((k) => !t[k]),
  };
}

/**
 * 첨부파일 행·본문 행에 대상 규칙을 적용한다.
 * - 본문 대상이 모두 꺼져 있으면 본문 행을 뺀다.
 * - 첨부파일 대상이 꺼져 있으면 파일 행의 상태를 'off'로 바꾸고 마지막 결과는 scanResult.last에 둔다.
 */
export function applyTargets(files, textRows, input) {
  const v = targetsView(input);
  const outFiles = v.attachmentsOff
    ? (files || []).map((a) => ({ ...a, targetOff: true, scanResult: { status: 'off', last: a.scanResult || { status: 'unscanned' } } }))
    : (files || []);
  return { files: outFiles, textRows: v.textAllOff ? [] : (textRows || []) };
}
