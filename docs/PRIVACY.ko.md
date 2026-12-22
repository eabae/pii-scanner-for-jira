# 개인정보 처리

> English: [../PRIVACY.md](../PRIVACY.md) · 보안: [SECURITY.ko.md](SECURITY.ko.md)

PII Scanner for Jira가 무엇을 읽고, 무엇을 어디에 얼마나 저장하고, 무엇을 저장하지 않는지 정리합니다. 이 저장소의 코드를 기준으로 쓰며, 파일 링크는 구현 위치입니다.

**핵심 규칙: 탐지된 값은 원문이든 마스킹이든 저장하지 않습니다**([결정 1](decisions.md)). 앱은 상태와 유형별·위험도별 건수만 남깁니다.

## 데이터 흐름

```mermaid
flowchart LR
  subgraph Jira["Jira Cloud (사이트)"]
    A["첨부파일"]
    T["요약·설명·댓글"]
  end
  subgraph Forge["PII Scanner (Forge, Runs on Atlassian, 외부 전송 없음)"]
    X["텍스트 추출<br/>(메모리)"]
    S["개인정보 탐지<br/>체크섬 + 문맥어"]
    C["유형별·위험도별<br/>건수"]
    V["탐지 값<br/>원문 + 마스킹"]
  end
  P["이슈 속성<br/>상태 + 건수"]
  L["감사 로그 (Forge 저장소)<br/>건수·ID·파일 이름"]
  N["(선택) 알림 댓글<br/>유형 + 건수"]
  D["상세 보기<br/>마스킹 값,<br/>브라우저 메모리만"]
  Z["버림<br/>함수가 끝나면"]

  A --> X
  T --> X
  X --> S
  S --> C
  S --> V
  C --> P
  C --> L
  C --> N
  V -. "요청할 때, 원본을 읽을 수<br/>있는 사용자에게만" .-> D
  V --> Z
```

발표·영상용 그림: [brand/data-flow.svg](brand/data-flow.svg)

## 읽는 것

| 데이터 | 언제 | 어떻게 |
| --- | --- | --- |
| 첨부파일(지원 형식, 5MB 이하) | 첨부파일이 올라올 때(자동), 사용자가 스캔할 때 | 함수 메모리로 내려받아 텍스트 추출·스캔 후 버림 |
| 이슈 요약·설명·댓글(댓글 최대 1,000개) | 이슈 생성, 요약·설명 수정, 댓글 생성·수정·삭제, 사용자 스캔 | 메모리로 읽어 스캔 후 버림 |
| Rovo 액션 `check-text-for-pii`로 받은 텍스트 | 사용자·에이전트가 요청할 때 | 메모리에서 스캔, 저장하지 않음 |
| accountId와 표시 이름 | 감사 로그·보고서·예외 화면 | 표시 이름은 볼 때 조회하고 저장하지 않음 |

작업 로그, 사용자 정의 필드, 변경 이력, 다른 Atlassian 제품은 읽지 않습니다.

