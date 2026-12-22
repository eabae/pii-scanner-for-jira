/**
 * 스캔 대상(댓글·요약·설명·첨부파일) 켜기·끄기 — 순수 함수 (Forge API 없음, node:test로 테스트)
 *
 * 설정 모양: settings.scanTargets = { comments, summary, description, attachments } (기본 모두 켜짐)
 * 이전 설정(textSources = { summary, description, comments })은 읽을 때 옮긴다 → 저장된 값이 초기화되지 않는다.
 *
 * 끈 대상 (결정 15)
 * - 자동 스캔하지 않는다(트리거·큐에서 건너뜀). 수동·일괄 스캔은 서버가 target_off 코드로 거절한다.
 * - 이미 저장된 결과는 지우지 않고 화면에 '스캔 대상 꺼짐'으로 흐리게 보여준다.
 * - 이슈 집계(pii-scan)와 JQL(piiStatus, piiCount 등)에는 끈 동안 넣지 않는다.
 */

const TARGETS = ['comments', 'summary', 'description', 'attachments'];
const TEXT_TARGETS = ['summary', 'description', 'comments'];
const TARGET_OFF = 'target_off';
const REAGGREGATE_BATCH = 50;          // Queue.push 한 번에 최대 50건
const REAGGREGATE_SPACING = { perIssues: 20, seconds: 5 }; // 이슈 20개마다 5초씩 늦게 시작
const MAX_DELAY_SECONDS = 900;
const MAX_REAGGREGATE_PAGES = 100;     // 이슈 최대 10,000개 (검색 한 쪽에 100개)

/** 대상 객체 정리: 알 수 있는 키만, false가 아니면 켜짐 */
function normalizeScanTargets(input) {
  const src = input && typeof input === 'object' ? input : {};
  const out = {};
  for (const k of TARGETS) out[k] = src[k] !== false;
  return out;
}

/**
 * 저장된 설정 → 현재 모양. scanTargets가 있으면 그것을, 없으면 이전 textSources를 옮긴다(첨부파일은 켜짐).
 * textSources는 이전 코드·감사 로그와 맞추기 위해 scanTargets에서 다시 만든다.
 */
function migrateSettings(saved) {
  const s = saved && typeof saved === 'object' ? saved : {};
  let scanTargets;
  if (s.scanTargets && typeof s.scanTargets === 'object') {
    scanTargets = normalizeScanTargets(s.scanTargets);
  } else {
    const legacy = s.textSources && typeof s.textSources === 'object' ? s.textSources : {};
    scanTargets = normalizeScanTargets({ ...legacy, attachments: true });
  }
  return { ...s, scanTargets, textSources: textSourcesOf(scanTargets) };
}

/** 저장 요청의 대상: scanTargets 우선, 없으면 이전 화면이 보내는 textSources */
function scanTargetsFromInput(input) {
  const i = input && typeof input === 'object' ? input : {};
  if (i.scanTargets && typeof i.scanTargets === 'object') return normalizeScanTargets(i.scanTargets);
  return migrateSettings({ textSources: i.textSources }).scanTargets;
}

function textSourcesOf(targets) {
  const t = normalizeScanTargets(targets);
  return { summary: t.summary, description: t.description, comments: t.comments };
}

/** settings 또는 scanTargets 객체 → 대상 객체 */
function targetsOf(settingsOrTargets) {
  const x = settingsOrTargets && typeof settingsOrTargets === 'object' ? settingsOrTargets : {};
  if (x.scanTargets || x.textSources) return migrateSettings(x).scanTargets;
  return normalizeScanTargets(x);
}

function isTargetOn(settingsOrTargets, target) {
  return targetsOf(settingsOrTargets)[target] !== false;
}

function textTargetsOn(settingsOrTargets) {
  const t = targetsOf(settingsOrTargets);
  return TEXT_TARGETS.filter((k) => t[k]);
}

function offTargets(settingsOrTargets) {
  const t = targetsOf(settingsOrTargets);
  return TARGETS.filter((k) => !t[k]);
}

function allTargetsOff(settingsOrTargets) {
  return offTargets(settingsOrTargets).length === TARGETS.length;
}

