/**
 * 첨부파일 생성 이벤트 트리거
 * avi:jira:created:attachment → 비동기 큐로 스캔 작업 전달
 * 첨부파일 스캔 대상이 꺼져 있으면 큐에 넣지 않는다 (결정 15).
 */
import { Queue } from '@forge/events';
import { getSupportedExtensions } from './parsers';
import { getSettings } from './settings';
import { textJobFromEvent, enabledSources } from './issueText';
import { attachmentJobFromEvent } from './scanTargets';

const scanQueue = new Queue({ key: 'pii-scan-queue' });

export const handler = async (event) => {
  const { attachment } = event || {};
  if (!attachment || !attachment.id) {
    console.error('No attachment in event payload');
    return;
  }

  console.log(`[PII Scanner] Attachment created: ${attachment.fileName} (${attachment.mimeType}, ${attachment.size} bytes) on issue ${attachment.issueId}`);

  // 대상 꺼짐·지원하지 않는 형식(파서 목록과 항상 일치)·5MB 초과는 건너뛴다
  const job = attachmentJobFromEvent(event, { settings: await getSettings(), supportedExtensions: getSupportedExtensions() });
  if (job.skip) {
    console.log(`[PII Scanner] Skipping attachment ${attachment.id}: ${job.skip}${job.ext ? ` (${job.ext})` : ''}`);
    return;
  }

  const { jobId } = await scanQueue.push({ body: job.body });
  console.log(`[PII Scanner] Queued scan job: ${jobId} for ${attachment.fileName}`);
};

/**
 * 이슈 본문 이벤트 트리거
 * avi:jira:created:issue / updated:issue / commented:issue / deleted:comment → 큐 (type: 'text')
 * - 매니페스트에서 ignoreSelf 필터로 앱이 일으킨 이벤트(앱 댓글, 속성 쓰기)를 거른다.
 * - textJobFromEvent가 selfGenerated, 앱 작성 댓글, 요약·설명 외 수정, 끈 스캔 대상을 한 번 더 거른다.
 */
export const textHandler = async (event) => {
  const settings = await getSettings();
  const job = textJobFromEvent(event, { enabled: enabledSources(settings) });
  if (!job) {
    console.log(`[PII Scanner] Text event ignored: ${event?.eventType} issue=${event?.issue?.id}`);
    return;
  }
  const { jobId } = await scanQueue.push({ body: { type: 'text', ...job } });
  console.log(`[PII Scanner] Queued text scan ${jobId}: issue=${job.issueId} reason=${job.reason} changed=${job.changed.join(',')}`);
};
