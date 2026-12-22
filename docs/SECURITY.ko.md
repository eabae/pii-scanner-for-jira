# 보안

> English: [../SECURITY.md](../SECURITY.md) · 개인정보: [PRIVACY.ko.md](PRIVACY.ko.md) ·
> 위협 모델(영문): [threat-model.md](threat-model.md)

PII Scanner for Jira는 개인정보를 찾는 도구라서, 이 앱이 개인정보가 새거나 쌓이는 또 하나의 통로가 되지 않도록 만들었습니다.
이 문서는 지금 코드에 있는 통제를 설명하고, 항목마다 구현 파일을 가리킵니다.

## Runs on Atlassian: 외부 전송 없음

- Forge 앱입니다. 코드는 모두 Atlassian Forge에서 실행되고, 앱이 남기는 데이터는 Forge 호스팅 저장소나 Jira(이슈 속성·댓글)에만 있습니다.
- [`manifest.yml`](../manifest.yml)에 `permissions.external`(fetch·이미지·스크립트·프레임 도메인)도 `remotes`도 **없습니다**.
  앱은 Atlassian 밖의 서버를 부를 수 없고, 브라우저 화면도 앱 번들 밖에서 아무것도 불러오지 않습니다.
- 외부 분석·원격 측정·오류 수집 도구가 없습니다.

## Scope

| Scope | 쓰는 이유 |
| --- | --- |
| `read:jira-work` | 이슈·댓글·첨부파일·이슈 속성 읽기, JQL, 사용자 권한 확인(`/mypermissions`), 이슈·댓글·첨부파일 이벤트 받기 |
| `write:jira-work` | 스캔 결과를 이슈 속성에 쓰기, (선택) 알림 댓글, 사용자가 요청한 첨부파일 삭제, 관리자가 요청한 데모 이슈 만들기·지우기 |
| `read:jira-user` | 감사 로그·보고서의 accountId를 표시 이름으로 보여주기(볼 때 조회, 저장 안 함), 다운로드·삭제 규칙용 현재 사용자 그룹 조회(`/myself?expand=groups`)와 Jira 관리자의 그룹 검색(`/groups/picker`) |
| `storage:app` | 설정, 커스텀 룰, 감사 로그(Forge KVS 커스텀 엔티티), 데모 이슈 기록 |

관리자 수준 scope나 다른 Atlassian 제품 scope는 없습니다. Rovo 액션도 같은 scope를 씁니다.

## 누가 무엇을 할 수 있나 (서버에서 확인)

Custom UI 리졸버는 메인 화면·이슈 패널·관리자 화면이 함께 쓰므로 **리졸버마다 권한을 직접 확인합니다**. 화면에서 버튼을 숨기는 것만으로 막지 않습니다.

