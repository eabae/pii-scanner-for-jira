// 첨부파일 목록 화면 응답 만들기 — 순수 함수 (tests/attachmentList.test.js)
// 메인 화면(프로젝트 전체)과 이슈 패널(이슈 하나)이 같은 모양을 쓴다.
// 스캔 상태는 이슈 속성(pii-scan)의 파일별 요약에서 읽는다. 탐지 값은 들어 있지 않다.

/**
 * @param {Array} issues Jira 이슈 (fields.attachment, fields.summary, properties[propertyKey])
 * @param {string} propertyKey 이슈 집계 속성 키 (pii-scan)
 * @returns {{ attachments: Array, issues: Array, perIssue: string[] }}
 */
function toAttachmentList(issues, propertyKey) {
  const list = Array.isArray(issues) ? issues : [];
  const attachments = [];
  for (const issue of list) {
    const files = issue?.properties?.[propertyKey]?.files || {};
    for (const att of issue?.fields?.attachment || []) {
      attachments.push({
        id: String(att.id),
        fileName: att.filename,
        mimeType: att.mimeType,
        size: att.size,
        created: att.created,
        author: att.author?.displayName || 'Unknown',
        issueId: String(issue.id),
        issueKey: issue.key,
        issueSummary: issue.fields?.summary,
        scanResult: files[String(att.id)] || { status: 'unscanned' },
      });
    }
  }
  // 이슈별 본문 스캔 결과 (건수만). 첨부파일이 없는 이슈도 본문 행을 보여주기 위해 따로 돌려준다.
  const issueList = list.map((issue) => ({
    id: String(issue.id),
    key: issue.key,
    summary: issue.fields?.summary,
    text: issue.properties?.[propertyKey]?.text || null,
  }));
  const perIssue = list.map((i) => `${i.key}:${(i.fields?.attachment || []).length}`);
  return { attachments, issues: issueList, perIssue };
}

module.exports = { toAttachmentList };