공개 범위가 그룹·프로젝트 역할로 제한된 댓글은 자동으로 검사하지 않습니다. Forge는 앱이 `read:restricted-comment-event:jira` 같은 scope를 요청하지 않으면 이런 댓글의 이벤트를 보내지 않고, 이 앱은 요청하지 않습니다([Jira events: Comment events](https://developer.atlassian.com/platform/forge/events-reference/jira/)). 이슈 본문을 다시 검사할 때 앱이 읽을 수 있는 범위에서만 건수에 반영됩니다.

## 저장하는 것

| 위치 | 키·엔티티 | 내용 | 들어 있는 개인정보 |
| --- | --- | --- | --- |
| Jira 이슈 속성 | `pii-scan-file-<attachmentId>` ([scanService.js](../src/scanService.js)) | 상태, 패턴·위험도별 건수, 오류·경고 코드, 스캔 시각, **파일 이름**, 재업로드 증감 건수, 검사 기준 지문 | 파일 이름(이름 자체에 사람 이름이 있을 수 있음) |
| Jira 이슈 속성 | `pii-scan-text` ([issueText.js](../src/issueText.js)) | 소스별(요약·설명·탐지가 있는 댓글) 상태·건수·스캔 시각·댓글 ID, 검사 기준 지문 | 없음 |
| Jira 이슈 속성 | `pii-scan` (JQL 인덱스) | 가장 나쁜 상태, 합계, 높음 건수, 패턴 ID, 위 파일별 요약, 현재 예외 | 파일 이름, 예외 지정자 **accountId**와 사유 |
| Jira 이슈 속성 | `pii-scan-versions` ([reuploadDiff.js](../src/reuploadDiff.js)) | **파일 이름**마다 최근 3개 파일의 첨부파일 ID·유형별 건수·스캔 시각 | 파일 이름 |
| Jira 이슈 속성 | `pii-scan-exceptions` ([exceptions.js](../src/exceptions.js)) | 예외 유형, **사유**(200자, 저장 전에 스캔해 개인정보가 있으면 거절), 지정자 **accountId**, 시각, 그때 건수 | accountId, 사유는 자유 텍스트 |
| Jira 이슈 속성 | `pii-scan-comment` ([commentAdf.js](../src/commentAdf.js)) | 이 앱의 이슈 본문 알림 댓글 ID·상태(경고/해결)·표시한 건수의 해시 | 없음 |
| Jira 댓글(선택, 관리자 설정) | — | "개인정보 탐지" 알림: 소스 또는 파일 이름, 유형·건수·위험도 | 파일 이름 |
| Forge KVS 커스텀 엔티티 | `audit-event` ([auditEvent.js](../src/auditEvent.js)) | 시각, 프로젝트 키, 이슈 키·ID, 첨부파일 ID, **파일 이름**, 실행자 **accountId**(또는 `app/auto`), 실행 방식, 결과, 유형·위험도별 건수, 오류 코드, 예외 유형, 설정 변경(팩·패턴·대상·댓글 옵션, 커스텀 룰 이름·종류·위험도) | accountId, 파일 이름, 커스텀 룰 이름 |
| Forge KVS | `settings` ([settings.js](../src/settings.js)) | 팩, 끈 패턴, 스캔 대상, 댓글 옵션, 마지막 변경 시각 | 없음 |
| Forge KVS | `policy-baseline` ([policyState.js](../src/policyState.js)) | 이 기능을 처음 쓸 때의 검사 기준 지문과 시각 | 없음 |
| Forge KVS | `custom-rules` ([customRules.js](../src/customRules.js)) | 룰 이름·종류·**패턴**·위험도·켜짐·만든 시각 | 키워드 룰에는 관리자가 입력한 사람 이름 같은 식별자가 들어갈 수 있음. 패턴은 Jira 관리자에게만 보여 주고 감사 로그에 남기지 않음 |
| Forge KVS | `demo-issues:<프로젝트 키>` ([demoData.js](../src/demoData.js)) | 앱이 만든 데모 이슈의 ID·키와 만든 시각 | 없음 |
| 브라우저 localStorage | — ([lastView.mjs](../static/main/src/lastView.mjs)) | 메인 화면의 마지막 프로젝트 키와 탭 | 없음 |

### 저장하지 않는 것

- **탐지된 값(원문·마스킹)**: 이슈 속성, 댓글, 감사 로그, 준수 보고서, Rovo 응답, Forge 저장소, 로그 어디에도 없습니다.
- 상세 보기의 마스킹 값(예: `90****-*******`)은 볼 때 파일·본문을 다시 스캔해 그 응답으로만 보내고 브라우저 메모리에만 둡니다. 창을 닫으면 사라집니다. 현재 사용자가 읽을 수 있는 내용에서만 만듭니다.
- 파일 내용, 추출한 텍스트, 이슈 본문, `check-text-for-pii`로 받은 텍스트.
- 표시 이름·이메일(accountId만 저장, 이름은 볼 때 조회).
- 감사 로그의 커스텀 룰 패턴(이름·종류·위험도만)과 예외 사유.

## 저장된 데이터를 누가 보나

- 이슈 속성은 이슈에 딸린 데이터입니다. 앱은 그 이슈를 볼 수 있는 사용자에게 보여 주고, 이슈를 볼 수 있는 사람은 Jira REST API로도 읽을 수 있습니다.
  파일 이름, 예외 지정자, 예외 사유도 포함됩니다. Rovo `get-exceptions`는 사유를 프로젝트 관리자·Jira 관리자에게만 돌려줍니다.
- 감사 로그·준수 보고서: 프로젝트를 볼 수 있는 프로젝트 관리자·Jira 관리자. 설정 변경 기록: Jira 관리자.
- **Rovo에게 묻기** 버튼은 사용자 본인의 Rovo 채팅에 질문을 넣습니다. 질문에는 프로젝트 키, 이슈 키, 파일 이름, 기간, 개인정보 유형 이름, 건수만 들어가고
  탐지 값은 들어가지 않습니다. 대화는 앱이 아니라 Atlassian Rovo의 데이터 처리 방식에 따라 보관됩니다.
- 함수 로그(Atlassian 개발자 콘솔, 앱 개발자가 봄): 이슈·첨부파일 ID, 프로젝트 키, 파일 이름, 상태, 건수, 오류 코드. 탐지 값은 없습니다.

## 보관과 삭제

| 데이터 | 보관 |
| --- | --- |
| 감사 이벤트 | 기본 180일(`AUDIT_RETENTION_DAYS`, 1~3,650). 이벤트별 TTL + 매일 정리 |
| 이슈 속성 | 이슈가 있는 동안. 스캔할 때마다 다시 씀. 앱으로 첨부파일을 지우면 그 속성도 지우고, 이슈를 지우면 모두 사라짐 |
| 예외 | 사용자가 해제하거나, 다시 스캔해 건수가 늘어 자동 해제되거나, 첨부파일·이슈가 지워질 때까지 |
| 설정, 커스텀 룰, 데모 기록 | 바꾸거나 지울 때까지(데모 데이터를 지우면 기록도 지움) |
| 상세 보기의 마스킹 값 | 브라우저 메모리, 창을 닫을 때까지 |

**앱을 제거하면** Forge 호스팅 저장소(설정, 커스텀 룰, 감사 로그, 데모 기록)는 먼저 소프트 삭제되고 Atlassian 보관 기간이 지나면 지워집니다.
Atlassian의 [Forge 호스팅 저장소 데이터 수명 주기](https://developer.atlassian.com/platform/forge/storage-reference/hosted-storage-data-lifecycle/) 문서는
현재 제거 후 저장소 보관 기간을 28일, 복구 요청은 21일 이내로 적고 있습니다. 이슈 속성과 알림 댓글은 이슈에 있는 Jira 데이터라 제거 후에도 **남습니다**.
Jira 관리자가 이슈 속성 REST API(`pii-scan`으로 시작하는 키)와 댓글 삭제로 지울 수 있습니다.

## 데이터 위치(Data residency)

- 외부 전송도 리모트도 없습니다. 앱이 남기는 것은 Jira(이슈 속성·댓글) 아니면 Forge 호스팅 저장소(KVS, 커스텀 엔티티)에 있습니다.
- Atlassian [Forge data residency](https://developer.atlassian.com/platform/forge/data-residency/) 문서에 따르면 영구 Forge 호스팅 저장소는 모두 data residency를 지원하고,
  in-scope End-User Data를 Forge 호스팅 저장소에만 두는 앱은 추가 설정 없이 `PINNED` 자격이 됩니다. 따라서 앱 데이터는 Jira 사이트 위치를 따라야 합니다.
  실제 설치에서 표시되는 `PINNED` 상태는 아직 확인하지 않았습니다.
- 이 앱의 in-scope End-User Data: 파일 이름, 예외 사유, accountId, 커스텀 룰 패턴, 이슈·첨부파일 ID와 키. 범위 밖: 설정, 건수.

## 개인 데이터 보고

앱은 Atlassian **accountId**(감사 로그 실행자, 예외 지정자)를 저장합니다.
Atlassian [Forge 앱 사용자 개인정보 가이드](https://developer.atlassian.com/platform/forge/user-privacy-guidelines/)는 개인 데이터를 저장하는 앱이
개인 데이터 보고 API(scope `report:personal-data`, Forge `privacy.reportPersonalData`)로 저장한 accountId를 주기적으로 보고하고,
Atlassian이 계정을 `closed`로 알려 주면 그 데이터를 지워야 한다고 합니다.

**현재 상태: 이 빌드에는 구현하지 않았습니다.** 필요한 작업([결정 26](decisions.md)):

1. `report:personal-data` scope 추가. scope가 바뀌므로 사이트마다 업그레이드 승인(`forge install --upgrade`)이 필요합니다.
2. 매주 도는 `scheduledTrigger`: 감사 로그(시간 인덱스 전체 조회)와 예외 기록에서 accountId를 모아 90개씩 보고.
3. `closed` 계정: 감사 이벤트의 실행자와 예외 기록의 지정자를 바꿈. 예외 기록은 여러 이슈의 이슈 속성에 흩어져 있어,
   새 인덱스 속성을 두거나 PII Scanner 결과가 있는 이슈를 모두 훑어야 찾을 수 있습니다.
4. 테스트, Atlassian 시험용 accountId로 실제 사이트 확인.

추정: 약 1.5~2일. 그 전까지 감사 로그의 실행자 ID는 보관 기간(기본 180일)까지만 남고, 예외 지정자 ID는 예외가 해제되거나 이슈가 지워질 때까지 남습니다.

## 데모 데이터

관리자 설정의 "데모 데이터 만들기"는 [`samples/demo`](../samples/demo)의 **가짜** 값(예: `900101-1234568`, `4111-1111-1111-1111`, `test@example.com`)만
들어 있는 샘플 이슈를 만듭니다. 이슈는 버튼을 누른 관리자 이름으로 만들어지고, 감사 로그에는 값이 아니라 이슈 키와 파일 수만 남습니다.

## 문의

개인정보 관련 질문이나 앱이 저장한 데이터에 관한 요청은 이 저장소에 이슈를 열어 주세요(개인정보는 쓰지 마세요). 비공개 채널은 [SECURITY.ko.md](SECURITY.ko.md#취약점-신고)를 보세요.