| 작업 | 서버 확인 | 호출 권한 |
| --- | --- | --- |
| 첨부파일 목록, 본문 결과 | 사용자 권한으로 검색·조회(볼 수 있는 이슈만) | `asUser` |
| 파일 스캔, 상세 보기(마스킹 값) | 사용자가 이슈를 볼 수 있고 **그 첨부파일이 그 이슈에 있는지**. 파일 이름은 화면 값이 아니라 Jira 값 | 다운로드 `asUser`, 결과 쓰기 `asApp` |
| 본문 스캔, 상세 보기 | 사용자가 이슈를 볼 수 있는지. 마스킹 값은 사용자가 읽을 수 있는 본문에서만 | 읽기 `asUser`, 결과 쓰기 `asApp` |
| 프로젝트 본문 전체 스캔 | 프로젝트 관리자·Jira 관리자 | 검색 `asUser` |
| 첨부파일 삭제 | 먼저 앱 규칙: Jira 관리자, 이슈가 속한 프로젝트의 관리자, 허용 그룹 구성원(결정 43). 아니면 파일마다 `action_not_allowed`로 거부하고 Jira 삭제를 **호출하지 않음**. 그다음 Jira의 첨부파일 삭제 권한 그대로(삭제 호출 자체를 사용자 권한으로) | `asUser` |
| 첨부파일 다운로드(단건·일괄 ZIP) | 같은 앱 규칙(결정 43) + 그 프로젝트에서 사용자가 볼 수 있는 이슈의 첨부파일인지. 일괄: `recordBulkDownload`가 거부하면 화면은 ZIP을 만들지 않음. 단건: `recordDownload`가 허용·기록해야 화면이 Jira 주소를 엶. 파일은 브라우저가 사용자 Jira 세션으로 받음 | `asUser` |
| 다운로드·삭제 허용 그룹 검색 | Jira 관리자(`ADMINISTER`) | `asUser` |
| 예외 지정·해제 | 첨부파일 삭제 권한(파일) 또는 이슈 편집 권한(본문), 관리자는 항상 | `asUser` 확인, `asApp` 쓰기 |
| 감사 로그, 준수 보고서, Rovo 감사 요약 | 프로젝트 보기 **그리고** (프로젝트 관리자 **또는** Jira 관리자) | `asUser` |
| 설정 변경 기록, 설정·커스텀 룰 변경 | Jira 관리자(`ADMINISTER`) | `asUser` 확인 |
| 커스텀 룰 패턴 보기 | Jira 관리자만(그 밖에는 패턴 없이 이름만) | — |
| 데모 데이터 만들기·지우기 | 프로젝트 보기 **그리고** (프로젝트 관리자 또는 Jira 관리자) **그리고** 이슈·첨부·댓글 생성(지우기는 이슈 삭제) 권한 | `asUser` |
| Rovo 액션 | 대화하는 사용자의 권한으로 Jira 호출. 예외 사유·감사 요약은 감사 로그 규칙을 따름 | `asUser` |

구현: [`src/index.js`](../src/index.js)(리졸버), [`src/audit.js`](../src/audit.js)(`canViewAudit`),
[`src/settings.js`](../src/settings.js)(`isJiraAdmin`), [`src/exceptions.js`](../src/exceptions.js)(`canManageException`),
[`src/demoData.js`](../src/demoData.js)(`demoPermissionProblem`), [`src/agent.js`](../src/agent.js).

`asApp`은 사용자가 없는 곳(이벤트 트리거·비동기 큐), 앱이 쓰는 이슈 속성·알림 댓글, 그리고 사용자가 다 볼 수 없는 본문의 건수를 셀 때만
씁니다(제한 댓글 때문에 저장되는 건수가 줄지 않게). 마스킹 값은 언제나 현재 사용자가 읽을 수 있는 내용에서만 만듭니다.

## 입력 검증

브라우저와 Rovo(사용자가 쓴 문장에서 온 값)에서 받은 값은 JQL·REST 경로·저장소 조회에 넣기 전에 검사합니다.

- 프로젝트 키 `^[A-Z][A-Z0-9_]{0,254}$`, 이슈 키 `^[A-Z][A-Z0-9_]{0,254}-[1-9][0-9]*$`, 숫자 ID `^[1-9][0-9]{0,18}$`, ISO 날짜
  — [`src/agentInput.js`](../src/agentInput.js). JQL은 검사를 통과한 값으로만 만들고, REST 경로는 값을 인코딩하는 Forge `route` 템플릿으로 만듭니다.
- 실행 방식·결과·예외 유형·스캔 대상·국가 팩·패턴 ID는 허용 목록으로 받고 모르는 값은 버립니다.
- 예외 사유: 필수, 200자, 제어 문자 제거, **스캐너가 개인정보를 찾으면 거절**.
- 커스텀 룰: 최대 3개, 이름 50자, 패턴 200자, 정규식은 컴파일되어야 하고 빈 문자열에 맞으면 안 됨.
- Rovo `check-text-for-pii`: 최대 50,000자.
- 파일 파싱 한도: 파일당 5MB, ZIP은 항목 1,000개·푼 크기 20MB·중첩 1단계·검사 파일 100개, 암호 걸린 파일은 열지 않음.
- CSV 내보내기는 `=`, `+`, `-`, `@`, 탭, CR로 시작하는 셀을 막습니다(수식 주입) — [`auditFormat.mjs`](../static/main/src/auditFormat.mjs).