/** 두 설정의 대상이 다른지 (집계를 다시 만들어야 하는지) */
function targetsChanged(before, after) {
  const a = targetsOf(before);
  const b = targetsOf(after);
  return TARGETS.some((k) => a[k] !== b[k]);
}

/** 리졸버 거절 응답. target: 'attachments' | 'text' | 소스 이름 */
function targetOffResponse(target, extra = {}) {
  return { ok: false, code: TARGET_OFF, target, ...extra };
}

/**
 * 리졸버·에이전트 공용 거절 검사. 대상이 꺼져 있으면 거절 응답, 켜져 있으면 null.
 * kind: 'attachments' (첨부파일 스캔·상세) | 'text' (본문 대상이 모두 꺼졌을 때만 거절, 일부만 꺼지면 켠 소스만 스캔)
 */
function refuseIfTargetOff(settings, kind, extra = {}) {
  if (kind === 'attachments') return isTargetOn(settings, 'attachments') ? null : targetOffResponse('attachments', extra);
  if (kind === 'text') return textTargetsOn(settings).length ? null : targetOffResponse('text', extra);
  return null;
}

/**
 * 집계 다시 만들기 큐 이벤트 묶음. 설정에서 대상을 바꾸면 기존 집계(pii-scan)에서 끈 대상을 빼고
 * 다시 켠 대상을 넣기 위해 결과가 있는 이슈마다 집계만 다시 쓴다(파일·본문은 다시 스캔하지 않음).
 * gen: 설정 저장 시각. 그 사이 설정이 또 바뀌면 이전 작업은 멈춘다(새 작업이 이어 받음).
 */
function buildReaggregateBatches(issueIds, { gen = null, startIndex = 0 } = {}) {
  const ids = [...new Set((issueIds || []).map(String).filter((id) => /^[0-9]{1,19}$/.test(id)))];
  const events = ids.map((issueId, i) => ({
    body: { type: 'reaggregate', issueId, ...(gen ? { gen } : {}) },
    delayInSeconds: Math.min(MAX_DELAY_SECONDS, Math.floor((startIndex + i) / REAGGREGATE_SPACING.perIssues) * REAGGREGATE_SPACING.seconds),
  }));
  const batches = [];
  for (let i = 0; i < events.length; i += REAGGREGATE_BATCH) batches.push(events.slice(i, i + REAGGREGATE_BATCH));
  return batches;
}

/**
 * 첨부파일 생성 이벤트 → 큐 작업 body 또는 { skip: 이유 }.
 * 이유: no_attachment | target_off(첨부파일 대상 꺼짐) | unsupported | oversized
 */
function attachmentJobFromEvent(event, { settings = {}, supportedExtensions = [], maxSize = 5 * 1024 * 1024 } = {}) {
  const attachment = event && event.attachment;
  if (!attachment || !attachment.id) return { skip: 'no_attachment' };
  if (!isTargetOn(settings, 'attachments')) return { skip: TARGET_OFF };
  const ext = '.' + String(attachment.fileName || '').split('.').pop().toLowerCase();
  if (!supportedExtensions.includes(ext)) return { skip: 'unsupported', ext };
  if (parseInt(attachment.size, 10) > maxSize) return { skip: 'oversized' };
  return {
    body: {
      attachmentId: attachment.id,
      issueId: attachment.issueId,
      fileName: attachment.fileName,
      mimeType: attachment.mimeType,
      size: attachment.size,
    },
  };
}

/** 집계를 다시 만들 이슈를 찾는 JQL (결과 속성이 있는 이슈 전체) */
const REAGGREGATE_JQL = 'issue.property[pii-scan].status IS NOT EMPTY ORDER BY updated DESC';

module.exports = {
  TARGETS,
  TEXT_TARGETS,
  TARGET_OFF,
  MAX_REAGGREGATE_PAGES,
  REAGGREGATE_JQL,
  normalizeScanTargets,
  migrateSettings,
  scanTargetsFromInput,
  textSourcesOf,
  targetsOf,
  isTargetOn,
  textTargetsOn,
  offTargets,
  allTargetsOff,
  targetsChanged,
  targetOffResponse,
  refuseIfTargetOff,
  buildReaggregateBatches,
  attachmentJobFromEvent,
};