## CSP

- 화면은 정적 Custom UI 번들 하나(`static/main/build`)입니다. Forge CSP를 풀지 않습니다(`permissions.content` 없음, 외부 스크립트·스타일·글꼴 없음).
- 실행 중 스타일 주입 없음: 스타일은 정적 CSS 파일뿐이고, AG Grid는 정적 CSS 테마, 아이콘 글꼴은 `data:` URL 대신 빌드할 때 파일로 뽑아 씁니다([결정 5](decisions.md)).
- `dangerouslySetInnerHTML`, `eval`을 쓰지 않습니다.

## 데이터 처리 통제

- **탐지된 값은 원문이든 마스킹이든 저장하지 않습니다**([결정 1](decisions.md)). 마스킹 값은 상세 보기를 열 때 만들어 응답으로만 보내고 브라우저 메모리에만 둡니다. [PRIVACY.ko.md](PRIVACY.ko.md) 참고.
- 감사 이벤트는 허용 필드만 골라 만들고, 오류는 **코드**만(예외 메시지 원문 없음), 커스텀 룰은 패턴 없이 이름만 남깁니다.
  이슈 속성의 파일·본문 결과도 허용 목록의 오류 코드만 저장합니다(`src/errorCodes.js`, 결정 40).
- Rovo 액션·MCP 도구 응답에는 키·ID·파일 이름·상태·건수만 넣고, 이슈 요약·설명·댓글·파일 내용은 넣지 않습니다(결정 37, `tests/agentResponseText.test.js`).
- 함수 로그에는 ID·키·파일 이름·상태·건수만 있고, 탐지 값이나 파일 내용은 없습니다.
- 알림 댓글은 유형과 건수만 씁니다(예: `Description: Resident registration no. (KR) 1 (values are not shown)`).

## 감사 로그

추가만 하는 Forge KVS 커스텀 엔티티 `audit-event`, 건수만, 기본 180일 보관(TTL + 매일 정리). 스캔(수동·일괄·재시도·상세·자동·백필·Rovo),
첨부파일 삭제·다운로드(`action_not_allowed` 거부 포함), 예외, 설정·커스텀 룰 변경(허용 그룹은 그룹 ID·이름만), 데모 데이터 만들기·지우기를 기록합니다. 이벤트를 고치는 코드 경로는 없습니다.

## 알려진 한계

- 앱이 쓴 이슈 속성은 이슈를 볼·편집할 수 있는 사람이 Jira REST API로 읽고 고칠 수 있습니다. 감사 로그는 앱을 통한 변경만 다룹니다.
- Jira 변경 이력에는 예전 요약·설명이 남고, 앱은 그것을 지울 수 없습니다.
- 다운로드·삭제 규칙(결정 43)은 PII Scanner 화면에만 적용됩니다. Jira 권한이 있는 사용자는 Jira 이슈 화면이나 REST API로 첨부파일을 직접 열거나 지울 수 있고, 그 다운로드는 앱 감사 로그에 남지 않습니다. 프로젝트 권한 스킴으로 관리하세요.
- 앱은 Atlassian accountId(감사 로그 실행자, 예외 지정자)를 저장하지만 개인 데이터 보고 API는 아직 호출하지 않습니다. [PRIVACY.ko.md](PRIVACY.ko.md#개인-데이터-보고) 참고.

## 취약점 신고

공개 이슈에 공격 방법이나 실제 개인정보를 쓰지 마세요.

1. 이 저장소에 내용 없이 `Security report` 제목으로 이슈를 열고 비공개 채널을 요청하거나, 저장소 호스트의 비공개 취약점 신고 기능이 켜져 있으면 그것을 씁니다.
2. 비공개 채널로 답하고, 영업일 5일 안에 접수를 확인하고, 수정·공개 일정을 함께 정합니다.

재현할 때는 [`samples/demo`](../samples/demo) 같은 가짜 데이터만 쓰세요.
