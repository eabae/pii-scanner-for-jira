# 설계 결정 기록

PII Scanner for Jira를 만들면서 내린 결정과 그 이유입니다. 새 결정은 위에 추가합니다.

---

## 44. 데모 데이터는 Forge development 환경에서만 (staging·production에서는 화면에서 숨기고 서버에서 거절)

**결정**
- 결정 27의 데모 데이터(관리자 설정에서 가짜 샘플 이슈 만들기·지우기)는 **development 환경 전용**으로 줄인다. staging·production에서는 끈다(오너 결정). development에서는 지금처럼 동작한다(개발·데모 영상 촬영용).
- **서버**: 리졸버 `getDemoStatus`·`createDemoData`·`removeDemoData`는 맨 앞에서 `src/devOnly.js`의 `demoDevOnlyError(context)`를 부른다. 리졸버 `context.environmentType`이 `'DEVELOPMENT'`가 아니면 Jira를 부르지 않고 `{ ok: false, code: 'demo_dev_only' }`를 돌려준다(화면 문장 en/ko `errors.demo_dev_only`). 판별 `isDevelopmentEnv`는 순수 함수(테스트 `tests/devOnly.test.js`). 값이 없거나 모르는 값, 읽기 중 예외는 모두 거절.
- **근거**: `@forge/resolver` 문서(https://developer.atlassian.com/platform/forge/runtime-reference/forge-resolver/)의 `define` 콜백 `context` 타입에 `environmentId`·`environmentType: string`("The name of the environment where the component is deployed")이 있다. `@forge/api`의 `getAppContext()` 예시도 `environmentType`을 `'DEVELOPMENT'`로 보여 준다. 화면 쪽 값(결정 32)과 같은 대문자 표기로 맞춘다.
- **설정 화면**: `index.js`가 이미 받은 `isDevelopmentContext(ctx)`(결정 32) 값을 `Settings`에 `devMode`로 넘기고, development가 아니면 "Demo data" 메뉴와 화면을 그리지 않는다.
- **시작 안내 카드**(메인 화면 첫 화면, `main.start.*`): 3단계는 development에서만 "Try it with demo data"(`main.start.demo.*`)이고, 그 밖에서는 "Try it with a file"(`main.start.file.*`: 가짜 개인정보를 넣은 파일을 이슈에 첨부하면 자동 검사, 예시는 저장소 `samples/`)로 바꾼다.
- **문서**: 심사위원 시험 절차(README·README.ko·devpost)는 production 설치 후 `samples/demo` 파일 첨부, 또는 데모 영상(https://youtu.be/tk3Gto4zyZA)으로 바꾼다.

**이유**
- 데모 데이터는 고객 사이트에 앱 이름으로 이슈·첨부·댓글을 쓰는 기능이다. 관리자만 쓰고 지울 대상을 엄격히 맞추지만(결정 27·41), 운영 앱에 넣으면 잘못 누르거나 지우기가 덜 된 경우의 위험이 이득보다 크다. 심사위원은 영상과 샘플 파일로 같은 결과를 볼 수 있다.
- 메뉴를 숨기는 것만으로는 통제가 아니다(결정 6·43): 리졸버는 같은 번들이 공유하므로 서버에서 다시 막는다.

**대가**
- production에서 "한 번에 전체 기능 보기"가 없어져, 심사위원이 파일을 직접 받아 첨부해야 한다(몇 분 더 걸린다).
- staging에서 데모 흐름을 시험할 수 없다. 필요하면 development에서 시험한다.
- 데모 데이터 코드(`demoData.js`·`demoService.js`·`demoFiles.js`)와 `write:jira-work` 용도 설명은 그대로 남는다(development에서 쓰므로). production 번들에도 샘플 파일 묶음이 들어 있다.
- 이전에 production에서 만든 데모 이슈가 있다면 앱으로는 지울 수 없다. Jira에서 `labels = pii-scanner-demo` 같은 검색으로 직접 지운다.

---

## 43. 앱 안 첨부파일 다운로드·삭제는 Jira 관리자·프로젝트 관리자·허용 그룹만 (Jira 권한에 더해)

**결정**
- **규칙**: 앱 화면(개인정보 탐지 탭·이슈 패널)의 첨부파일 다운로드(단건·일괄 ZIP)와 삭제(행별·일괄)는 **Jira 관리자(`ADMINISTER`) 또는 이슈가 속한 프로젝트의 관리자(`ADMINISTER_PROJECTS`) 또는 관리자 설정의 허용 그룹 구성원**만 쓸 수 있다. 기존 Jira 권한 확인(asUser 삭제·다운로드, 이슈 보기)은 그대로 두고 그 위에 더한다 → 범위를 좁히기만 한다.
- **설정**: 관리자 설정 "PII Scanner에서 다운로드·삭제" 절. 기본 규칙 설명 + Jira 그룹 검색(`/rest/api/3/groups/picker`, 리졸버 `searchGroups`, Jira 관리자만)으로 추가·삭제(최대 20개). `settings.fileActionGroups`에 `{ groupId, name }`만 저장(@forge/kvs `settings`). 이 값을 보내지 않은 저장 요청(이전 화면)은 저장된 그룹을 그대로 둔다. 설정 변경 감사 기록(`settings.update`의 details)에 그룹 ID·이름만 남긴다. 검사 기준 지문(결정 36)에는 넣지 않는다(탐지 결과와 무관).
- **판정 함수 하나**: `src/fileActions.js`의 `createFileActionChecker`(순수, Jira 호출 주입) + `settings.js`의 `fileActionChecker()`. asUser `mypermissions?projectKey=…&permissions=ADMINISTER,ADMINISTER_PROJECTS`, 허용 그룹이 있을 때만 asUser `/myself?expand=groups`. 그룹은 **ID로** 맞춘다(같은 이름의 다른 그룹 방지, ID 없는 응답만 이름). 조회 결과는 **요청 하나 안에서만** 캐시(프로젝트별, 그룹은 한 번). 조회가 실패하면 거부(닫힌 쪽).
- **서버 강제**:
  - `deleteAttachments`: 이슈를 asUser로 읽어 프로젝트를 Jira 값으로 정한 뒤 판정. 허용되지 않으면 파일마다 `action_not_allowed`, **Jira DELETE를 호출하지 않는다**(`deleteAttachmentsBatch`의 `isAllowed`). 감사 로그는 기존 `delete_failed` + 오류 코드 `action_not_allowed`(결과 `error`).
  - `recordBulkDownload`: 소속 확인 뒤 판정. 거부하면 확인된 파일마다 `download_denied`(결과 `error`, 트리거 `download`, 코드 `action_not_allowed`, fileCount)를 남기고 `ok:false` → 화면은 ZIP을 만들지 않는다(결정 35 흐름 그대로).
  - **단건 다운로드**(새 리졸버 `recordDownload`): 화면이 `router.open` 전에 부른다. asUser로 이슈·첨부파일 소속 확인 → 판정 → 허용이면 `downloaded`(fileCount 1) 기록 후 `ok:true`, 거부면 `download_denied` 기록 후 `ok:false`. 화면은 `ok`일 때만 연다. 기록에 실패해도 열지 않는다(`audit_record_failed`).
- **화면**: `getFileActionAccess`(페이지는 projectKey, 이슈 패널은 issueId → asUser로 프로젝트)로 받은 값으로 행별 다운로드·삭제, 도구 막대 일괄 삭제·일괄 다운로드 버튼을 끈다. 거부가 확인되면 툴팁 "Only Jira admins, project admins and allowed groups can download or delete files in PII Scanner". 조회 중에도 꺼 둔다. 서버가 `action_not_allowed`를 돌려주면 화면 값도 거부로 바꾼다.
- **Rovo/MCP**: 액션 6개에 다운로드·삭제가 없다(테스트로 확인). 추가하면 같은 판정을 써야 한다.
- **scope**: 새로 필요 없음. `/myself`, `/groups/picker` 모두 기존 `read:jira-user`, `mypermissions`는 `read:jira-work`.

**이유**
- 이 앱의 목록은 "어느 파일에 개인정보가 있는지"를 한눈에 보여준다. Jira 첨부파일 권한은 보통 프로젝트 구성원 대부분에게 있어, 앱이 그대로 두면 일반 사용자가 위험한 파일만 골라 일괄로 받거나 지울 수 있다(threat-model T16). 조치는 책임자(관리자)와 관리자가 지정한 그룹(예: 개인정보 담당)에게 맡긴다.
- 화면에서 버튼만 숨기는 것은 통제가 아니다(결정 6·12): 리졸버가 공유되므로 서버에서 다시 판정한다.
- 단건 다운로드는 브라우저가 Jira 주소를 직접 열어 서버가 막을 수 없었다. 사전 확인 리졸버를 거치게 해 앱 화면 경로를 막고 감사 기록도 남긴다(그동안 단건 다운로드는 기록이 없었다).
- 그룹은 프로젝트마다 다르게 두지 않았다(설정이 단순하고, 프로젝트 관리자는 기본 허용이므로).

**대가**
- **앱 화면만** 통제한다. Jira 권한이 있는 사용자는 Jira 이슈 화면·REST API로 첨부파일을 직접 받거나 지울 수 있고, 그 다운로드는 앱 감사 로그에 없다 → 프로젝트 권한 스킴으로 관리(SECURITY·threat-model T16·README 한계에 적음). 허용된 단건 다운로드 주소는 평범한 Jira 주소다.
- 다운로드·삭제마다 Jira 조회가 1~2번 늘고, 단건 다운로드는 리졸버 왕복 뒤에 새 탭이 열린다. 브라우저가 사용자 동작으로 보지 않아 팝업을 막을 수 있다(배포 뒤 확인, 막히면 안내 줄에 오류).
- 이전에는 쓰던 일반 사용자가 버튼이 꺼진 것을 보게 된다. 관리자가 허용 그룹을 추가해야 한다.
- 그룹 이름은 설정·감사 로그에 남는다(개인 이름이 든 그룹이면 그대로 보인다).

---

## 42. SheetJS(xlsx)는 npm 대신 공식 CDN tarball 0.20.3을 쓴다

**결정**
- `package.json`의 `xlsx`를 `https://cdn.sheetjs.com/xlsx-0.20.3/xlsx-0.20.3.tgz`로 바꿨다. `package-lock.json`에 `resolved`와 `integrity`(sha512)가 고정돼 `npm ci`가 같은 파일만 받는다.
- 코드(`src/parsers/xlsx.js`)는 그대로(`XLSX.read`, `sheet_to_json`). 검증: 루트 `npm test`, `scripts/verify-demo-samples.js`(18개 샘플 기대 건수 일치, xlsx·zip 안의 xlsx·재업로드 xlsx 포함), BIFF8(.xls) 쓰기·읽기 확인.
- `npm audit --omit=dev`에서 high가 사라졌다(남은 것은 moderate, `@forge/egress` 경로 등).
- threat-model T11에 출처·이유와 남은 위험을 적었다.

**이유**
- npm 레지스트리의 `xlsx`는 0.18.5에서 멈췄고, 프로토타입 오염(GHSA-4r6h-8v6p-xvw6, 0.19.3에서 수정)과 ReDoS(GHSA-5pgg-2g8v-p4x9, 0.20.2에서 수정) 권고가 있다. 이 앱은 신뢰할 수 없는 첨부파일을 이 라이브러리로 연다. SheetJS는 새 버전을 자체 CDN으로만 배포한다.

**대가**
- `npm audit`·Dependabot류 도구가 CDN 버전의 새 권고를 알려 주지 않는다. SheetJS 릴리스를 직접 확인해 URL을 올려야 한다.
- 설치할 때 `cdn.sheetjs.com`에 접근할 수 있어야 한다(런타임은 아님 — 번들에 들어가므로 egress 없음).

---

## 41. 데모 이슈: 새 알림 댓글은 데모 작업 하나만 달고, 지우기 기록은 실제로 지운 것만 뺀다

**결정**
- **댓글 하나**: 데모 이슈는 만들자마자 `created`·`commented` 트리거 작업과 데모 본문 작업(`demoTextJobs`, `reason: 'demo'`)이 같은 이슈를 거의 동시에 스캔한다. 모두 `pii-scan-comment` 기록을 읽기 전에 "댓글 없음"으로 보고 새로 달 수 있었다(결정 29 "대가"). 그래서 **새로 다는 작업을 데모 작업 하나로 정했다**: `allowTextCommentCreate`(`src/demoData.js`, 순수 함수) — 데모 작업은 새로 달고, 데모 라벨(`pii-scanner-demo`)이 붙은 이슈의 자동(트리거) 작업은 고쳐 쓰기만 한다(`allowCreate=false`). 수동 스캔·일반 이슈는 그대로. 본문 조회에 `labels` 필드를 더했다(저장하지 않음).
  - 점검 보고서는 "데모 작업을 고쳐 쓰기만"으로 제안했지만, 그러면 새로 다는 쪽이 트리거 작업 여러 개(생성 + 댓글마다)가 되어 경쟁이 남는다. 트리거가 오지 않으면(ignoreSelf) 댓글이 아예 없다. 반대로 새로 다는 작업을 데모 작업 하나(지연 20초)로 두면 동시에 몇 개가 돌아도 새 댓글은 하나다.
- **지우기 기록**: 예전에는 JQL 검색에 안 나온 이슈를 기록에서 뺐다. 방금 만든 이슈는 인덱스가 늦어 검색에 없을 수 있고, 그러면 버튼으로 다시 지울 수 없었다. 이제
  - 기록에서는 **DELETE 성공·404(이미 없음)만** 뺀다(`remainingDemoRecord`). 실패·확인 못 함은 남긴다.
  - 기록에 있는데 검색에 없는 이슈(`recordedNotFound`)는 하나씩 사용자 권한으로 읽어, 라벨·접두어·기록이 모두 맞으면 지우고(결정 27·T10과 같은 조건), 404면 기록에서 뺀다. 라벨이나 접두어가 없어진 이슈는 지우지 않고 기록에서만 뺀다.
  - 상태 건수와 "만들기" 막기에도 검색에 아직 없는 기록을 센다 → 만든 직후에도 "지우기"를 누를 수 있고, 두 번 만들지 않는다.
  - 만들 때 기존 기록과 합친다(`mergeDemoRecord`, 최대 20개) → 못 지운 이전 기록을 잃지 않는다.

**이유**
- 심사위원의 첫 화면(데모 이슈)에 경고 댓글이 두 개 보이면 "이슈당 하나"(결정 29) 설명과 어긋난다.
- 심사 마지막 단계가 "데모 데이터 지우기"다. 일부가 남아 버튼으로 못 지우면 정리할 방법이 없다.

**대가**
- 데모 라벨을 사람이 일반 이슈에 붙이면, 그 이슈의 자동 스캔은 새 알림 댓글을 달지 않는다(수동 스캔은 단다).
- 데모 작업이 실패하면(요청 한도 재시도 초과) 데모 이슈에 알림 댓글이 없을 수 있다. 다음 수동 스캔이 단다.
- 지우기가 기록에만 있는 이슈마다 조회를 한 번 더 한다(데모 이슈는 4개).

---

## 40. 결과(이슈 속성)에 저장하는 오류는 허용 목록의 코드로 줄인다

**결정**
- `src/errorCodes.js`(순수 함수)의 `toStoredError(error, fallback)`: 허용 목록(`STORED_ERROR_CODES` — 다운로드·조회 실패, 파일 형식·추출 코드, `parse_error`, `scan_failed` 등)에 있는 코드만 `code` 또는 `code (상태)` 모양으로 남기고, 그 밖(예외 원문, 모르는 코드)은 `fallback`(기본 `scan_failed`)으로 바꾼다.
- 적용: 파서 예외(`parsers/index.js`, fallback `parse_error`), 파일 결과(`toFileSummary` — `pii-scan-file-*`·집계 `pii-scan`), 큐 예외(`queue.js`의 오류 결과), 이슈 본문 오류 결과(`buildTextResult` — `pii-scan-text`), 수동 스캔·상세 보기 리졸버의 예외 응답.
- 감사 로그는 전처럼 `auditEvent.toErrorCode`로 코드만 남긴다.
- 화면 `describeError`: 번역이 없고 코드 모양도 아닌 값(이 변경 전에 저장된 예외 원문)은 "스캔을 마치지 못했습니다"로 보여 준다.
- threat-model T1 문구("error messages are reduced to allow-listed codes before they are stored…")를 이 동작에 맞췄다.

**이유**
- 감사 로그는 코드로 줄였지만 파일 속성에는 라이브러리 예외 원문이 그대로 저장됐다. 파서 예외는 파일 일부(셀 값·XML 조각)를 메시지에 담을 수 있어 결정 1과 T1에 어긋난다.
- 접두어만 보는 방식(`toErrorCode`)은 "end of data …" 같은 문장도 코드로 볼 수 있다. 저장하는 쪽은 허용 목록이 안전하다.

**대가**
- 새 오류 코드를 만들면 허용 목록과 en/ko 문장에 함께 넣어야 한다(테스트 `tests/errorCodes.test.js`가 en 문장을 확인). 빠뜨리면 `scan_failed`로 저장된다.

---

## 39. 목록 조회 실패는 코드로 돌려주고 화면이 번역한다(서버 원문을 보여 주지 않는다)

**결정**
- `getProjects`는 `projects_failed`, 프로젝트 이슈 검색(`searchProjectIssues`)은 `search_failed`, 목록 리졸버의 예외는 `list_failed`, 잘못된 키는 `invalid_project`·`issue_not_found`를 `code`(같은 값을 `error`에도)로 돌려준다. Jira 응답 본문과 예외 메시지는 응답에 넣지 않고, 로그에는 상태 코드만 남긴다.
- 화면(`App.jsx`)은 `listErrorMessage(data, fallback)`으로 `errors.<code>`(en/ko)를 보여 주고, 모르는 코드나 호출 예외는 `errors.projects_failed`·`errors.list_failed` 문장을 쓴다.

**이유**
- "프로젝트 조회 실패: 403 {…}"처럼 한국어 문장과 Jira 응답 JSON이 영어 사용자(심사위원)에게 그대로 보였다. 다른 리졸버는 이미 code + i18n을 쓰므로 여기만 달랐다.

**대가**
- 화면에서는 원인(상태 코드)이 안 보인다. 개발할 때는 `forge logs`로 본다.

---

## 38. 5MB를 넘는 첨부파일은 받기 전에 Jira 메타데이터 크기로 거른다

**결정**
- `scanFile(attachmentId, fileName, { size })`가 다운로드 **전에** `sizeExceeded(size)`(`src/parsers/index.js`, 상한 `MAX_FILE_SIZE` 5MB)를 확인하고, 넘으면 받지 않고 `{ status: 'unscannable', error: 'size_exceeded' }`로 끝낸다. 결과는 다른 검사 불가와 같이 저장·감사 기록된다.
- 크기를 넘기는 곳: 수동 스캔·상세 보기(`viewableAttachment`가 Jira에서 읽은 `att.size`를 돌려준다), Rovo `scan-attachment`(`att.size`), 큐(자동 업로드 이벤트 본문의 `size`, 보고서 "미검사·이전 기준 항목 다시 검사"는 `pickUnscanned` → `buildAttachmentScanBatches`가 메타데이터 크기를 작업 본문에 싣는다).
- 크기를 모르면(예전 큐 작업 등) 지금처럼 받은 뒤 `extractText`가 버퍼 길이로 다시 확인한다.
- 자동 업로드 트리거는 전처럼 큐에 넣기 전에 거른다(`attachmentJobFromEvent`의 `oversized`).

**이유**
- 자동 트리거만 크기를 미리 걸렀고, 수동 스캔·상세 보기·Rovo·보고서 경로는 수백 MB 파일도 통째로 받은 뒤에야 5MB 초과를 알았다. 메모리 초과나 25초 제한으로 "오류"가 나고, 심사위원이 큰 파일을 누르면 바로 보인다.
- 크기는 이미 받은 Jira 메타데이터에 있어 추가 호출이 없다.

**대가**
- Jira가 알려 준 크기를 믿는다. 메타데이터와 실제 크기가 다르면 받은 뒤 확인이 남은 안전장치다.

---

## 37. Rovo 액션·MCP 도구 응답에는 이슈 요약·설명·댓글 원문도 넣지 않는다(이슈 키만)

**결정**
- `get-project-attachments`가 행마다 돌려주던 `issueSummary`(이슈 요약 원문)를 뺐다. 검색도 `fields=attachment`만 요청한다. 행은 순수 함수 `attachmentListItem`(`src/agentViews.js`)이 만든다.
- 액션 6개 전수 확인: `get-scan-summary`·`get-exceptions`는 `fields=attachment`, `scan-attachment`는 `?fields=attachment`로만 조회하고, `check-text-for-pii`는 입력 텍스트를 돌려주지 않으며(건수만), `get-audit-summary`는 감사 이벤트(값 없음)만 읽는다. 예외 사유는 기존대로 관리자에게만, 개인정보가 보이면 뺀다(결정 25). 같은 함수가 `rovo:mcp` 도구로도 나가므로 MCP 경로도 같다.
- Ask Rovo 버튼의 질문은 프로젝트 키·이슈 키·파일 이름·기간·유형 이름·건수만 넣는다(결정 28, `rovoPrompt.mjs`) — 이번에 다시 확인했고 바꾸지 않았다.
- 테스트 `tests/agentResponseText.test.js`: 요약·설명·댓글에 가짜 값을 넣은 이슈로 응답을 만들어 원문 텍스트 필드(`issueSummary`·`summary`(문자열)·`description`·`body`·`text`·`masked`·`value` 등)와 가짜 값이 없음을 확인하고, `agent.js` 소스에서 요청 필드가 `attachment`뿐인지 확인한다.

**이유**
- 요약은 스캔 대상 본문이다. 요약에 주민등록번호가 있으면 액션 응답을 통해 LLM 대화 기록과 다른 에이전트로 값이 그대로 간다. "Rovo 응답에 값 없음"(결정 11·25)은 탐지 값뿐 아니라 그 값이 들어 있는 원문에도 적용해야 지켜진다.

**대가**
- 에이전트가 "어떤 이슈인지" 설명할 때 이슈 키만 쓴다. 사용자는 키를 눌러 Jira에서 본다.

---

## 36. 검사 기준 지문: 탐지에 영향을 주는 설정의 짧은 해시를 결과에 함께 저장하고, 다르면 "이전 기준"으로 표시·다시 검사 대상에 넣는다

**결정**
- **지문 구성**(`src/policyFingerprint.js`, 순수 함수): `{ engine: ENGINE_VERSION, packs: 켜진 규정 팩, disabled: 끈 패턴(기본 꺼짐 포함 실효 목록), optIn: 켠 기본 꺼짐 패턴, rules: 켜진 커스텀 룰의 [이름, 종류, 패턴, 위험도] }`. 목록은 문자열로 바꿔 중복 제거·정렬하고, 룰도 정렬한다 → 순서와 무관하게 같은 값. JSON의 SHA-256 앞 **12자리 16진수**만 쓴다(룰 내용·키워드가 드러나지 않음). 룰 ID·생성 시각은 넣지 않는다(내용이 같으면 같은 기준). 끈 룰은 탐지에 쓰지 않으므로 넣지 않는다(켜기·끄기는 목록 변화로 반영).
- **넣지 않는 것**: 검사 대상 스위치(결정 15, 결과는 남기고 집계만 바꿈), 예외(결정 17), 알림 댓글·언어, 저장 시각.
- `ENGINE_VERSION`(지금 1)은 `src/patterns`·`src/engine`의 패턴·검증 로직이 탐지 결과를 바꾸도록 고칠 때 올린다.
- **저장**: 첨부 결과(`pii-scan-file-<id>`의 `policy`)와 본문 결과(`pii-scan-text`의 `policy`)에 지문을 넣는다. 탐지·깨끗 결과에만(오류·검사 불가는 기준과 무관). 이슈 집계(`pii-scan`)는 파일 요약을 그대로 옮기고 본문 요약(`textSummaryForAggregate`)에 `policy`를 옮긴다 → 목록·보고서가 이슈 검색 한 번으로 판정한다. 값은 넣지 않는다(결정 1).
- **판정**: 결과의 지문(없으면 기준선) ≠ 현재 지문이면 이전 기준(stale). 탐지·깨끗만 대상이고 오류·검사 불가·미검사·예외·꺼짐은 아니다. 현재 지문을 모르면 경고하지 않는다.
- **지문 없는 기존 결과 = 기준선**: Forge Storage `policy-baseline = { fp, at }`. 처음 지문 상태를 읽을 때(목록·보고서·다시 검사 요청) 없으면 **그때의 현재 지문**을 저장한다. 설정 저장·커스텀 룰 추가·삭제·켜기/끄기 리졸버는 **바꾸기 전에** 기준선을 먼저 고정한다. → 배포 직후에는 기준선 = 현재라 기존 결과가 모두 현재 기준이고, 그 뒤 기준이 바뀌면 지문 없는 결과도 이전 기준이 된다. 기준선은 한 번 정하면 바꾸지 않는다.
- **표시**: Discovery 탭(첨부 목록·이슈 패널) 결과 칸에 "이전 기준" 배지(`getAttachments`·`getIssueAttachments`가 `policy: { current, baseline }`를 돌려주고 화면이 `policyView.mjs`로 판정). 보고서: 경고 줄에 미검사와 따로 "이전 기준으로 검사됨: 첨부 n, 본문 m", 현황에 "이전 기준" 줄, 미완료(incomplete·배지)에 포함, 검사 비율(pct)은 그대로(검사는 된 것). 정책 표에 지문(해시). CSV: 미검사 섹션에 `staleFiles`·`staleText`·`staleTotal`, 정책 섹션에 `fingerprint`. 여러 프로젝트: 비교 표·합계 타일·CSV에 `stale` 열.
- **다시 검사**: 보고서 버튼을 "미검사·이전 기준 항목 다시 검사"로 바꾸고 `pickUnscanned`가 이전 기준 첨부·본문도 고른다(미검사 먼저, 상한은 미검사부터 채움). 상한(첨부 200·본문 2,000)·권한(canViewAudit)·감사 로그(trigger backfill, 누른 사람)·댓글 안 씀은 결정 34 그대로. 응답에 이전 기준 건수(`stale`)를 더해 화면이 따로 알린다.
- **설정 저장 시 묻기**: 지문이 바뀐 저장(설정·룰)의 응답에 `policyChanged`와 `staleEstimate`를 붙이고, 설정 화면이 닫을 때까지 남는 안내를 띄운다: "기존 결과가 있는 이슈 최대 n개(추정)가 이전 기준입니다. 지금 다시 검사할까요?" + "프로젝트마다 준수 보고서에서 다시 검사" 안내. n은 Jira `POST /rest/api/3/search/approximate-count`로 결과 속성이 있는 이슈 수를 센다(근사·최대값: 지문이 새 기준과 같은 결과도 포함, 이슈 단위). 실패하면 "일부"로 쓴다.
- **다시 검사를 설정 화면에서 바로 넣지 않는 이유(단순·안전한 쪽)**: 프로젝트별 권한(보고서와 같은 canViewAudit)·상한·감사 기록이 보고서 흐름에 이미 있다. 설정 화면에서 사이트 전체를 넣으면 프로젝트 권한 확인 없이 대기열이 커지고(수만 건), 앱 권한 백필이 감사 기록의 주체를 흐린다. 그래서 안내만 하고 실제 다시 검사는 보고서에서 프로젝트별로 한다.
- 새 scope·매니페스트 변경 없음(`read:jira-work`, `storage:app`).

**이유 (근거)**
- 결과가 어떤 기준으로 만들어졌는지 모르면 설정을 바꾼 뒤 보고서가 섞인 기준의 건수를 "완료"로 보여 준다. 해시를 결과 옆에 두면 이슈 검색 한 번(`properties=pii-scan`)으로 판정할 수 있고, 별도 저장소·추가 호출이 없다.
- 기준선 방식은 배포 직후 모든 결과에 경고가 붙는 것을 막으면서, 기준이 바뀐 뒤에는 이전 결과를 빠뜨리지 않는다. 배포 시점의 지문을 코드에 박아 두는 방법은 설치마다 설정이 달라 쓸 수 없다.
- 짧은 해시(48비트)는 설치 하나의 기준 몇 개를 구별하기에 충분하고, 이슈 속성 크기 한도(32KB)에 부담이 없다.

**대가**
- 기준선을 고정하기 전에 설정이 바뀌는 경로(앱 밖에서 Storage를 직접 바꿈)는 없지만, 이 기능 배포 전에 이미 설정을 여러 번 바꿨다면 그 전 결과도 "현재 기준"으로 본다(구분할 정보가 없다).
- `ENGINE_VERSION`을 올리는 것은 사람이 해야 한다. 잊으면 엔진이 바뀌어도 이전 기준으로 표시되지 않는다.
- 예외로 지정한 결과는 이전 기준이어도 표시·다시 검사하지 않는다(예외는 사람이 판단한 것, 결정 17).
- 이전 기준 결과는 자동으로 다시 검사하지 않는다. 설정 저장 직후 n은 추정이다.

---

## 35. Discovery 탭 일괄 다운로드: 브라우저가 사용자 권한(requestJira)으로 받아 화면에서 ZIP으로 묶고, 서버는 소속 확인 + 감사 기록만 한다

**결정**
- **방식 A(채택)**: 고른 첨부파일을 `@forge/bridge`의 `requestJira('/rest/api/3/attachment/content/{id}?redirect=false', { headers: { Accept: '*/*' } })`로 **하나씩 차례로** 받아(`res.blob()`), 화면에서 무압축(STORE) ZIP 하나로 묶고, 사용자가 **"ZIP 저장"을 눌러** Blob URL + `<a download>`로 저장한다(`static/main/src/bulkDownload.mjs`, `download.mjs`의 `downloadBlob`). 앱 서버는 파일 바이트를 보지 않는다(결정 12와 같은 원칙).
- **화면 흐름**: 첨부파일 탭 도구 막대에 "다운로드 (n)" 버튼(일괄 삭제 옆, 이슈 패널에는 없음). 체크박스 선택 중 **본문(_text) 행·검사 중·삭제 중 행은 뺀다**(`selectDownloadable`). 확인 창: 파일 수·총 크기, "개인정보가 포함된 파일일 수 있으니 안전하게 보관" 안내, 파일 목록 → "내려받기" → 진행 표시(n/N, `<progress>`)와 **취소** → 결과 표(ZIP에 포함 / 실패 사유) → "ZIP 저장"(다시 저장 가능).
- **상한**(`BULK_LIMITS`): 한 번에 **50개, 총 200MB, 파일 하나 25MB**. 25MB를 넘는 파일은 미리 빼고(사유 `file_too_large`, "한 개씩 내려받으세요"), 50개·200MB를 넘으면 시작 버튼을 끄고 선택을 줄이라고 안내한다. 서버 감사 리졸버도 50개까지만 받는다.
- **ZIP 안 이름**: `<이슈키>/<파일이름>`. 파일 이름은 경로 구분자(`/` `\`) 뒤 마지막 부분만 쓰고(→ `../` 경로 이탈 없음), 제어 문자와 `<>:"|?*`는 `_`, 앞뒤 점·공백 제거(`.`·`..` 방지), 비면 `file`, Windows 예약 이름(CON, NUL…)은 앞에 `_`, 180자에서 확장자를 살려 자른다. 이슈 키가 키 모양이 아니면 `_unknown`. 같은 폴더에서 이름이 겹치면(대소문자 무시) `이름 (2).확장자`. 이름은 UTF-8 플래그(bit 11)로 넣는다. ZIP 이름은 `pii-attachments-<프로젝트>-YYYYMMDD.zip`(로컬 날짜).
- **권한**: requestJira는 프런트엔드에서 항상 현재 사용자 권한으로 돈다(asApp 없음). 받을 수 없는 파일은 건너뛰고 사유 코드만: `download_forbidden`(401·403), `attachment_not_found`(404), `download_failed (상태)`, `download_failed`(예외), `file_too_large`, `download_size_mismatch`(받은 바이트 수가 Jira가 알려준 크기와 다름 — 바이너리가 텍스트로 해석돼 깨진 경우 등, 깨진 파일은 ZIP에 넣지 않는다).
- **감사 기록**(리졸버 `recordBulkDownload`): 받기가 끝난 뒤 첨부 ID·이슈 ID만 보낸다. 서버가 `asUser`로 이슈를 읽어(삭제와 같은 `readIssueAttachmentsAsUser`, 이슈당 한 번) **첨부파일이 그 이슈에 있고 이슈가 그 프로젝트에 속하는지** 확인한 것만, 파일당 이벤트 하나로 남긴다: `kind 'attachment'`, `action/result 'downloaded'`, `trigger 'download'`, 누가(accountId), 프로젝트, 이슈 키, 첨부 ID, 파일 이름(Jira에서 읽은 값), `fileCount`(그 일괄 다운로드의 파일 수). 탐지 값·건수 없음. 확인 실패는 `issue_not_found`·`project_mismatch`·`attachment_not_found`로 돌려주고 **그 파일은 ZIP에 넣지 않는다**. 기록이 하나라도 실패하면(`audit_record_failed`) ZIP을 만들지 않는다.
- **취소**하면 받은 내용을 버리고 ZIP·감사 기록 없이 닫는다(사용자에게 넘긴 파일이 없음). 브리지 `requestJira`는 `AbortSignal`을 받지 않아 진행 중인 파일 하나는 끝난 뒤 멈춘다.
- 감사 로그 화면에 결과 "다운로드"·실행 방식 "일괄 다운로드" 필터를 더했다. **준수 보고서의 조치 집계·목록에서는 뺀다**(다운로드는 조치가 아니다. 예전 코드는 첨부 이벤트 중 deleted가 아니면 삭제 실패로 셌다).
- **단일 다운로드는 그대로**(`router.open`으로 새 탭). 새 scope·매니페스트 변경 없음(`read:jira-work`로 첨부 내용 조회).

**이유 (근거)**
- requestJira는 현재 사용자 권한으로 돈다: "calls from front-end code always run with the permissions of the current user", 권한이 없으면 403 ([requestJira](https://developer.atlassian.com/platform/forge/apis-reference/ui-api-bridge/requestJira/)). → asApp 우회가 생기지 않는다.
- 바이너리: 예전에는 브리지가 응답을 텍스트로 읽어 깨졌다는 보고가 있었다([커뮤니티](https://community.developer.atlassian.com/t/requesting-binary-data-with-requestjira-when-using-the-forge-bridge/52953)). `@forge/bridge` 2.6.0 CHANGELOG "Fix for downloading binary data from requestJira/requestConfluence API calls", 현재 7.5.0 소스(`out/fetch/fetch.js`)는 호스트가 `isAttachment`로 표시한 응답을 base64 → `Blob`으로 되돌려 `Response`를 만든다.
- 리다이렉트: 첨부 내용 API는 기본으로 미디어 서버로 리다이렉트한다. `redirect=false`면 "Clients that do not automatically follow redirects can set this to false to avoid making multiple requests" ([Issue attachments API](https://developer.atlassian.com/cloud/jira/platform/rest/v3/api-group-issue-attachments/#api-rest-api-3-attachment-content-id-get)). 다른 출처 리다이렉트를 피한다. `Accept: */*`는 결정 8.
- 저장: Custom UI iframe sandbox에 `allow-downloads`("Allows downloads to be started via a user gesture"), `allow-popups`는 없다 ([Custom UI iframe](https://developer.atlassian.com/platform/forge/custom-ui/iframe/)). 파일을 받는 데 수십 초가 걸려 클릭의 사용자 활성화가 끝나므로, 묶은 뒤 **"ZIP 저장"을 한 번 더 누르게** 했다. Blob URL + `<a download>`는 감사 로그·보고서 CSV에서 이미 쓰는 방식이다(Forge CSP는 같은 리소스의 스크립트만 허용, 새 외부 출처·인라인 스크립트 없음 — [CSP](https://developer.atlassian.com/platform/forge/add-content-security-and-egress-controls/)).
- **방식 B(서버 ZIP) 불가**: 프런트엔드 invoke 응답 한도 5MB, 실행 25초 ([Invocation limits](https://developer.atlassian.com/platform/forge/limits-invocation/)). 첨부 몇 개만 묶어도 넘고, 파일이 앱 서버를 지나간다(결정 12에 어긋남).
- **방식 C(파일마다 router.open)**: 새 탭이 파일 수만큼 열리고 팝업 차단에 걸린다. 쓰지 않는다.
- **상한 근거**: 브리지가 파일을 base64 문자열로 넘기고 `atob` → 숫자 배열 → `Uint8Array`로 바꾸므로 파일 하나를 받는 동안 크기의 약 10배(25MB → 수백 MB)가 잠깐 쓰인다. 그래서 한 번에 하나씩 받고 파일당 25MB로 묶었다. 받은 파일과 ZIP Blob은 총 크기만큼 남으므로 총 200MB면 일반 노트북 브라우저 탭에서 버틸 수 있다. 50개는 순차로 받아도 몇 분 안에 끝나는 수이고, 서버 감사 리졸버가 이슈를 확인하는 25초 안에도 들어온다(이슈당 한 번, 동시 4개). 이 값은 ZIP64 경계(4GB, 65,535개)보다 훨씬 작다.
- **무압축 ZIP을 직접 쓴 이유**: 첨부 대부분(PDF·Office·이미지·ZIP)은 이미 압축돼 있어 다시 압축해도 거의 줄지 않는다. STORE는 CRC32와 헤더만이라 의존성 없이 100줄 남짓이고, Blob 조각을 이어 붙여 큰 버퍼 복사가 없다. JSZip(약 100KB, gzip 약 27KB)을 넣는 것보다 번들이 작다(실제 증가 gzip 약 +4.5KB(391.79→396.24 kB), 번역 포함).
- 감사 기록을 받은 뒤에 하는 이유: 받기 전에 남기면 실패한 파일까지 다운로드로 남는다. 서버 확인을 통과한 파일만 ZIP에 넣으므로, 화면 값을 조작해 다른 프로젝트 파일을 섞으면 기록·ZIP 모두에서 빠진다.

**대가**
- 파일당 25MB를 넘으면 일괄로 못 받는다(한 개씩 받기는 됨). 압축하지 않아 ZIP은 원본 합계와 거의 같은 크기다.
- 브라우저가 감사 기록 뒤에 저장을 누르지 않아도 "다운로드"로 남는다(파일 내용은 이미 브라우저 메모리에 왔다).
- 감사 로그에 파일 이름이 남는다(결정 13과 같은 수준, 보관 기간 뒤 삭제).
- 실제 사이트에서 큰 바이너리(PDF·XLSX·이미지) 확인이 필요하다. 브리지 동작이 바뀌면 ZIP 안 파일이 깨질 수 있어, 사이트 확인 순서에 원본과 비교하는 단계를 넣었다.

---

## 34. 준수 보고서 이름 통일, 미검사 범위는 보고서를 막지 않고 경고·배지로 알리고 "미검사 항목 먼저 검사"는 기존 스캔 큐에 넣는다

**결정**
- **이름(오너 결정)**: 한국어 화면 제목 "개인정보 점검 증빙 리포트" → **"개인정보 준수 보고서"**, 버튼 "리포트 만들기" → **"보고서 만들기"**, 그 밖의 "리포트"는 "보고서", 짧게는 "준수 보고서". 탭 "보고서"는 그대로. 영어는 제목 "PII compliance report" 그대로, 짧게 "Compliance report"(README 기능 6번·이미지 alt·본문, PRIVACY·SECURITY·demo-script의 "evidence report"). 이미지 파일명 `evidence-report.png`는 그대로 둔다. 매니페스트 에이전트 prompt는 이미 "Compliance report"라 바꿀 것이 없었다.
- **보고서는 그대로 만든다(오너 결정)**. 미검사가 있어도 막지 않고 알린다.
- **검사 비율(`coverageSummary`, `src/report.js`)**: 첨부 + 이슈 본문을 합친다. 검사 대상 = 첨부(전체 − 대상 꺼짐 − 지원하지 않는 형식) + 본문(이슈 수 − 대상 꺼짐), 검사함 = 탐지 + 깨끗 + 예외(검사 불가·오류·미검사는 넣지 않음 — 결정 33의 파일 검사 비율과 같은 정의를 본문까지 넓힘). **소수 첫째 자리 내림**(미검사가 하나라도 있으면 100%로 보이지 않게). 단일 보고서 `report.coverage`, 여러 프로젝트 `projects[].coverage`·`totals.coverage`(건수를 더해 다시 계산).
- **경고 줄**: 미검사 첨부 또는 본문이 1건 이상(`incomplete`)일 때만 보고서 머리에 노란 안내(`warn-msg`): "검사 비율 82% (첨부 12개, 본문 5건 미검사). 이 보고서는 검사된 범위만 반영합니다." 제목 옆에 "미완료(검사 비율 82%)" 배지. 오류만 있고 미검사가 없으면 경고 줄은 없다(다시 검사는 첨부파일 탭의 재시도로).
- **"미검사 항목 먼저 검사"**(리졸버 `queueUnscannedScan`): 경고 줄 안의 버튼. 보고서와 같은 검색(`searchProjectIssues`)·같은 기준(`pickUnscanned`, statusSummary의 'unscanned'와 같음)으로 고른 것만 **기존 스캔 큐 `pii-scan-queue`에 넣고 끝낸다**(이 요청 안에서 검사하지 않음, 시간 제한).
  - 본문: 기존 본문 백필 이벤트(`buildBackfillBatches`, `type:'text'`, 이슈 10개마다 5초 지연)를 그대로 쓴다. 다만 프로젝트 전체가 아니라 미검사 이슈만.
  - 첨부: 기존 첨부 큐 작업(type 없음)에 `trigger:'backfill'`·`actor`만 더한다(`buildAttachmentScanBatches`, 파일 5개마다 10초 지연, 최대 900초). 큐는 이 작업에서 **댓글을 쓰지 않고**(본문 백필과 같음) 감사 로그에 누른 사람·`backfill`로 남긴다. 새 scope·새 큐 없음.
  - **상한**: 한 번에 첨부 200개, 본문 2,000건(검색 상한과 같음). 넘으면 넣은 수·남은 수와 "끝난 뒤 보고서를 다시 만들고 한 번 더" 안내. 이슈 2,000개에서 검색이 잘리면 그것도 안내.
  - **권한**: 보고서·본문 백필과 같은 `canViewAudit`(프로젝트 보기 + 프로젝트 관리자 또는 Jira 관리자)를 서버에서 확인. 꺼진 스캔 대상은 넣지 않는다.
  - **중복 클릭 방지**: 누르는 동안과 넣은 뒤에는 버튼을 끈다. 보고서를 다시 만들거나 프로젝트를 바꾸면 다시 켜진다. 서버 잠금은 두지 않았다(두 번 넣어도 같은 파일을 한 번 더 검사할 뿐, 결과는 같다).
  - 안내: "대기열에 넣었습니다: 첨부 N개, 본문 M건. 끝나면 보고서를 다시 만들어 주세요."
- **CSV**: 단일 보고서 `report` 섹션에 `scanCoverage`(숫자)·`incomplete`("미완료(검사 비율 82%)" 또는 "완료"), 미완료면 `notes`에 "검사된 범위만 반영". 여러 프로젝트 CSV는 `report` 섹션에 전체 기준 같은 두 필드, `projects`에 `scanCoverage`·`lowCoverage` 열(기존 `coverage` 열 뒤).
- **인쇄**: 경고 줄과 배지가 보고서(`.report-sheet`) 안에 있어 그대로 인쇄된다. 버튼·결과 안내는 `no-print`. 배경색이 빠지지 않게 `print-color-adjust: exact`.
- **여러 프로젝트**: 비교 표에 "검사 비율(첨부+본문)" 열을 더하고, **100% 미만**(`LOW_COVERAGE_PCT`)인 프로젝트 줄을 옅은 노란색 + "검사 비율 낮음" 배지로 강조. 합계 위에 전체 기준 경고 줄. 검사 버튼은 두지 않고 "프로젝트 키를 눌러 그 프로젝트 보고서에서 검사하세요"라고 안내한다(단순한 쪽 — 프로젝트 키를 누르면 이미 단일 보고서로 가서 바로 만든다, 결정 33).

**이유**
- 미검사가 많으면 "탐지 0"이 "개인정보 없음"으로 읽힌다. 보고서를 막으면 감사 일정에 쓸 수 없으니, 범위를 숫자로 드러내고 바로 채울 길을 준다.
- 기준을 100% 미만으로 둔 것은 감사 증빙에서는 한 건이라도 빠지면 설명이 필요하기 때문이다(임의의 80% 같은 문턱은 근거가 없다).

**대가**
- 큐 검사는 몇 분 걸린다. 보고서는 자동으로 다시 만들지 않는다(사용자가 다시 만든다).
- 첨부파일도 본문도 없는 이슈(목록 JQL에 안 잡히는 이슈)는 보고서에도 이 버튼에도 들어가지 않는다(결정 18과 같은 한계, 프로젝트 전체 본문은 첨부파일 탭의 본문 백필).

---

## 33. 준수 보고서에 "여러 프로젝트" 모드: 고른 프로젝트(최대 20개)의 전체 합계와 프로젝트별 비교 표, 단일 보고서 집계를 그대로 합친다

**결정**
- 지금의 프로젝트별 보고서(결정 18)는 그대로 기본 모드로 두고, 보고서 탭 위에 `프로젝트 하나 | 여러 프로젝트` 전환을 둔다(오너 결정). 기간은 두 모드가 함께 쓴다.
- **프로젝트 목록**(`getReportProjects`): 보고서를 볼 수 있는 프로젝트만. 후보는 `GET /rest/api/3/project/search?action=edit`(프로젝트 관리 또는 Jira 관리 권한)로 줄이고, 각 후보를 단일 보고서와 같은 `canViewAudit`(BROWSE_PROJECTS + ADMINISTER_PROJECTS 또는 ADMINISTER)로 다시 확인한다(동시 8개, 후보 최대 300개, 15초 예산. 넘으면 `truncated`로 안내).
- **보고서**(`getMultiProjectReport`): 요청한 키를 기존 정규식(`^[A-Z][A-Z0-9_]{0,99}$`)으로 검증하고(하나라도 틀리면 `invalid_project`, 설정 파티션 키 거절), 중복을 뺀 뒤 **20개를 넘으면 `too_many_projects`**. 화면도 20개가 차면 나머지 체크박스를 끄고, 전체 선택은 (걸러진) 목록이 20개 이하일 때만 된다.
- **권한은 서버에서 프로젝트마다 다시 확인**한다(클라이언트 목록을 믿지 않음). 권한이 없거나 확인이 실패한 프로젝트는 결과에서 빼고 **키 없이 `excluded` 건수만** 돌려준다(프로젝트 존재 여부를 흘리지 않기 위해).
- **집계 재사용**: 프로젝트마다 기존 `collectProjectReport` → `buildReport`(단일 보고서와 같은 코드, `getComplianceReport`도 이 함수로 바꿈)를 만든 뒤, 순수 함수 `src/multiReport.js`의 `projectMetrics`가 지표만 뽑고 `buildMultiReport`가 합친다. 지표 정의:
  - 검사 대상 파일 = 전체 − 대상 꺼짐(off) − 지원하지 않는 형식(unsupported), 검사한 파일 = 탐지 + 깨끗 + 예외, 검사 비율 = 검사한 파일 ÷ 검사 대상(소수 첫째 자리, 분모 0이면 없음).
  - 위험도별 탐지 = 첨부파일 + 본문 `bySeverity` 합. 본문 탐지 = 본문 상태 `findings` 이슈 수와 건수. 미검사·예외·기간 내 조치 건수는 단일 보고서 값 그대로.
  - 비교 표 정렬: 고위험 많은 순 → 전체 탐지 → 미검사 → 키. 표의 프로젝트 키를 누르면 그 프로젝트를 선택하고 단일 보고서 모드로 돌아가 같은 기간으로 바로 만든다.
- **시간 예산**: Forge 함수 기본 제한 25초 안에서, 프로젝트 조회는 동시 3개·**15초 예산**(`collectProjects`). 예산이 지나면 새 프로젝트를 시작하지 않고 `missing`(키 표시, 권한은 확인된 것)에 넣는다. 진행 중인 프로젝트는 이슈 검색·감사 이벤트 페이지를 더 읽지 않고 그 프로젝트를 `partial`로 표시한다. 조회 오류는 `failed`. 하나라도 있으면 `truncated: true`이고 화면·CSV에 안내한다.
- **값 미포함**: 여러 프로젝트 보고서에는 조치 목록·예외 사유·파일 이름도 넣지 않는다(건수·유형·프로젝트 키만). 응답·CSV에 가짜 주민번호·마스킹 값·이름·파일 이름이 없음을 테스트한다.
- **CSV**: 한 파일에 섹션 `report`(범위·프로젝트·기간·생성·요청/포함/제외 수) / `totals` / `projects`(첫 열 `projectKey`, 표와 같은 순서, 마지막 열 `partial`) / `filesByType`·`textByType`(프로젝트 수 포함) / `notes`. 파일 이름 `pii-report-<n>-projects-YYYYMMDD-YYYYMMDD.csv`. 인쇄는 기존 print CSS(`.report-sheet`) 그대로.
- **Ask Rovo**: 여러 프로젝트 모드의 질문은 "고른 프로젝트들 가운데 어디부터 처리할지와 이유"(en/ko, 키 최대 20개, `multiReportPrompt`). 기존 액션은 모두 프로젝트 하나 단위(`projectKey`)라, **새 액션 없이** 에이전트 prompt에 "프로젝트마다 get-scan-summary(허용되면 get-audit-summary)를 부르고 순위·이유·다음 조치를 표로" 안내만 더했다. scope 변경 없음.

**이유**
- 개인정보 담당자는 여러 프로젝트를 한 번에 비교해 우선순위를 정해야 한다. 지표 정의를 단일 보고서와 같게 두어야 두 보고서 숫자가 맞는다.

**대가**
- 프로젝트가 많거나 이슈가 많으면 20개를 다 못 모을 수 있다(`missing`으로 표시, 프로젝트 수를 줄여 다시 만든다).
- 목록을 만들 때 프로젝트마다 권한 조회를 한 번씩 한다. 프로젝트가 300개를 넘는 사이트에서는 목록이 잘린다.

---

## 32. 스캔 로그 패널과 `build …` 번호는 Forge development 환경에서만 보인다

**결정**
- 메인 화면·이슈 패널(`App.jsx`)의 스캔 로그 패널과 `build …` 표시는 Forge **development** 환경에서만 그리고, staging·production에서는 숨긴다(오너 결정).
- **판별**: `@forge/bridge`의 `view.getContext()`가 주는 `environmentType`이 `'DEVELOPMENT'`일 때만 보인다. 판별은 순수 함수 `static/main/src/devMode.mjs`의 `isDevelopmentContext(ctx)`(테스트 `tests/devMode.test.js`). 컨텍스트는 `index.js`가 화면을 고를 때 이미 받아 오므로 그 값을 재사용해 `App`에 `devMode`로 넘긴다(추가 호출 없음).
- **안전한 쪽은 숨김**: 컨텍스트 조회 실패, `environmentType` 없음·모르는 값, 읽기 중 예외는 모두 숨김(false). `index.js`는 `view.getContext()`를 `Promise.resolve().then(...)` 안에서 불러 함수가 없거나 동기로 던져도 화면이 죽지 않고 기본 화면(page)으로 간다(예전 "view.getContext is not a function" 크래시, 커밋 b945740 참고).
- **근거**(2026-12-15 확인):
  - `@forge/bridge` 7.5.0 타입 정의 `out/view/getContext.d.ts`: `getContext: () => Promise<FullContext>`, `out/types.d.ts`: `FullContext.environmentType: EnvironmentType`, `enum ExtensionEnvironment { DEVELOPMENT, STAGING, PRODUCTION }`.
  - https://developer.atlassian.com/platform/forge/apis-reference/ui-api-bridge/view/#getcontext — 같은 페이지의 `createAdfRendererIframeProps`가 getContext()의 `FullContext`(`environmentType: EnvironmentType`)를 받는다고 적혀 있다. 다만 getContext 항목의 표에는 이 필드가 아직 나오지 않는다.
  - https://developer.atlassian.com/platform/forge/environments-and-versions/#environments — development·staging·production 환경.
- **로그는 그대로 쌓는다**: `addLog`는 숨겨도 그대로 동작한다(최근 20줄만 상태에 둠). 오류가 로그에만 남던 곳은 로그 패널과 별개로 닫을 수 있는 안내 줄(오류는 `.error-msg`, 성공은 `.notice`)로도 보여 준다: 이슈 본문 스캔 예외, 선택 본문 일괄 스캔 예외·대상 꺼짐, 프로젝트 본문 스캔(백필) 결과·실패, 다운로드 열기 실패. 나머지 실패는 이미 화면에 보인다: 파일 스캔 결과·예외는 행 상태 '오류', 상세 실패는 상세 창, 삭제 실패는 삭제 창 결과, 예외 처리 실패는 예외 창 오류, 목록 실패는 기존 오류 줄.

**이유**
- 로그와 빌드 번호는 개발자용이다. 심사·고객 화면에는 내부 정보(원문 오류 메시지·빌드 ID)를 줄이고, 개발 중에는 콘솔 없이 디버깅할 수 있게 둔다.

**대가**
- staging에서 문제를 볼 때는 로그 패널이 없으므로 브라우저 콘솔(`console.error`)이나 `forge logs`를 본다.
- 공식 문서 getContext 표에 `environmentType`이 빠져 있어, 패키지 타입이 바뀌면 다시 확인해야 한다. 값이 없어지면 숨김이 되므로 운영 화면은 안전하다.

---

## 31. Ask Rovo 버튼 글자 앞에 Rovo 공식 아이콘을 붙인다: `@atlaskit/logo`의 RovoIcon SVG를 그대로 인라인으로

**결정**
- 결정 28의 Ask Rovo 버튼(준수 보고서·감사 로그·파일 상세 3곳, 모두 `AskRovo.jsx` 하나)에서 글자 앞에 Rovo 아이콘을 16px로 둔다. 일반 반짝이 아이콘이 아니라 Rovo 자체 로고다(오너 결정).
- **출처**: Atlassian Design System 공식 패키지 `@atlaskit/logo` 23.4.1(Apache-2.0)의 `RovoIcon`(`@atlaskit/logo/rovo/icon`, 파일 `dist/es2019/artifacts/logo-components/rovo/icon.js`). 그 SVG의 `viewBox`·네 `path`의 `d`·색(원본 CSS 변수의 기본값 `#1868db`·`#6a9a23`·`#af59e1`·`#fca700`, brand appearance)을 한 글자도 바꾸지 않고 `static/main/src/RovoLogo.jsx`에 옮겼다(원본과 diff로 같음을 확인). 다시 그리거나 색·모양을 바꾸지 않는다.
- **패키지를 직접 쓰지 않는 이유**: 시험 빌드에서 `@atlaskit/logo`를 넣으면 main JS가 +64.36 kB(gzip), 의존 패키지 22개(`@atlaskit/tokens`·`@compiled/react`·`platform-feature-flags` 등)가 늘었다. 아이콘 경로는 CSS를 미리 뽑아 둔 `.compiled.css`라 시험 빌드에서 런타임 `<style>` 주입은 늘지 않았지만, 의존 패키지에 런타임 스타일 시트(`@compiled/react` runtime, tokens theme-loading)가 들어 있어 결정 5(실행 중 스타일 주입 금지)를 버전마다 다시 확인해야 한다. 인라인 SVG는 +0.6 kB이고 이런 확인이 필요 없다. React 18과는 호환(peer `^18.2.0 || ^19`)이었다.
- **표시**: SVG에 `aria-hidden="true"`·`focusable="false"`, 버튼 접근 이름은 기존 글자(`rovo.button`)·`title` 그대로. 정렬은 `.tbar-btn`의 `inline-flex`·`gap: 6px`. 비활성 상태는 버튼의 `opacity: .5`가 아이콘에도 같이 걸린다. 앱에 다크 모드가 없어 brand 색 하나만 쓴다. 외부 URL·data: 글꼴·런타임 스타일 없음.
- **브랜드 가이드 근거**(2026-12-15 확인):
  - https://atlassian.design/foundations/logos — "If you want to add logos to app (product) experiences, use the logo component." "Do not modify or recreate Atlassian assets." → 공식 컴포넌트의 SVG를 수정 없이 쓴다.
  - https://developer.atlassian.com/platform/marketplace/atlassian-brand-guidelines-for-marketplace-vendors/ — 앱 아이콘에 대해 "Do not use Atlassian logos or assets … either on their own or combined with your own branding." → **앱 아이콘·앱 로고에는 쓰지 않는다**. 앱 안에서 Rovo를 여는 버튼에 Rovo를 가리키는 용도로 쓰는 것을 명시적으로 금지하는 문장은 찾지 못했다.
  - https://developer.atlassian.com/platform/forge/apis-reference/ui-api-bridge/rovo/ — 아이콘 관련 지침 없음.

**이유**
- 버튼이 무엇을 여는지 한눈에 알게 한다. 출처를 공식 패키지로 고정해 비공식 재그림 논란을 피한다.

**대가**
- 아이콘이 바뀌면 손으로 다시 옮겨야 한다(원본 파일 경로를 주석에 남겼다).
- 마켓플레이스 가이드가 앱 UI 속 제품 아이콘을 명시적으로 다루지 않아 해석의 여지가 있다. 심사에서 문제가 되면 `RovoLogo`를 빼면 된다(글자 버튼으로 돌아감). 확실히 하려면 Atlassian 파트너 지원(https://developer.atlassian.com/support)에 서면 확인을 받는다.

---

## 30. Rovo 감사 요약(get-audit-summary)에 이슈별 고위험 추이(issueTrend)를 더한다: 직전 같은 길이 기간 대비, 원인은 이벤트 건수로만

**결정**
- 감사 로그의 Ask Rovo 질문("어떤 이슈에서 고위험 탐지가 늘었고 원인은?")에 근거 있게 답하도록 `get-audit-summary` 응답에 `issueTrend`와 `previousPeriod`를 더한다. 기존 필드(스캔 수·심각도별 건수 등)는 그대로다.
- **새로 저장하는 것 없음**. 감사 이벤트에 이미 있는 필드(이슈 키·첨부파일 ID·파일 이름·source·commentId·trigger·result·high·patterns·diff·예외 결과)만 쓴다. 집계는 순수 함수 `src/auditTrend.js`(`issueTrendView`, `buildAuditSummary`)에 두고 `tests/auditTrend.test.js`로 시험한다.
- **비교 정의**: 직전 기간 = 기간과 같은 길이의 바로 앞 기간 `[from − 길이, from − 1ms]`. 이슈의 HIGH 건수는 그 시점에 "열려 있는" 건수다:
  - 대상(첨부파일 하나, 본문의 요약·설명·댓글 하나)마다 **마지막 스캔**의 `high`만 센다 → 같은 파일을 여러 번 다시 검사해도 한 번.
  - 기간 끝 = 직전 기간 + 이번 기간 이벤트를 차례로 적용한 상태, 직전 기간 끝 = 직전 기간 이벤트만. 이번 기간에 다시 검사하지 않은 대상은 결과가 이어져 증감 0.
  - 오류·검사 불가 스캔은 상태를 바꾸지 않는다. 삭제된 첨부파일은 0. 예외(오탐·허용)가 걸린 대상은 0(`get-scan-summary`와 같은 기준, 결정 17). 처음 보이는 예외 이벤트가 해제·자동 해제면 그 전에는 예외였다고 본다.
  - 본문 전체 스캔(`source: text`)은 그 이슈의 부분 결과를 모두 대신하고, 그 뒤 부분 스캔은 따로 더한다.
- **응답 `issueTrend`**: `definition`(위 정의 한 문장), `issuesWithActivity`, `issuesWithHighIncrease`, `issuesWithHighDecrease`, `issuesWithHighIncreaseNotListed`, `topIssues`(최대 10개, 기간 HIGH 많은 순 → 증가 큰 순 → 키), `truncated`(+ `truncatedPeriods`).
  - 이슈 행: `issueKey`, `highFindings { period, previousPeriod, change }`, `topTypes`(최대 3개, HIGH 위험도 유형 먼저: `patternId`·영어 `type`·`severity`·`count`·`change`), `files`(최대 3개, HIGH가 있거나 달라진 파일 이름), `activityInPeriod`.
  - 후보는 기간 안에 이벤트가 있는 이슈 중 HIGH가 있거나 증감이 있는 이슈.
- **원인 단서 `activityInPeriod`** (이번 기간 이벤트 종류별 건수, 0은 뺀다. 해석 문장은 만들지 않는다): `newAttachmentScans`(업로드 자동 검사), `reuploadScans`·`reuploadsWithMoreFindings`(같은 이름 재업로드, 결정 19의 diff), `attachmentRescans`(manual·bulk·retry·detail·agent), `issueTextScans`와 `summaryScans`·`descriptionScans`·`commentScans`·`fullTextScans`, `backfillScans`, `exceptionsSet`·`exceptionsCleared`·`exceptionsAutoReleased`, `attachmentsDeleted`, `scanErrors`, `demoDataCreated`. 설정·룰 변경은 Jira 관리자 전용 설정 로그라 넣지 않는다.
- **읽기 한도**: KVS 쿼리 한 페이지 100건, 이번 기간 최대 30페이지(3,000건, 전에는 1,000건), 직전 기간 최대 20페이지(2,000건), 두 기간 합쳐 12초(Forge 함수 기본 제한 25초 안쪽). 최신순으로 읽으므로 잘리면 오래된 쪽이 빠진다. 이번 기간이 잘리면 `eventLimitReached`(기존 필드)와 `issueTrend.truncated`, 직전 기간이 잘리거나 시간이 없어 못 읽으면 `truncatedPeriods`에 `previousPeriod`. 직전 기간 일부가 감사 보관 기간(기본 180일)보다 오래되면 `previousPeriodBeforeRetention: true`.
- **권한**: 그대로(프로젝트 보기 + 프로젝트 관리자 또는 Jira 관리자, 결정 13). 권한 확인을 먼저 하고, 권한이 없으면 이벤트를 하나도 읽지 않는다(테스트로 확인).
- **값 없음(결정 1)**: 출력은 허용한 필드로 새로 만든다. 이벤트에 값 같은 필드가 붙어 있어도 응답에 나오지 않는다(테스트가 가짜 주민등록번호·마스킹 값으로 확인).
- **에이전트**: 액션 설명(255자 한도)과 프롬프트를 고쳐, 이 질문에는 `issueTrend`로 답하고, 비교 기준(직전 같은 길이 기간, 두 날짜 범위)을 답에 밝히고, 원인은 `activityInPeriod` 건수로만 "가능성"으로 말하고 없으면 "감사 로그로는 알 수 없다"고 하게 했다. 스킬 `pii-compliance-review`도 한 줄 보강.
- **Ask Rovo 질문 문구**: 의미는 그대로 두고 비교 기준을 넣었다. en "…increase in the last 30 days compared with the 30 days before…", ko "…최근 30일 동안 고위험 개인정보 탐지가 그 전 30일보다 늘어난 이슈는…"(기간을 고른 경우 "직전 같은 길이 기간보다").

**이유**
- 전에는 프로젝트 합계만 있어 에이전트가 현재 첨부파일 목록의 업로드 시각으로 추정해야 했고, "늘었다"의 근거가 없었다. 감사 로그에는 이미 이슈·대상·시각·건수가 있어 저장 형식을 바꾸지 않고 비교할 수 있다.
- 스캔 이벤트를 그냥 더하면 다시 검사할 때마다 건수가 부풀어 "증가"로 보인다. 대상별 마지막 결과로 세야 재검사·재시도가 증가로 잡히지 않는다.
- 원인은 추측 문장 대신 사실(이벤트 건수)만 주어 에이전트가 근거를 벗어나지 않게 한다.

**대가**
- 두 기간보다 앞서 검사하고 그 뒤 이벤트가 없는 대상은 보이지 않는다. 직전 기간 앞에 검사된 파일을 이번 기간에 처음 다시 검사하면 전부 "증가"로 보일 수 있다(직전 기간 값을 모름).
- 본문 전체 스캔 뒤에 요약·설명을 고치면 그 부분이 두 번 셀 수 있다(근사). 설정·국가 팩·룰 변경은 원인 단서에 없다.
- 읽는 이벤트가 늘어 응답이 느려질 수 있다(최대 50페이지, 12초 한도). 매니페스트 변경은 액션 설명·프롬프트 문구뿐, scope 변경 없음.

---

## 29. 이슈 본문 알림 댓글: 이슈당 하나, 경고 패널 + 표(ADF). 0건이 되면 같은 댓글을 해결로 고쳐 쓴다

**결정**
- **모양**(`src/commentAdf.js`, 순수 함수): ADF로 쓴다.
  - 노랑 `warning` 패널: 굵은 제목 `[PII detected] PII Scanner: 2 possible personal data items found` / `[개인정보 탐지] PII Scanner: 개인정보 2건 발견`, 그 아래 "탐지된 값은 표시·저장하지 않습니다."
  - 패널 바로 아래 **표**: 위치(Summary·Description·Comment, 댓글이 여럿이면 "2 comments") · 유형 · 건수 · 위험도. 위험도는 `status` 인라인 노드(HIGH=red, MEDIUM=yellow, LOW=neutral). 행은 위험도 높은 순 → 건수 많은 순. 40행 넘으면 자르고 "+N".
  - 표 아래 문단 두 줄: 지우거나 고치라는 안내 + Jira 변경 이력 주의, 이슈의 PII Scanner 패널에서 자세히 보기·오탐이면 예외 지정(링크 없이 문장만. Forge 이슈 패널은 안정적인 딥 링크가 없다).
  - **표를 패널 밖에 둔 이유**: ADF에서 `table`은 최상위 블록 노드이고 `panel` 안에는 paragraph·heading·bulletList·orderedList만 된다
    ([ADF 문서 panel·table](https://developer.atlassian.com/cloud/jira/platform/apis/document/nodes/panel/), `@atlaskit/adf-schema` full.json, 2026-12 확인. 패널 안 표는 스키마 검증에서 거절됨을 확인).
- **위험도**: 스캔 엔진의 `byPattern`에 패턴 정의의 `severity`를 함께 저장한다(값 아님). 이전에 저장된 결과는 기본 패턴 정의에서 찾고, 모르는 ID(커스텀 룰)는 `medium`.
- **이슈당 댓글 하나** — 상태는 이슈 속성 `pii-scan-comment`(`{ id, state: warning|resolved, sig, updatedAt }`, `sig`는 위치·유형·건수·위험도·언어의 해시, 값 없음):
  - 탐지 있음, 댓글 없음 → 새로 단다. 탐지 있음, 댓글 있음 → 내용(sig)이 바뀐 때만 같은 댓글을 PUT으로 고쳐 쓴다.
  - 0건(켠 소스가 모두 깨끗) + 경고 댓글 있음 → 같은 댓글을 초록 `success` 패널 `[PII detected] ✅ PII Scanner: personal data is no longer found`로 고쳐 쓴다.
  - **오너 결정: 탐지되었을 때만 댓글을 단다.** 처음부터 깨끗한 이슈에는 달지 않는다. 해결 상태에서 다시 탐지되면 같은 댓글을 경고로 되돌린다.
  - 스캔 오류·대상 모두 꺼짐이면 댓글을 건드리지 않는다. 끈 소스의 이전 결과는 세지 않는다(결정 15와 같은 기준).
  - 사용자가 댓글을 지웠으면(PUT 404) 기록을 지우고, 탐지가 있으면 새로 단다. 그 밖의 실패는 기록을 두고 다음 스캔에서 다시 시도한다.
  - **새로 다는 것**은 전처럼 `comment`가 켜진 작업(자동·수동 스캔)에서만. 일괄 스캔·댓글 삭제 후 재스캔은 새 댓글을 달지 않지만 있는 댓글은 고쳐 쓴다 → 개인정보가 든 댓글을 지우면 알림이 해결로 바뀐다.
- **언어**: 설정 `commentLanguage`(결정 23). 언어를 바꾸면 다음 스캔에서 sig가 달라져 같은 댓글이 새 언어로 고쳐 쓰인다.
- **이전 평문 댓글**: `pii-scan-comment`가 없고 댓글 대상이 켜져 있으면, 이 앱 계정이 쓴 마지막 이슈 본문 알림 평문 댓글(`… Possible personal data was found in the issue text.` / `… 이슈 본문에서 …`)을 이어받아 다음 쓰기에서 패널 모양으로 고쳐 쓴다. 그보다 오래된 평문 댓글은 그대로 둔다.
- **앱 댓글 인식**: 패널의 첫 문단이 표식으로 시작하므로 `adfToText` 결과의 첫 줄이 `[PII detected]`/`[개인정보 탐지]`로 시작한다. 기존 `startsWithAppMarker`가 그대로 알아본다(테스트로 확인). 판별 순서(작성자 `accountType: app`·앱 계정 ID 먼저, 결정 20)는 같다.
- **예외(결정 17)**: 기존 동작 유지 — 알림 댓글은 예외와 관계없이 스캔 건수를 보여 준다(이전 평문 댓글도 예외를 보지 않았다). 예외로 지정해도 경고 댓글은 남고, 실제로 지우거나 고쳐 0건이 될 때 해결로 바뀐다.
- 첨부파일 알림 댓글과 재업로드 비교 줄은 이번 범위가 아니어서 평문 그대로다.

**이유**
- 평문 세 줄은 눈에 띄지 않고, 편집할 때마다 새 댓글이 쌓였다. 하나의 댓글이 현재 상태를 보여 주면 이슈를 연 사람이 지금 해야 할 일을 바로 안다.
- 해결 상태를 남기면 "누가 고쳤는지"를 댓글 수정 기록으로 따라갈 수 있고, 깨끗한 이슈에 댓글을 달지 않아 소음이 없다.

**대가**
- 표는 Jira 모바일 앱에서 그려지지 않는다(ADF 문서). 제목 패널은 보인다.
- 같은 이슈에 작업 두 개가 동시에 처음 탐지하면 댓글이 두 개 생길 수 있다(속성 기록은 마지막 것). 다음 쓰기부터는 하나만 고쳐 쓴다. 데모 이슈는 새로 다는 작업을 데모 작업 하나로 정해 이 경우가 없다([결정 41](#41-데모-이슈-새-알림-댓글은-데모-작업-하나만-달고-지우기-기록은-실제로-지운-것만-뺀다)). 일반 이슈는 사람이 편집하는 간격이 트리거 지연보다 길어 드물다.
- 댓글 수정은 Jira 알림(감시자)을 보낼 수 있다. 내용이 바뀐 때만 고쳐 써서 줄였다.
- 매니페스트·scope 변경 없음(댓글 PUT은 기존 `write:jira-work`). 이슈 속성 하나(`pii-scan-comment`)가 늘었다.

---

## 28. "Ask Rovo" 버튼: 보고서·감사 로그·상세 보기에서 PII Scanner 에이전트 채팅을 질문과 함께 연다. `app.rovo`를 넣는다

**결정**
- **API**: `@forge/bridge`의 `rovo.open({ type: 'forge', agentKey, agentName, prompt })`와 `rovo.isEnabled()`
  ([Forge bridge rovo](https://developer.atlassian.com/platform/forge/apis-reference/ui-api-bridge/rovo/), 2026-12 확인).
  - "All Jira modules"에서 지원되고, 같은 앱의 Forge 에이전트만 열 수 있다. scope·manifest 항목은 필요 없다.
  - 문서에 최소 버전이 없어 npm 패키지로 확인했다: `rovo.open`은 5.9.0, `isEnabled`는 5.12.0부터. 4.5.3 → **7.5.0**(최신)으로 올렸다.
    5~7의 major 변경(macro `emitReadyEvent`, TypeScript 5, `GetMetadataResult.currentVersion` 제거)은 이 앱이 쓰는 `invoke`·`view`·`router`와 관계없다.
  - bridge는 에이전트 key·이름이 30자를 넘으면 거절하고, 지원하지 않는 화면이면 `BridgeAPIError`를 던진다.
- **에이전트**: key `pii-scanner`, 이름 `PII Scanner`(manifest와 같아야 한다. 테스트가 확인). 값은 `static/main/src/rovoPrompt.mjs` 한곳에.
- **버튼 3곳과 질문**(문구는 `en.json`·`ko.json`의 `rovo.prompt.*`, 화면 언어로):
  - 준수 보고서 탭: 프로젝트·기간(날짜 입력값)의 보고서 요약 + 먼저 처리할 위험 3가지와 다음 조치.
  - 감사 로그 탭(프로젝트 범위일 때만): 기간 중 고위험 탐지가 늘어난 이슈와 원인. 기간을 안 고르면 "최근 30일".
  - 상세 보기(첨부파일·이슈 본문, 탐지가 있을 때): 탐지된 유형 ×건수(최대 10개)가 PIPA·GDPR·CCPA·APPI에서 어떤 의무와 관련되는지.
- **질문에 넣는 것(결정 1)**: 프로젝트 키·이슈 키·파일 이름·기간·유형 이름·건수만. 상세 보기의 `masked` 필드는 읽지도 않는다(테스트가 가짜 마스킹 값이 질문에 없는지 확인).
  키·날짜는 형식 검사를 통과한 값만, 파일 이름은 한 줄·120자로 자른다.
- **Rovo가 꺼진 사이트**: `rovo.isEnabled()`가 `true`가 아니거나 실패하면(옛 호스트 등) 버튼을 그리지 않는다. 사이트 단위라 한 번만 묻는다.
  `open()`이 실패하면 버튼 옆에 "여기서는 Rovo 채팅을 열 수 없습니다. Jira 상단 바에서 Rovo를 열고 PII Scanner 에이전트를 고르세요."를 보인다.
  인쇄(`no-print`)에는 나오지 않는다.
- **에이전트가 기존 액션으로 답하게**: 에이전트 prompt에 버튼 질문 3종의 답하는 법을 넣었다.
  - 보고서: get-scan-summary·get-project-attachments·get-exceptions(기간)·get-audit-summary로 위험 순위(고위험 → 검사 안 됨/불가 → 예외).
  - "고위험이 늘어난 이슈": 앱에는 이슈별 이력이 없다. 새 액션 대신 `get-project-attachments` 결과에 `uploadedAt`(Jira 첨부 `created`)·`scannedAt`(결과 속성)을 더해,
    기간 감사 요약 + 기간 안에 올라오거나 스캔된 고위험 파일을 이슈별로 묶고 "현재 결과 기준이지 이슈별 추이가 아님"을 말하게 했다. 원인 후보: 새 업로드·재업로드·예외 자동 해제·스캔 대상/국가 팩 켜짐·수동 재스캔.
  - 법 의무: 도구 없이 유형 이름으로 법별 개인정보/민감정보 여부와 일반 의무(근거·동의, 최소화·보관, 안전조치, 접근 제한, 유출 통지, 정보주체 권리)를 답하고 법률 자문이 아님을 밝힌다.
- **`app.rovo`**: `tag: piiscan`(8자 이하, 스킬 이름 앞에 `<tag>-`로 붙는다), description 99자(100자 이하), keywords `pii, privacy, gdpr, compliance, personal-data`(합 37자, 50자 이하)
  ([manifest reference — Rovo metadata](https://developer.atlassian.com/platform/forge/manifest-reference/#rovo)). Forge CLI 16.0.0 `forge lint` 경고 0. scope 변경 없음.
  결정 25의 "CLI가 지원하면 넣는다"를 마친다.

**이유**
- 보고서·감사 로그·상세 보기를 보는 사람(개인정보 담당자·관리자)이 바로 다음 질문을 에이전트에 넘기면 에이전트를 찾아 질문을 다시 쓰는 단계가 없어진다.
- 질문이 사용자 화면을 떠나 Rovo 대화 기록에 남으므로 값은 넣지 않는다. 에이전트는 필요한 건수를 액션으로 다시 읽는다.
- 이슈별 고위험 추이를 정확히 주려면 감사 이벤트를 이슈별로 모으는 새 액션(manifest·함수 추가)이 필요하다. 제출 전 반나절 작업 범위를 넘어 현재 결과 + 시각으로 대신했다.

**대가**
- 파일 이름은 질문에 들어간다(작업 지시 범위). 파일 이름 자체에 개인정보가 있으면(예: 사람 이름이 든 파일명) 대화 기록에 남을 수 있다. 결과 목록·감사 로그에도 이미 파일 이름은 저장된다(PRIVACY.md).
- "늘어난 이슈" 답은 이슈별 이전 값과 비교하지 않는다. 본문(요약·설명·댓글) 탐지 시각은 액션에 없어 첨부파일 기준이다.
- `rovo.open`이 Rovo가 꺼진 사이트에서 어떻게 동작하는지는 문서에 없다. `isEnabled`로 숨기는 것으로 피하고, 실제 사이트에서 확인한다.
- `@forge/bridge` major 3단계를 올렸다. 빌드·lint는 통과했지만 Jira 안에서 화면 동작(조회·상세·삭제·이슈 열기)을 한 번 확인해야 한다.

---

## 27. 데모 데이터 버튼: 관리자 설정에서 고른 프로젝트에 가짜 샘플 이슈를 만들고 지운다

> 결정 44로 development 환경 전용이 되었다(staging·production에서는 메뉴를 숨기고 서버가 `demo_dev_only`로 거절).

**결정**
- **위치**: 관리자 설정(`jira:adminPage`)의 새 섹션 "데모 데이터". 프로젝트를 고르고 확인 창을 거쳐 "데모 데이터 만들기"·"데모 데이터 지우기".
  메인 화면 빈 상태에는 넣지 않았다(메인 화면은 모든 사용자가 보는데, 만들 수 있는 사람은 관리자뿐).
- **권한(서버)**: `mypermissions`로 프로젝트 보기 + (프로젝트 관리자 또는 Jira 관리자). 만들 때는 이슈·첨부파일·댓글 생성, 지울 때는 이슈 삭제 권한도 확인한다
  (`demoPermissionProblem`). Jira 쓰기는 모두 `asUser()` — 이슈·첨부·댓글이 버튼을 누른 사람 이름으로 남고 Jira 권한이 그대로 적용된다.
- **만드는 것**: 이슈 4개(`src/demoData.js` `DEMO_ISSUES`). 요약은 `[PII Scanner demo]`로 시작하고 라벨 `pii-scanner-demo`를 붙인다.
  Jira 라벨에는 공백을 넣을 수 없어 요청의 "[PII Scanner demo] 라벨"은 요약 접두어 + 공백 없는 라벨로 나눴다.
  - 고객 명단: xlsx·csv·pdf, 설명에 주민등록번호·카드·이메일, 댓글에 전화번호
  - 계약서: docx·hwpx·pptx·zip·txt
  - 주문 내역: 카드 체크섬을 우연히 통과하는 주문번호(오탐 예외 시연), 체크섬이 틀린 비슷한 값(탐지 0)
  - 암호 ZIP: "검사 불가"(clean이 아님) 시연, 댓글에 이메일
  값은 모두 `samples/demo`와 같은 가짜 값이다. 샘플 파일은 기본 팩(PIPA)만으로 결과가 나오는 것만 골랐다(설정을 바꾸지 않아도 보이게).
- **샘플 파일을 함수 번들에 넣는 법**: Forge 함수 번들은 JS 모듈만 확실히 담기므로 실행 중 `fs`로 `samples/`를 읽지 않는다.
  `scripts/make-demo-bundle.js`가 샘플 11개(약 17KB)를 base64로 `src/demoFiles.js`에 쓰고, 테스트가 `samples/demo`와 바이트 단위로 같은지 확인한다.
- **첨부 업로드**: `POST /rest/api/3/issue/{key}/attachments`, multipart 필드 이름 `file`, 헤더 `X-Atlassian-Token: no-check`(Jira REST 문서).
  `@forge/api` 4.x의 `requestJira`는 node-fetch 2를 써서 표준 `FormData`를 본문으로 보내지 못하므로 multipart 본문을 Buffer로 직접 만든다(`buildMultipart`).
- **자동 스캔**: 첨부파일 생성 트리거에는 `ignoreSelf`가 없어 평소처럼 스캔된다. 이슈 본문 트리거는 `ignoreSelf: true`라 앱이 `asUser`로 만든 이슈의 이벤트가
  오는지 문서로 확정할 수 없어, 만든 뒤 본문 스캔 작업을 큐에 직접 넣는다(20초 뒤, 트리거와 같은 `auto`). 두 번 돌아도 결과는 덮어쓰고, 건수가 같으면 알림 댓글을 다시 달지 않는다.
- **중복·지우기**: 프로젝트에 `pii-scanner-demo` 라벨 이슈가 있으면 만들지 않는다(`demo_exists`). 만든 이슈 ID·키는 Forge KVS `demo-issues:<KEY>`에 남기고,
  지울 때는 **라벨 + 요약 접두어 + 이 기록에 있는 ID** 셋이 모두 맞는 이슈만 지운다 — 누가 실제 이슈에 같은 라벨을 붙여도 지워지지 않는다.
  일부만 만들어졌어도 기록은 남겨 지울 수 있게 한다.
- **감사 로그**: 이슈마다 `kind: demo`, 실행 방식 `demo`, 결과 `demo_created`(붙인 파일 수) / `demo_removed` / 실패는 `error` + 코드. 값은 없다.
  준수 보고서·Rovo 감사 요약 집계에는 넣지 않는다(준수 조치가 아니라 시연용).
- **scope**: 바뀌지 않는다. 이슈·댓글·첨부 생성과 이슈 삭제는 `write:jira-work`, createmeta·mypermissions·검색은 `read:jira-work`(Jira REST OpenAPI 확인).

**이유**
- 심사위원·평가자가 설치 직후 가짜 데이터로 바로 체험할 수 있어야 한다. 샘플을 직접 내려받아 올리는 것보다 빠르고, 실제 개인정보를 쓸 일이 없다.
- 데모 이슈 삭제는 되돌릴 수 없으므로 지울 대상을 세 조건으로 좁혔다.

**한계**
- 프로젝트에 필수 필드가 있으면 이슈 생성이 실패한다(`demo_create_failed`).
- Forge 리졸버 시간 안에 끝나도록 이슈 4개·파일 11개로 작게 유지한다.

---

## 26. 보안·개인정보 문서를 두고, 개인 데이터 보고(accountId)는 이번 빌드에서 구현하지 않는다. 쓰지 않는 리졸버는 지운다

**결정**
- 루트에 `SECURITY.md`, `PRIVACY.md`(영문), `docs/SECURITY.ko.md`, `docs/PRIVACY.ko.md`(한국어), `docs/threat-model.md`를 둔다.
  데이터 흐름은 Mermaid(README·PRIVACY)와 `docs/brand/data-flow.svg`(영상·Devpost용). 내용은 코드와 맞춘다: 파일 이름·accountId·예외 사유처럼 실제로 저장하는 것을 숨기지 않는다.
- **개인 데이터 보고**: 2026-12 확인한 Atlassian 문서([Forge 사용자 개인정보 가이드](https://developer.atlassian.com/platform/forge/user-privacy-guidelines/),
  [Privacy API](https://developer.atlassian.com/platform/forge/runtime-reference/privacy-api/))는 개인 데이터를 저장하는 앱이
  `report:personal-data` scope로 accountId를 주기적으로(기본 7일) 보고하고 `closed` 계정의 데이터를 지우라고 한다. accountId만 저장하는 앱에 적용되는지는 문서에 명시되어 있지 않다.
  이 앱은 감사 로그 실행자와 예외 지정자로 accountId를 저장하므로 적용된다고 보는 것이 안전하다. 그러나 이번 빌드에서는 구현하지 않는다.
  - scope가 바뀌어 모든 설치가 업그레이드 승인(`forge install --upgrade`)을 다시 해야 한다. 제출 직전에 오너 결정 없이 바꿀 일이 아니다.
  - 예외 지정자는 여러 이슈의 이슈 속성에 흩어져 있어, 닫힌 계정을 지우려면 새 인덱스 속성이나 결과가 있는 이슈 전체 훑기가 필요하다. 감사 로그도 실행자 인덱스가 없어 시간 인덱스 전체를 읽어야 한다.
  - 추정 1.5~2일(scheduledTrigger 주 1회 보고 + 닫힌 계정 익명화 + 테스트 + 실제 사이트 확인). PRIVACY.md에 현재 상태를 그대로 적었다.
- **서버 권한 보강**(문서를 코드와 맞추다 찾은 것):
  - `scanAttachment`·`getScanDetail` 리졸버가 화면이 보낸 `issueId`를 그대로 믿고 앱 권한으로 결과 속성·알림 댓글을 썼다. 이제 Rovo `scan-attachment`처럼
    사용자 권한으로 이슈를 읽어 첨부파일이 그 이슈에 있는지 확인하고, 파일 이름도 Jira 값을 쓴다.
  - `getScanResult`·`getScanSummary` 리졸버를 지웠다. 화면에서 쓰지 않았고, `getScanResult`는 사용자 권한 확인 없이 앱 권한으로 이슈 속성(파일 이름·건수)을 읽어 돌려줬다.
  - `getSettingsPage`·`getCustomRules`는 커스텀 룰 패턴을 Jira 관리자에게만 돌려준다(키워드에 사람 이름이 들어갈 수 있다). 리졸버는 메인 화면과 공유되므로 관리자 화면이 아니어도 호출될 수 있다.

**이유**
- 개인정보를 다루는 도구는 무엇을 저장하는지 정직하게 보여 줘야 믿을 수 있다. 과장하지 않고 한계를 함께 적는다.

---

## 25. Rovo 액션 6개를 다른 에이전트도 쓰게 내보내고(rovo:mcp·rovo:skill), 유형 이름은 패턴 ID + 영어 이름으로

**결정**
- **유형 이름**: 액션 결과의 `findingsByType`은 `{ patternId, type, count, … }`이다. `type`은 화면 `en.json`의 `patterns`(= `commentText.js` `PATTERN_NAMES.en`)와 같은 영어 이름이고, 커스텀 룰은 룰 이름 그대로 `custom: true`. 저장된 결과의 키가 패턴 ID가 아니고 한국어 이름만 있어도 이름(패턴 정의의 `name`, `PATTERN_NAMES.ko`)으로 ID를 거꾸로 찾는다(`src/agentViews.js` `typeLabel`). 프롬프트에 "유형 이름은 사용자 언어로 옮겨 답하고, 한국어 질문이면 한국어 이름(예: 주민등록번호), 커스텀 룰은 그대로, 한 답에 언어를 섞지 않는다"를 넣었다. 결정 23의 "Rovo 응답의 유형 이름은 여전히 한국어"를 대신한다.
- **새 액션 3개** (모두 건수만, `src/agent.js` + 순수 함수 `src/agentViews.js`):
  - `check-text-for-pii`(GET): 텍스트(최대 50,000자)를 관리자가 켠 국가 팩·패턴·커스텀 룰로 스캔해 탐지 여부, 유형별 건수·위험도만 돌려준다. 텍스트·마스킹 값·위치는 저장하지도 돌려주지도 않는다. 프로젝트를 알면(입력 `projectKey` 또는 화면 컨텍스트) 사용자가 그 프로젝트를 볼 수 있는지(`asUser` `mypermissions` BROWSE_PROJECTS) 확인하고, 감사 로그에 `trigger: agent`, 새 대상 `source: agent_text`("Rovo 텍스트 검사")로 건수만 남긴다. 프로젝트를 모르면 기록하지 않고 `auditLogged: false`.
  - `get-exceptions`(GET): 프로젝트 예외 목록 — 이슈 키, 대상(첨부파일·이슈 본문), 유형, 지정자(accountId + 표시 이름), 일시, 지정할 때 건수. `since`·`until`(ISO 날짜)·`exceptionType`으로 거른다. 최대 100건. 준수 보고서와 같은 `statusSummary()`로 집계 속성(`pii-scan`)에서 읽는다.
  - `get-audit-summary`(GET): 프로젝트·기간(기본 30일, 최대 400일, 이벤트 최대 1,000건)의 스캔 수, 탐지가 있던 스캔, 위험도별 탐지 건수, 대상별 스캔 수, Rovo 텍스트 검사 수, 삭제 수, 예외 지정·해제·자동 해제 수, 실행 방식별 수. 목록(행)은 돌려주지 않는다.
- **사유(결정 17 수정)**: 예외 사유는 감사 로그를 볼 수 있는 사람(프로젝트 관리자·Jira 관리자, 결정 13 — 준수 보고서와 같은 권한)에게만 넣는다. 넣기 전에 모든 국가 팩 + 커스텀 룰로 다시 스캔해 탐지가 있으면 사유를 빼고 `reasonWithheld: 'contains_personal_data'`를 단다. 그 밖의 사용자에게는 유형만. 감사 로그에는 지금처럼 사유를 넣지 않는다.
- **권한**: Jira 조회는 모두 `asUser()`. `get-audit-summary`는 `canViewAudit`(감사 로그와 같음)이 아니면 `forbidden`. 새 OAuth scope는 없다(`read:jira-work`·`read:jira-user`·`storage:app`로 충분).
- **다른 에이전트가 재사용**: 2026-11 Forge 문서 기준 정식 방법은 두 가지다.
  - `rovo:mcp`(Preview): 액션을 도구로 내보내 Rovo Studio의 고객 에이전트가 추가할 수 있다(사이트 관리자가 켜면 외부 MCP 클라이언트도). 앱당 1개, 도구 최대 50개. `pii-scanner-tools`에 액션 6개를 모두 넣었다.
  - `rovo:skill`(Preview): `SKILL.md` 지시문 + 같은 앱 액션 의존성. 에이전트의 `skills:`에 넣어야 쓸 수 있다(지금은 같은 앱 에이전트만 — Rovo Chat·다른 에이전트가 찾게 하는 Skills Registry는 RFC 단계). `pii-safe-posting`(올리기 전 검사), `pii-compliance-review`(요약·위험 파일·예외·감사)를 `skills/`에 두고 PII Scanner 에이전트에 연결했다.
- 액션 설명은 다른 에이전트도 읽으므로 각 설명에 "무엇을 돌려주는지, 언제 쓰는지, 값은 돌려주지 않는다"를 쓴다(lint 한도 255자). 날짜·예외 유형 입력도 형식 검사 후에만 쓴다(`normalizeDateInput`, `normalizeExceptionType`).

**이유**
- 영어로 물었는데 "주민등록번호"가 섞이면 데모·심사에서 품질이 떨어져 보인다. 이름을 LLM 번역에만 맡기지 않고 영어 원본 + 안정된 ID를 주면, 다른 에이전트도 같은 값으로 자기 사용자 언어로 보여줄 수 있다.
- Codegeist 2026 Best Agents 규칙("rovo:agent, … or apps with reusable rovo:skill and rovo:action modules that other agents can invoke as tools")과 Business Teams 대상(개인정보 담당자·법무·보안)에 맞추려면, 남이 올리기 전에 확인할 수 있는 검사 도구와 증빙(예외·감사) 질문이 필요하다.
- 사유는 서버가 지정할 때 이미 스캔하지만, 그 뒤 켠 팩·룰이 바뀌면 탐지될 수 있다. 다시 스캔해 빼면 결정 1을 지킨다. 관리자에게만 주는 것은 준수 보고서와 같은 기준이다.
- 텍스트 검사를 아무 프로젝트에나 기록하게 두면 볼 수 없는 프로젝트의 감사 로그에 이벤트를 넣을 수 있어 프로젝트 보기 권한을 확인한다.

**대가**
- `get-exceptions`는 첨부파일이 있거나 본문 탐지가 있는 이슈만 찾으므로(목록 JQL과 같다), 첨부파일 없는 이슈의 본문 예외는 빠질 수 있다(준수 보고서도 같다). 고치려면 `exceptionCount` 인덱스를 추가해야 한다(매니페스트 인덱스 변경).
- 프로젝트 없이 부른 텍스트 검사는 감사 로그에 남지 않는다.
- `app.rovo`(tag·description·keywords)는 2027-01-05부터 `rovo:skill`·`rovo:mcp`가 있는 앱에 필수다. 지금 CLI 13.5.0과 최신 `@forge/manifest` 13.10.0 스키마에 아직 없어 넣으면 lint 오류가 난다 → CLI가 지원하면 넣는다(lint 경고로 표시됨). → 결정 28에서 넣었다(CLI 16.0.0).
- 매니페스트 변경: 액션 3개·함수 3개 추가, `rovo:mcp` 1개, `rovo:skill` 2개, 에이전트 프롬프트·대화 시작 문구·`skills`. scope 변경 없음 → 배포 후 `forge install --upgrade`는 필요 없다(Forge가 scope 변경이 없으면 자동 반영).
- 에이전트 key를 `pii-compliance-advisor`에서 `pii-scanner`로 바꿨다(오너 승인). 표시 이름은 그대로 `PII Scanner`. 채팅 머리글에 옛 이름이 남던 문제 때문이며, 아래 메모 참고.

**메모: 채팅 머리글의 옛 이름 "PII Compliance Advisor"**
- 코드·매니페스트·프롬프트에는 옛 이름이 없다(2026-12-02 `c500850`에서 바꿈). 에이전트 목록·"New chat with PII Scanner"는 새 이름이다.
- Forge 문서·커뮤니티에 같은 증상의 공식 설명은 찾지 못했다. 가장 그럴듯한 원인은 Rovo가 대화(또는 사이트별 에이전트 레코드)를 만들 때 에이전트 표시 정보를 저장해 두고 머리글·아이콘 대체 텍스트에 그것을 쓰는 것이다. 같은 key라 같은 에이전트로 이어지고, 이름 변경이 그 저장본에 반영되지 않는다(추정).
- 먼저 해 볼 것: 새 배포 후 **새 대화**를 열어 머리글 확인, 다른 브라우저·시크릿 창, 앱 제거 후 재설치(development 사이트). 재설치로 사라지면 캐시 문제다.
- **오너 승인으로 key를 변경했다** (`pii-compliance-advisor` → `pii-scanner`). Rovo에게는 다른 에이전트이므로 새 이름으로 새로 등록되어 머리글 문제가 사라질 것으로 본다. production은 아직 배포 전이라 영향이 없다. **development에서는 새 에이전트로 등록되어 기존 에이전트가 사라지고 기존 대화(와 Studio에서 참조한 에이전트)는 끊긴다.** 바꾼 것은 `manifest.yml`의 `rovo:agent` key와 문서의 key 표기(README·README.ko·devpost)뿐이고, 액션·함수·스킬·MCP key는 그대로다. 배포 후 새 대화에서 머리글 이름을 확인한다.

---

## 24. 일본 APPI 팩을 추가하고(기본 꺼짐), 전각 문자는 엔진에서 반각으로 바꾼다

**결정**
- 국가 팩 `jp-appi`(설정 화면 "APPI (Japan)" / "APPI (일본)")를 추가한다. 패턴(`src/patterns/appi.js`, 출처는 코드 주석):

  | 패턴 ID | 내용 | 검증 | 위험도 |
  |---|---|---|---|
  | `jp-my-number` | 마이넘버(個人番号) 12자리, 무구분·공백·하이픈 4-4-4 | 검사 숫자(総務省令第85号 第5条, mod 11 가중치) | 높음 |
  | `jp-corporate-number` | 법인번호 13자리 | 검사 숫자(国税庁, 앞자리 = 9 − Σ mod 9) | 낮음, **기본 꺼짐** |
  | `jp-residence-card` | 재류카드번호 영문2+숫자8+영문2 | 형식(공개 검사 숫자 없음) | 높음 |
  | `jp-passport` | 여권 영문2+숫자7 (外務省) | 문맥 旅券·パスポート·passport | 높음 |
  | `jp-driver-license` | 운전면허 12자리 | 문맥 運転免許·免許証 (11번째 자리 검사 숫자의 계산식은 경찰청이 공개하지 않아 검사하지 않음) | 높음 |
  | `jp-pension` | 기초연금번호 4+6자리 (日本年金機構) | 문맥 年金 | 높음 |
  | `jp-health-insurance` | 보험자번호·피보험자 기호·번호 | 문맥 被保険者·保険証·保険者番号 (바로 앞 25자, 날짜·금액 제외) | 중간 |
  | `jp-phone` | 휴대 060/070/080/090, IP 050(11자리), 고정 10자리(한 자리 시외국번은 03·06만), `03(1234)5678`, `+81` | 자릿수, 0120·0570 등 서비스 번호 제외 (総務省 電気通信番号) | 낮음 |
- 마이넘버는 체크섬이 맞아도 12자리 업무 번호(주문·송장·추적 번호, 일본 택배 송장도 12자리가 많다)와 겹치므로, 가까운 문맥이 注文·伝票·追跡·order·tracking 등이면 빼고, 문맥이 없으면 `yyyyMMddHHmm` 시각 모양도 뺀다. 마이넘버 문맥(個人番号·マイナンバー)과 업무 번호 문맥이 둘 다 범위 안에 있으면 더 가까운 쪽을 따른다.
- 일본어는 띄어쓰기가 없으므로 정규식은 `\b` 대신 "앞뒤가 숫자·영문이 아님" 검사를 쓰고(한자·가나 바로 옆 번호도 잡힘), 문맥 범위는 앞 40자·뒤 12자로 좁힌다.
- **기본값**: 팩은 GDPR·CCPA와 같이 꺼져 있다(`DEFAULT_SETTINGS.activePacks`는 계속 `['kr-pipa']`). 기존 설치의 동작은 바뀌지 않고, 관리자가 설정 → 국가 팩에서 켠다.
- **기본 꺼짐 패턴**: 패턴에 `defaultOff: true`를 둘 수 있다(지금은 `jp-corporate-number`뿐). 팩을 켜도 관리자가 패턴 설정에서 켜야 찾는다. 저장은 `settings.enabledPatterns`(켠 기본 꺼짐 패턴)이고, `getSettings`는 기본 꺼짐 패턴 중 켜지 않은 것을 `disabledPatterns`에 합쳐 돌려준다 → 화면·보고서·감사 로그는 지금처럼 `disabledPatterns` 하나만 본다. 엔진(`scanText`)도 `optInPatternIds`에 없는 기본 꺼짐 패턴은 건너뛴다.
- **전각 정리**: `scanText`가 모든 팩에 앞서 `normalizeText`(`src/engine/normalize.js`)로 U+FF01–FF5E(전각 숫자·영문·기호), 전각 공백, 하이픈 계열(‐ ‑ ‒ − ﹣)을 반각으로 바꾸고, – — ― ー ｰ는 앞뒤가 숫자일 때만 `-`로 바꾼다(パスポート의 장음 부호는 그대로). 한 글자를 한 글자로 바꾸므로 `offset`·`length`와 겹침 규칙(결정 21)은 원문 기준 그대로이고, 마스킹 값은 반각으로 나온다.
- 겹침(결정 21): `jp-driver-license`(문맥)가 `jp-my-number`·`kr-driver-license`를, `jp-my-number`가 `kr-driver-license`(12자리 무구분)를, `jp-pension`이 `kr-health-insurance`·`kr-brn`·`jp-health-insurance`를 이긴다. 한국·일본 형식이 같은 전화번호(031-123-4567, 070-1234-5678)는 `common-phone-kr`가 `jp-phone`을 이겨 지금처럼 한국 번호로 한 번만 센다.
- 이름은 패턴 ID로 `en.json`·`ko.json`·`commentText.js`에 넣었다. JQL `piiType`·Rovo·보고서는 패턴 ID를 쓰므로 따로 바꿀 것이 없다(결정 23). Rovo 프롬프트에 APPI를 적었다.

**이유**
- 일본 고객·지사가 있는 사이트에서 마이넘버·재류카드가 첨부파일·본문에 섞여 올라온다. 일본 문서는 번호를 전각으로 쓰는 일이 많아 정규식만으로는 놓친다. 정리를 엔진에 두면 한국 문서의 전각 숫자·`＠` 이메일도 함께 잡힌다.
- 법인번호는 国税庁이 공개하는 법인 식별번호로 개인정보가 아니다. 그래도 계약서·거래처 목록에서 찾고 싶은 조직이 있어 패턴은 두되 기본으로 끈다. 기존 설치에 새 설정 키를 강제로 쓰지 않으려고 "켠 목록"(opt-in)으로 저장한다.
- 체크섬이 공개된 번호만 체크섬으로 검증하고, 공개되지 않은 운전면허 검사 숫자는 추측해서 구현하지 않는다(틀린 계산식은 진짜 번호를 놓친다).

**대가**
- 전각 정리는 APPI 팩을 켜지 않은 사이트에도 적용된다: 전에는 놓치던 전각 주민등록번호·이메일 등이 이제 잡혀 건수가 늘 수 있다.
- 문맥이 필요한 패턴은 표 머리글과 값이 멀리 떨어진 표(엑셀 열 머리글 등)에서는 놓칠 수 있다.
- 한국·일본 팩을 함께 켜면 형식이 같은 전화번호는 한국 번호로, 12자리 무구분 숫자가 마이넘버 체크섬을 통과하면 한국 운전면허 대신 마이넘버로 센다.
- 매니페스트 변경은 Rovo 프롬프트 문구뿐.

---

## 23. 알림 댓글은 설정한 언어(기본 영어)로, JQL `piiType`은 패턴 ID로

**결정**
- 관리자 설정 → 알림에 "댓글 언어"(`commentLanguage`: `en` | `ko`)를 둔다. **기본값은 영어**이고, 이 값이 저장돼 있지 않은 기존 설치도 영어로 읽는다(`getSettings`가 모르는 값·빈 값을 `en`으로 맞춤). 사이트 전체에 하나이며, 화면은 계속 각 사용자의 Jira 언어를 따른다.
- 앱이 쓰는 댓글은 세 가지뿐이다: 첨부파일 탐지, 이슈 본문 탐지, 그 뒤에 붙는 재업로드 비교 한 줄(예외 자동 해제는 감사 로그에만 남고 댓글이 없다). 세 문구를 모두 `src/commentText.js`의 영어·한국어 두 벌로 만든다. 예:
  - `[PII detected] Possible personal data was found in the issue text.` / `Description: Resident registration no. (KR) 1 (values are not shown)` / `Review and edit if needed. Jira's change history may keep earlier text.`
  - `New version of reupload-test.txt (vs. previous file with the same name): Email address +2`
- 패턴 표시 이름은 저장된 이름(`byPattern.name`, 한국어)이 아니라 **패턴 ID로** 언어별 이름을 찾는다. 이름 표는 화면 `en.json`·`ko.json`의 `patterns`와 같고, 테스트가 둘이 같은지와 모든 기본 패턴에 이름이 있는지 확인한다. 커스텀 룰은 관리자가 지은 이름을 그대로 쓴다.
- JQL `piiType`(집계 `pii-scan.types`)은 한국어 이름 대신 **패턴 ID**(`kr-rrn`, `common-email` …)로, 커스텀 룰은 룰 이름으로 쓴다. 집계 스키마 v6. 저장된 파일·본문 결과(`byPattern`, 키가 패턴 ID)는 그대로이고 `name`도 계속 저장한다(화면·Rovo가 씀).
- 앱 댓글 판별은 문구에 기대지 않는다. 작성자 `accountType: app`·이 앱 계정 ID가 먼저이고(결정 20), 계정 유형이 빠진 이벤트에서만 첫 줄 표식을 보는데 영어 `[PII detected]`와 이전 한국어 `[개인정보 탐지]`를 모두 알아본다.
- 설정 변경 감사 로그에 `commentLanguage`를 남긴다.

**이유**
- 데모·심사가 영어이고 대부분의 사이트도 영어를 쓴다. 댓글은 이슈를 보는 모든 사람에게 같은 글로 남으므로 사용자별 언어를 따를 수 없어 사이트 설정으로 했다.
- `piiType`에 한국어 이름이 들어가면 영어 사이트에서 검색어를 알 수 없고, 표시 이름을 고치면 검색이 깨진다. 패턴 ID는 언어와 무관하고 바뀌지 않는다.
- `piiType` 변경 영향 조사: `types`를 읽는 곳은 JQL 인덱스(`manifest.yml`의 `searchAlias: piiType`)뿐이다(화면·Rovo·보고서는 `byPattern`을 쓴다). 값은 스캔 결과에서 매번 다시 계산되므로 집계를 다시 만드는 모든 경로(다시 스캔, 삭제, 예외, 스캔 대상 설정 저장 후 백그라운드 재집계)에서 새 값으로 바뀐다. 아직 정식 배포 전이라 저장된 필터를 쓰는 사용자도 없다. 그래서 바꾸는 것이 안전하다고 판단했다.

**대가**
- 이전에 스캔한 이슈는 집계가 다시 만들어질 때까지 한국어 이름이 남아, 한동안 `piiType = "kr-rrn"`과 `piiType = "주민등록번호"`가 섞인다. 저장된 필터는 ID로 바꿔야 한다.
- 매니페스트 변경 없음(인덱스 경로·타입이 같다).
- Rovo 응답의 유형 이름은 여전히 저장된 한국어 이름이다(에이전트가 사용자 언어로 옮겨 답한다).

---

## 22. ZIP 압축 파일은 안의 지원 형식 파일을 검사하고, 제한을 넘으면 검사 불가로 둔다

**결정**
- `.zip`을 지원 형식에 넣는다. 안에 든 지원 형식 파일(txt·xlsx·pdf·docx·hwpx 등)을 각각 기존 파서로 뽑아 이어 붙인 뒤 한 번에 스캔한다. 건수는 압축 파일 하나의 결과로 저장한다(안쪽 파일 이름·값은 저장하지 않음). 파일 이름은 스캔 텍스트에 넣지 않는다.
- 압축 폭탄·과도한 작업 방지(`src/parsers/archive.js`):
  - 항목 1,000개 초과, 또는 풀어 낸 크기 합계 20MB 초과(중첩 포함) → 파일 전체를 검사 불가(`archive_limit`).
  - 항목 하나가 5MB 초과(선언된 크기가 아니라 실제로 풀면서 확인), zip 안 zip 안의 zip(중첩 2단계부터), 101번째 이후 파일 → 그 항목만 건너뜀.
  - 업로드된 zip 자체의 5MB 제한은 다른 형식과 같다.
- 암호가 걸린 항목은 건너뛴다. 검사한 파일이 하나도 없으면 암호 항목이 있을 때 `encrypted`("검사 안 됨 · 암호"), 아니면 `archive_no_supported`. 둘 다 "깨끗함"으로 보지 않는다.
- 안에서 건너뛰었거나 일부만 검사한 파일(이미지 쪽이 있는 PDF 등)이 있으면 경고 `archive_skipped:<건너뛴 수>/<전체 수>` → "일부만 검사". 감사 로그에도 이 형식의 경고만 남긴다.
- 폴더 항목, `__MACOSX/`, `.DS_Store` 같은 메타데이터는 파일 수에 넣지 않는다.

**이유**
- 고객 명단·증빙 서류를 zip으로 묶어 올리는 일이 흔하다. 전에는 `unsupported_format`으로 남아 가장 많이 담긴 파일을 놓쳤다(파서 `zip.js`는 이미 있었지만 확장자 표에 없었다).
- 이미지 PDF(결정 4)와 같은 원칙: 열지 못한 것은 "0건"이 아니라 "검사 안 됨/일부만"으로 보여야 한다.

**대가**
- 제한에 걸린 큰 압축 파일은 검사되지 않는다(사용자가 풀어서 올려야 한다).
- 7z·rar·tar.gz는 여전히 지원하지 않는다. ZIP64(4GB 넘는 항목)는 크기 제한으로 건너뛴다.
- 매니페스트 변경 없음.

---

## 21. 같은 문자열을 여러 패턴이 잡으면 더 구체적인 패턴 하나만 센다

**결정**
- 패턴에 `overrides: [패턴 ID…]`를 둘 수 있다. 같은 구간(시작 위치와 길이가 모두 같은 문자열)을 두 패턴이 잡았고 한쪽이 다른 쪽을 `overrides`에 적었으면, 적힌 쪽 탐지를 뺀다(`resolveOverlaps`, `src/engine/scanner.js`).
- 적용: 외국인등록번호(`kr-alien-reg`)가 주민등록번호(`kr-rrn`)를, 사업자등록번호(`kr-brn`, 체크섬 검증)가 건강보험번호(`kr-health-insurance`, 10자리면 모두)를 이긴다.
- 구간이 조금이라도 다르면(부분 겹침) 둘 다 센다. `overrides`가 없는 패턴끼리(사용자 정의 룰 포함)는 전처럼 둘 다 센다.
- 이기는 패턴을 설정에서 끄면 그 탐지가 없으므로 진 패턴이 그대로 센다(예: 외국인등록번호를 끄면 주민등록번호 1건).

**이유**
- 외국인등록번호는 주민등록번호와 형식·체크섬이 같고 뒷자리 첫 숫자만 5~8이다. 주민등록번호 정규식이 1~8을 받으므로 외국인등록번호 하나가 두 유형으로 2건 집계되어 건수·JQL·보고서가 부풀었다(데모 샘플 작업에서 발견).
- 하이픈 없는 사업자등록번호 10자리도 같은 이유로 건강보험번호와 2건이 되었다.
- 어느 쪽이 더 구체적인지는 정규식만으로 판단하기 어렵다. 패턴 정의에 명시하면 규칙이 보이고 테스트하기 쉽다.

**대가**
- 새 패턴을 넣을 때 기존 패턴과 같은 문자열을 잡는지 확인하고 `overrides`를 적어야 한다.
- 이미 저장된 결과의 중복 건수는 다시 스캔해야 줄어든다.
- 매니페스트 변경 없음.

---

## 20. 앱이 단 댓글(이 앱·다른 앱·봇)은 본문 스캔 집계에서 뺀다

**결정**
- 댓글 작성자 계정 유형(`author.accountType`)이 `app`이면 본문 스캔 대상에서 뺀다. 이 앱뿐 아니라 같은 사이트에 설치된 다른 Forge·Connect 앱, 봇 계정이 단 댓글도 포함한다.
- 적용 범위: 댓글 생성·수정 이벤트(작업을 만들지 않음), 전체 재스캔(수동·일괄·재시도·백필·댓글 삭제 후 다시 스캔), 상세 보기의 마스킹 값. 세 경로 모두 `humanComments()`(`src/issueText.js`)로 같은 목록을 센다.
- 계정 유형을 모를 때(이벤트에 빠진 경우)는 전처럼 이 앱 계정 ID 또는 이 앱 댓글 첫 줄(`[개인정보 탐지]`)로 판단한다. 사람 계정(`atlassian`·`customer`)은 그 문구를 인용해도 검사한다.
- 설정 화면 "댓글" 설명: "앱이 단 댓글은 검사하지 않습니다".

**이유**
- 다른 PII 앱이 탐지 원문을 알림 댓글로 남기면, 같은 개인정보가 원래 소스와 그 앱 댓글에서 두 번 집계되어 건수·JQL(`piiTextCount`)이 부풀었다(사이트 확인에서 발견).
- 이 앱이 찾으려는 것은 사람이 쓴 내용에 들어간 개인정보다. 앱·봇 알림은 다른 소스를 옮긴 것이라 조치 대상이 아니다.

**대가**
- 봇·자동화 앱이 개인정보를 직접 만들어 댓글로 쓰는 경우는 놓친다(그 원본은 보통 다른 시스템에 있어 이 앱의 조치 범위 밖이다).
- 이미 저장된 결과에 들어간 다른 앱 댓글 건수는 그 이슈 본문을 다시 스캔해야 빠진다(수동 다시 스캔 또는 "이슈 본문 모두 스캔").
- 매니페스트 변경 없음.

---

## 19. 같은 이름 재업로드는 직전 파일과 유형별 건수만 비교한다

**결정**
- "같은 파일"은 **같은 이슈 안에서 파일 이름이 완전히 같은** 첨부파일이다(대소문자·공백 포함). 다른 이슈의 같은 이름은 비교하지 않는다.
- 새 파일이 스캔되면(자동·수동·일괄·재시도·상세·Rovo 모두 `saveFileSummary`를 거친다) 같은 이름 중 **직전 파일** — 첨부파일 ID가 이 파일보다 작은 것 중 가장 큰 것 — 의 유형별 건수와 비교해 증감을 만든다. 예: "계약서.xlsx 새 버전: 주민등록번호 +2, 이메일 −1", 같으면 "변화 없음". 직전 파일이 없으면 아무것도 표시하지 않는다.
- 직전 파일 후보: 지금 집계(`pii-scan.files`)에 있는 파일 + 이슈 속성 `pii-scan-versions`(이름별 최근 3개 결과의 유형별 건수, 최대 60개 이름, 24KB 안쪽). 첨부파일을 지우면 파일 결과 속성은 지워지지만 `pii-scan-versions`에는 남아, 지운 파일과도 비교된다. 이 키는 `pii-scan-file-`로 시작하지 않게 해 파일 결과 정리에 휩쓸리지 않게 했다.
- 비교할 수 있는 결과는 `findings`·`clean`뿐이다(오류·검사 안 됨은 건수를 모른다). **탐지 값·마스킹 값·위치는 저장하지도 비교하지도 않는다**(결정 1). 이미 저장 중인 유형별 건수만 쓴다.
- 증감은 파일 결과 `pii-scan-file-<id>.diff = { prevAttachmentId, prevScannedAt, changes: [{ id, name, delta }], unchanged }`에 저장한다. 집계가 파일 결과를 그대로 옮기므로 목록·이슈 패널이 함께 받는다.
- 표시: 파일 행(메인 화면·이슈 패널 목록) 결과 칸의 작은 배지("새 버전 +2 −1" / "새 버전: 변화 없음", 툴팁에 유형별 증감), 앱 알림 댓글에 한 줄(댓글을 쓸 때만: 탐지 있음 + "탐지 시 댓글" 켜짐), 감사 로그 스캔 이벤트의 새 필드 `diff`(화면 "직전 파일 대비: …", CSV 열 `reuploadDiff` = `rrn:+2;email:-1` 또는 `unchanged`).
- 예외(결정 17)는 첨부파일 ID에 붙으므로 새 파일은 예외를 물려받지 않는다(새로 판단한다).

**이유**
- 파일을 고쳐 다시 올리는 일이 많다(개인정보를 지운 새 버전, 또는 실수로 더 넣은 버전). 건수 변화만 보여도 조치가 됐는지 바로 안다.
- 값이나 위치를 비교하려면 탐지 값을 남겨야 하는데, 이는 결정 1에 어긋난다. 유형별 건수는 이미 저장 중이라 새로 노출되는 정보가 없다.
- 같은 이름이라도 다른 이슈의 파일은 다른 문서일 가능성이 크고, 이슈 권한이 다를 수 있다.

**대가**
- 유형별 건수가 같아도 내용이 바뀌었을 수 있다 — "변화 없음"은 "건수가 같음"이라는 뜻이다(툴팁에 적었다).
- 같은 이름의 두 파일이 동시에 스캔되면 `pii-scan-versions` 쓰기가 겹칠 수 있다(살아 있는 파일은 집계에서 다시 찾으므로 비교에는 영향이 적다).
- 이 기능 전에 지운 파일은 기록이 없어 비교되지 않는다.
- 매니페스트 변경 없음.

---

## 18. 준수 보고서는 저장하지 않고 그때그때 만들며, CSV(섹션별)와 브라우저 인쇄로 내보낸다

**결정**
- 메인 화면 세 번째 탭 **보고서**. 프로젝트(다른 탭과 같이 씀)와 기간(From/To, 기본 최근 30일, 최대 400일)을 고르고 "보고서 만들기"를 누르면 리졸버 `getComplianceReport`가 한 번에 만든다. 보고서는 **저장하지 않는다**.
- 내용(`src/report.js`, 순수 함수):
  - (a) 정책: 검사 대상 4가지 켜짐/꺼짐, 국가 팩, 꺼진 패턴(개수·이름), 사용자 규칙 수(전체·켜짐 — 이름·패턴은 넣지 않음), 탐지 시 댓글.
  - (b) 현황: 첨부파일 상태별(의심·안전·미검사·검사 안 됨·오류·지원 안 함·예외·꺼짐), 이슈 본문 상태별, 유형별 건수(파일 수·이슈 수), 미검사 수. 목록 화면과 같은 검색(최근 수정 이슈 2,000개)을 쓴다.
  - (c) 기간 내 조치: 감사 로그(결정 13·16)에서 스캔·삭제·예외 이벤트의 건수와 목록(최대 1,000건). 설정 변경은 전역이라 넣지 않는다.
  - (d) 예외 목록: 대상(이슈 키, 파일명 또는 "이슈 본문")·유형·사유·지정자·일시·지정 시 건수(결정 17).
  - (e) 생성 시각·생성자. 이름은 볼 때 현재 사용자 권한으로 조회하고, 응답 외에는 저장하지 않는다.
- **탐지 값은 넣지 않는다.** 입력이 이미 건수만 담긴 집계·감사 이벤트다. 이슈 제목(요약)도 본문 스캔 대상이라 넣지 않고 이슈 키만 쓴다. 파일명은 감사 로그와 같은 수준으로 넣는다.
- 권한: 감사 로그와 같다(프로젝트 보기 + 프로젝트 관리자 또는 Jira 관리자, 서버에서 확인). 조치 목록·예외 사유가 들어 있기 때문이다.
- 내려받기: Forge Custom UI iframe의 sandbox에는 `allow-downloads`(사용자 동작으로 시작한 다운로드)와 `allow-modals`가 있고 popup은 없다(별도 권한 필요).
  - CSV: 감사 로그 CSV와 같은 방식(Blob + `<a download>`, 공용 `download.mjs`). 파일 하나에 섹션마다 `# 섹션` 줄·머리글·데이터·빈 줄. UTF-8 BOM, 수식 주입 방지(`csvCell`). 보고서가 이미 화면에 있어 클릭 즉시 받는다.
  - 인쇄: 새 창을 열 수 없어 같은 화면에서 `window.print()`. print CSS로 보고서 부분만 인쇄한다. 브라우저 인쇄 창의 "PDF로 저장"으로 PDF를 남긴다.

**이유**
- 점검·감사 때 "정책이 무엇이었고, 현황은 어떻고, 무엇을 조치했고, 무엇을 왜 넘겼는지"를 한 장으로 내야 한다. 이미 모아 둔 건수·감사 기록·예외로 만들 수 있어 새 저장소가 필요 없다.
- 보고서를 저장하면 보관 기간·권한·삭제를 따로 관리해야 한다. 그때그때 만들면 늘 지금의 권한과 데이터를 따른다.
- 서버에서 PDF를 만들면 라이브러리·응답 크기 한도가 걸리고, 앱 서버를 거쳐 파일이 나간다. 브라우저 인쇄는 추가 의존성이 없다.

**대가**
- 이슈 2,000개, 조치 1,000건을 넘으면 보고서에 그 사실을 표시하고 잘린다(전체 조치는 감사 로그 CSV).
- 현황은 "지금" 기준이고 기간과 무관하다(기간은 조치 목록에만 적용).
- 인쇄 모양은 브라우저마다 조금 다르다.
- 매니페스트 변경 없음.

---

## 17. 예외 처리(오탐·허용)는 별도 이슈 속성에, 집계·JQL·Rovo에서 빼고, 건수가 늘면 자동 해제

**결정**
- 첨부파일 하나, 또는 이슈 본문(요약·설명·댓글 전체)을 **오탐(`false_positive`)** 또는 **허용(`accepted_risk`)**으로 표시한다. 사유는 필수(최대 200자). 해제할 수 있다. 탐지가 있는 결과(`findings`)에만 걸 수 있다.
- 저장: 이슈 속성 `pii-scan-exceptions` = `{ attachments: { <id>: rec }, text: rec }`, `rec = { type, reason, by(accountId), at, total }`. `total`은 지정할 때의 탐지 건수다(자동 해제 판단용). **탐지 값·마스킹 값은 넣지 않는다**(결정 1). 스캔 결과 속성(`pii-scan-file-*`, `pii-scan-text`)과 따로 두어 다시 스캔해도 덮어쓰지 않는다.
- 사유: 화면에 "사유에 개인정보를 쓰지 마세요" 안내를 늘 보여준다. 서버가 사유를 모든 국가 팩 + 사용자 규칙으로 스캔해 탐지가 있으면 `reason_has_pii`로 거절한다. 감사 로그와 Rovo 응답에는 사유를 넣지 않는다(유형만).
- 집계: `aggregate()`가 예외를 읽어, 예외인 파일·본문의 결과는 `files[id].exception`, `text.exception`과 함께 남기고 `status`·`total`·`highCount`·`types`·`textStatus`·`textTotal`(= JQL `piiStatus`·`piiCount`·`piiHighCount`·`piiType`·`piiTextStatus`·`piiTextCount`)에서 뺀다. 센 결과 없이 예외만 남으면 `status = 'excepted'`(안전으로 보이지 않게). `exceptionCount`를 더한다. 집계 스키마 v5. 스캔 대상 꺼짐(결정 15)이 예외보다 먼저다.
- 화면: 행 상태를 "예외: 오탐/허용"(점선 회색, 끈 대상과 같은 모양)으로, 마지막 결과는 흐리게 "마지막 결과: 의심 3". 상태 카드에 "예외"를 따로 세고 의심 카드에는 넣지 않는다. 행마다 방패 아이콘으로 지정·변경·해제 창을 연다. 이슈 패널 본문 카드에도 표시한다.
- Rovo: 요약의 `excepted`(첨부파일)·`issueText.issuesExcepted`(본문), 목록의 `scanStatus: 'excepted'` + `exceptionType`. 건수·유형 합계에는 넣지 않는다. 프롬프트에 의미를 적었다.
- 다시 스캔: 파일 결과를 저장할 때(`saveFileSummary`)와 본문을 다시 스캔할 때, 새 건수가 지정할 때보다 **늘면** 예외를 자동 해제하고 감사 로그에 `exception_released`(이전·새 건수)를 남긴다. 같거나 줄면 유지한다. 첨부파일을 지우면 그 예외도 지운다.
- 권한(첨부파일 삭제와 같은 방식, 결정 12): 사용자 권한(`asUser`)으로 이슈를 읽어 볼 수 있는지, 첨부파일이 그 이슈에 있는지 확인하고 `mypermissions`로 Jira 권한을 본다. 첨부파일 = `DELETE_ALL_ATTACHMENTS`, 또는 자기가 올린 파일이면 `DELETE_OWN_ATTACHMENTS`. 본문 = `EDIT_ISSUES`. 프로젝트 관리자·Jira 관리자는 둘 다. 쓰기는 앱 권한(`asApp`).
- 감사 로그: 실행 방식 `exception`, 결과 `exception_set`·`exception_cleared`·`exception_released`, 필드 `exceptionType`·`total`(·`previousTotal`). CSV에 `exceptionType`, `previousTotal` 열을 더했다.

**이유**
- 오탐을 계속 "의심"으로 세면 대시보드·JQL 숫자를 믿지 않게 된다. 반대로 결과를 지우면 무엇을 왜 넘겼는지 남지 않는다. 결과는 남기고 집계에서만 빼는 것은 결정 15와 같은 방식이다.
- 같은 파일이 바뀌어 탐지가 늘었는데 예전 판단으로 계속 가리면 새 위험이 묻힌다. 건수만으로는 "같은 항목인지"를 알 수 없으므로(값을 저장하지 않으므로) 늘면 다시 사람에게 판단을 맡긴다.
- 예외는 조치(삭제·수정)를 하지 않기로 하는 결정이라, 그 조치를 할 수 있는 사람(삭제·편집 권한)에게만 맡긴다.

**대가**
- 이슈 속성은 이슈 편집 권한이 있으면 REST로 직접 고칠 수 있다(결정 3·13과 같은 한계). 감사 로그는 앱을 거친 변경만 남는다.
- 같은 건수로 다른 개인정보가 바뀌어 들어오면 예외가 유지된다(값 비교를 하지 않으므로).
- 매니페스트 변경은 Rovo 프롬프트 문장뿐이다. 새 권한·인덱스·스토리지 엔티티는 없다.

---

## 16. 감사 로그 시각은 문자열 `ts`로, 저장 값에는 null을 넣지 않는다 (감사 로그가 비어 있던 문제)

**증상**
- 3.43.0(development)에서 감사 로그 탭이 프로젝트·설정 변경 모두 "No audit events yet". 자동·수동·Rovo 스캔, 첨부 삭제, 설정 저장이 있었는데 기록이 하나도 없었다.

**원인** (`forge logs`)
- 쓰기: `Value for attribute "attachmentId" cannot be null` (본문 이벤트), `"commentId"`, `"errorCode"`도 같은 오류. 커스텀 엔티티는 **선언하지 않은 필드도 null 값을 거절**한다. 이벤트 모양이 "없는 값은 null"이라 거의 모든 이벤트가 버려졌다. `recordEvent`는 실패를 삼키도록 되어 있어(스캔을 막지 않으려고) 화면에는 드러나지 않았다.
- 조회·정리: `Data type for range attribute "timestamp" is defined as "integer"`. 커스텀 엔티티의 `integer`는 **32비트**(최대 2,147,483,647)라 ms 시각(약 1.7조)이 들어가지 않는다. 범위 조회(`getAuditLog`)와 매일 정리(`auditPurge`)가 모두 실패했고, null이 없는 이벤트(설정 변경)도 같은 이유로 저장되지 않았다.
- 화면은 조회 오류가 나도 오류 문구 아래에 "기록 없음"을 함께 보여 줘 원인이 가려졌다.

**결정**
- 시각을 15자리 0채움 ms 문자열 `ts`(`string`)로 저장하고, 인덱스를 `by-project-ts`(partition `projectKey`, range `ts`), `by-ts`(range `ts`)로 새로 건다. 문자열 순서가 시간 순서와 같다. 저장 값에는 `timestamp`를 넣지 않고, 읽을 때 `ts`에서 `timestamp`(ms)를 되살려 화면·CSV는 그대로 쓴다.
- 저장 직전에 `toStoredEvent()`로 null·undefined·빈 문자열 필드를 (중첩까지) 빼고, `storedEventProblems()`로 엔티티 제약(널 없음, 선언 타입, `timestamp` 금지)을 검사한다. 읽을 때 `fromStoredEvent()`가 빠진 필드를 null로 채운다. 이벤트를 만드는 build 함수와 허용 필드 원칙(결정 13)은 그대로다.
- **3.44.0 추가 수정**: null을 뺀 뒤에도 `Request cannot be processed due to one or more semantic errors`로 모두 거절됐다(메시지에 원인이 없음). 그래서 저장 값을 **매니페스트에 선언한 타입 속성만**으로 줄였다: `projectKey`, `ts`, `timestamp`, `kind`, `result`, `trigger`, `actor`, `partial`, `payload`. 필터·인덱스에 쓰지 않는 나머지 필드(이슈 키, 파일명, 건수, 유형별 건수, 설정 세부 등)는 JSON 문자열 `payload` 하나에 넣는다. 선언하지 않은 속성·중첩 객체·배열이 최상위에 없다. 이전 인덱스(`by-project-time`·`by-time`)의 범위 속성이 비지 않도록 `timestamp`에는 **초 단위** 값(32비트, 2038-01-19까지)을 채운다(조회에는 쓰지 않음).
- 실패하면 KVS 오류 `code`·`status`·`context`와 저장 값의 **모양**(키:타입·길이, 값 없음)을 로그에 남긴다. 옵션(`FAIL_IF_EXISTS`·TTL)을 붙인 쓰기가 거절되면 옵션 없이 한 번 더 쓴다(키는 시각+무작위라 겹치지 않고, 보관 기간은 매일 정리가 맡는다).
- 화면은 조회 오류가 있으면 "기록 없음"을 보여주지 않는다.
- 재발 방지: `put()`이 쓰기 전에 `storedEventProblems()`로 엔티티 제약(선언한 속성만, 선언 타입, integer 32비트, 빈 문자열·null 금지, 인덱스 속성 항상 있음, 크기)을 검사해 어기면 쓰지 않고 이유와 모양을 로그로 남긴다. 테스트(`tests/audit.test.js`)는 모든 종류의 이벤트가 이 검사를 통과하는지, 매니페스트에 선언한 속성이 저장 키와 **정확히** 같은지, 모든 인덱스 속성이 저장 값에 있는지, 왕복 변환 뒤 화면이 쓰는 필드가 같은지 확인한다. 실제 KVS 서버의 규칙은 문서와 로그로 확인한 것까지만 재현한다(배포 뒤 로그로 확인 필요).

**이유**
- `float`로 바꾸는 방법도 있지만 이미 배포된 속성의 타입 변경은 배포 거절 위험이 있고, 숫자 타입의 정밀도·경계 규칙을 또 확인해야 한다. 0채움 문자열은 범위 조회·정렬이 확실하다.
- 초 단위 integer는 2038년에 다시 넘친다.

**대가**
- 매니페스트: 속성 `ts`·`payload`와 인덱스 2개를 **추가**했다(기존 `timestamp` 속성과 `by-project-time`·`by-time` 인덱스는 남겨 둠, 조회에 쓰지 않음 — 저장된 값이 없으므로 나중에 지워도 된다). `payload` 안의 필드로는 필터할 수 없다(지금 필터는 결과·실행 방식·실행자·일부만 검사뿐이라 모두 최상위에 있다). 배포하면 새 인덱스가 만들어지며, `forge storage entities indexes list -e <환경>`에서 `ACTIVE`가 된 뒤 조회된다.
- 3.43.0까지의 활동은 기록되지 않았고 되살릴 수 없다. 배포 뒤 활동부터 남는다.

---

## 15. 스캔 대상 4가지(댓글·요약·설명·첨부파일)를 켜고 끈다 — 끈 대상의 결과는 남기되 집계·JQL에서는 뺀다

**결정**
- 관리자 설정에 "스캔 대상" 섹션 하나를 두고 댓글·요약·설명·첨부파일 네 가지를 켜고 끈다(기본 모두 켜짐). 기존 "이슈 본문" 소스 설정(`textSources`)은 여기에 합쳤다.
- 저장 모양: Forge Storage `settings.scanTargets = { comments, summary, description, attachments }`. 이전에 저장된 `textSources`는 **읽을 때** `scanTargets`로 옮긴다(첨부파일은 켜짐, `src/scanTargets.js`의 `migrateSettings`). 따로 마이그레이션 작업을 돌리지 않아도 기존 설정이 초기화되지 않고, 다음 저장 때 새 모양으로 쓰인다. 응답에는 이전 코드용 `textSources`도 계속 넣는다. 설정 변경은 여전히 서버에서 Jira 관리자(`ADMINISTER`)만 할 수 있다(결정 6).
- 끈 대상은
  - **자동 스캔하지 않는다.** 첨부파일 트리거는 큐에 넣지 않고, 큐도 처리 직전에 한 번 더 확인한다(트리거 뒤에 설정이 바뀔 수 있음). 본문 트리거는 끈 소스만 바뀐 이벤트를 무시하고, 본문 스캔은 켠 소스만 읽는다.
  - **수동·일괄 스캔도 서버가 거절한다.** `scanAttachment`·`getScanDetail`(상세도 다시 스캔이다)·Rovo `scan-attachment`는 첨부파일 대상이 꺼져 있으면, `scanIssueText`·`scanIssuesText`·`backfillProjectText`는 본문 대상 세 가지가 **모두** 꺼져 있으면 `{ ok:false, code:'target_off', target }`을 돌려준다. 본문 대상이 일부만 꺼져 있으면 켠 소스만 스캔한다. 화면은 해당 버튼을 숨긴다.
  - **이미 저장된 결과는 지우지 않는다.** 첨부파일 행은 "스캔 대상 꺼짐" 배지와 흐린 "마지막 결과: 의심 3"으로, 본문 행의 끈 소스 건수는 "댓글 4 (꺼짐)"으로 보여준다. 본문을 다시 스캔할 때 끈 소스의 이전 소계·결과는 `pii-scan-text`에 그대로 옮기고(`kept`에 처음 옮긴 시각) 합계에는 넣지 않는다.
  - **이슈 집계(`pii-scan`)와 JQL에는 넣지 않는다.** `status`·`total`·`highCount`·`types`(= `piiStatus`, `piiCount`, `piiHighCount`, `piiType`)에서 빼고, 본문 대상이 모두 꺼지면 `textStatus`·`textTotal`(= `piiTextStatus`, `piiTextCount`)을 쓰지 않는다. 센 결과가 없고 끈 대상의 결과만 있으면 `status`는 `off`다(`clean`으로 보이지 않게). 집계에 `off`(끈 대상 목록)와 `attachmentsOff`를 남긴다.
- 대상 설정이 바뀌면 큐에 `reaggregate_scan` 작업을 넣는다. 결과 속성이 있는 이슈(`issue.property[pii-scan].status IS NOT EMPTY`, 앱 권한)를 한 쪽(100개)씩 찾아 이슈마다 집계만 다시 쓴다(**다시 스캔하지 않음**). 이슈 20개마다 5초씩 늦게, 최대 10,000개. 작업에 설정 저장 시각(`gen`)을 담아, 그 사이 설정이 또 바뀌면 이전 작업은 멈춘다.
- 네 가지가 모두 꺼지면 메인 화면 위에 배너를 띄운다. 관리자에게는 설정 링크, 그 밖의 사용자에게는 "Jira 관리자에게 요청" 문구를 보여준다. 본문 대상이 모두 꺼지면 목록의 본문 행과 이슈 패널의 본문 카드를 숨기고, 상태 카드에는 "스캔 대상 꺼짐" 카드를 따로 둔다(그 행은 의심·안전 등 다른 카드에 세지 않는다).
- Rovo 에이전트: 요약·목록 응답에 `scanTargetsOff`를 넣고 끈 대상의 건수는 세지 않는다. 첨부파일 목록에서 끈 대상의 파일은 `scanStatus: 'target_off'`(마지막 결과는 `lastScanStatus`). 프롬프트에 `target_off`를 안전으로 보지 말고 관리자에게 켜 달라고 안내하라고 적었다.
- 감사 로그: 설정 변경 이벤트에 `scanTargets`(네 가지)를 남긴다(이전 `textSources`도 유지). 끈 대상은 스캔하지 않으므로 스캔 이벤트도 생기지 않는다. 첨부파일 삭제(결정 12)와 다운로드는 대상과 관계없이 그대로 된다.

**이유**
- 조직마다 검사 범위가 다르다(예: 첨부파일만, 댓글 제외). 소스별 설정과 첨부파일 설정이 따로 있으면 관리자가 헷갈린다.
- 결과를 지우면 다시 켰을 때 전부 다시 스캔해야 하고, 끈 동안 "있었던 위험"이 화면에서 사라진다. 반대로 끈 대상의 결과를 집계·JQL에 계속 넣으면 관리자가 끈 범위 때문에 필터·대시보드 숫자가 설정과 맞지 않는다.
- 화면에서 버튼만 숨기면 리졸버를 직접 부르거나 에이전트로 스캔할 수 있다(결정 6과 같은 이유).

**대가**
- 대상을 바꾼 직후 몇 분 동안은 아직 다시 집계되지 않은 이슈의 JQL 값이 이전 설정 기준이다. 화면의 첨부파일 행은 현재 설정으로 바로 그린다.
- 끈 대상의 "마지막 결과"는 끈 뒤로 바뀐 본문·파일을 반영하지 않는다. 다시 켜면 다음 스캔 때 맞춰진다(그 전까지는 마지막 결과가 다시 집계에 들어간다).
- 매니페스트 변경은 에이전트 프롬프트 문장뿐이다. 새 권한(scope)·인덱스는 없다.

---

## 14. 이슈 본문(요약·설명·댓글)도 건수만, 본문 전체를 다시 스캔해 속성 하나에 쓴다

**결정**
- 이슈 요약·설명·댓글을 스캔한다. 설명·댓글은 ADF를 일반 텍스트로 바꿔 스캔한다(`src/issueText.js`). 문단·목록·코드 블록·패널은 줄 단위, 표는 한 행을 한 줄(셀은 탭)로 남겨 문맥 단어가 필요한 패턴(BSN 등)이 계속 동작하게 한다. 멘션·이모지·상태는 표시 글자, 카드는 URL을 남기고, 링크 주소가 글자와 다르면(예: `mailto:`) 함께 스캔한다.
- 자동 스캔 트리거: `avi:jira:created:issue`, `avi:jira:updated:issue`(변경 기록에 요약·설명이 있을 때만), `avi:jira:commented:issue`(댓글 생성·수정), `avi:jira:deleted:comment`. Forge 이벤트 문서에는 `avi:jira:created:comment`·`updated:comment`가 없어 쓰지 않는다. 기존 큐(`pii-scan-queue`)에 `type: 'text'` 작업으로 넣는다.
- 작업마다 이슈의 현재 본문 전체(켜 둔 소스)를 다시 읽어 스캔하고 `pii-scan-text`를 통째로 쓴다. 그 뒤 `pii-scan` 집계를 결정 3의 방식으로 다시 만든다. 본문 결과의 스캔 시각도 재시도 판단 키에 넣어, 그 사이 본문 결과가 다시 쓰였으면 다시 집계한다.
- `pii-scan-text`: 소스별(`summary`, `description`, `comment-<id>`) 상태·유형별·위험도별 건수·스캔 시각 + 합계. 댓글은 탐지가 있는 것만, 많은 순으로 최대 150개, 그래도 30KB가 넘으면 적은 것부터 뺀다. 합계는 모든 댓글로 계산한다.
- `pii-scan` 집계에 본문을 합친다: `status`(가장 심각), `total`, `highCount`, `types`에 본문 포함. `textTotal`(JQL `piiTextCount`), `textStatus`(`piiTextStatus`), `text`(화면용 요약)를 더한다. 그래서 `piiStatus = findings`는 첨부파일·본문 어느 쪽 탐지든 찾는다.
- 루프 방지(세 겹): 트리거 `filter.ignoreSelf: true`(앱이 쓴 댓글·속성으로 생긴 이벤트는 오지 않음), 코드에서 `selfGenerated` 확인, 앱 계정(`/myself` asApp)이 쓴 댓글 또는 앱 유형 계정이 앱 댓글 첫 줄(`[개인정보 탐지]`)로 시작하는 댓글은 스캔하지 않는다. 수정 이벤트는 요약·설명이 바뀐 경우만 받으므로 속성 쓰기로 다시 돌지 않는다.
- 탐지 댓글: 기존 설정 "탐지 시 댓글"을 따른다. 작업 하나에 댓글 하나. 이번에 바뀐 소스 중 **새로 탐지됐거나 건수가 바뀐** 소스만 "설명: 주민등록번호 1건"처럼 건수로 쓴다. 같은 건수로 다시 고치면 쓰지 않는다. 일괄 스캔·프로젝트 백필·상세 보기는 댓글을 쓰지 않는다.
- 수동 스캔은 사용자 권한(`asUser`)으로 이슈를 볼 수 있는지 확인한 뒤, 저장할 건수는 앱 권한으로 읽은 전체 본문으로 계산한다. 마스킹 값(상세)은 사용자 권한으로 읽은 본문에서만 만들어 응답으로만 돌려준다.
- 일괄 스캔: 리졸버 한 번에 이슈 10개, 동시 2개. 프로젝트 백필: 프로젝트 관리자·Jira 관리자만. 사용자 권한으로 이슈를 찾고(최대 2,000개) 큐에 50개씩 넣으며 10개마다 5초씩 늦게(최대 900초) 시작한다. Jira 429면 큐 작업이 `InvocationError`로 다시 시도한다(최대 4회).
- 관리자 설정에 소스별 켜기·끄기(`textSources`, 기본 모두 켜짐). 국가 팩·패턴·커스텀 룰은 첨부파일과 똑같이 적용된다.
- 감사 로그: 스캔 이벤트에 `source`(`attachment` | `summary` | `description` | `comment` | `text`)와 댓글 ID를 더한다. 본문 이벤트에는 파일명·첨부파일 ID를 남기지 않는다. 자동 스캔은 바뀐 소스마다 한 건, 수동 스캔은 합계 한 건. 실행 방식에 `backfill`을 더한다. 댓글 삭제는 결과만 빼고 기록하지 않는다.

**이유**
- 개인정보는 첨부파일보다 설명·댓글에 더 자주 붙여 넣는다(고객 문의 원문, 연락처).
- 댓글마다 속성을 따로 두면(결정 3 방식) 댓글이 많은 이슈에서 속성 수와 집계 읽기가 늘어난다. 매번 본문 전체를 다시 스캔하면 "마지막으로 쓴 값 = 그 시점 본문 전체"라서 부분 병합 경쟁(lost update)이 없다. 본문 스캔은 텍스트 정규식이라 다운로드·파싱보다 훨씬 싸다.
- 앱 댓글이 다시 댓글 이벤트를 만들면 무한 루프가 될 수 있다. 플랫폼 필터만 믿지 않고 코드에서도 거른다.
- 제한 댓글(보안 수준)을 못 보는 사용자가 스캔해 결과가 줄어들면 위험이 가려진다. 반대로 그 사용자에게 제한 댓글의 마스킹 값을 보여주면 권한 밖 정보가 샌다.

**대가**
- 이벤트마다 이슈 조회 1회 + 댓글 100개당 1회 + 속성 읽기·쓰기가 든다.
- 같은 이슈에 이벤트가 몰리면 같은 결과를 몇 번 다시 쓸 수 있다(결과는 같다).
- 매니페스트에 트리거 1개(이벤트 4개), 함수 1개, 인덱스 필드 2개가 늘어난다. 새 권한(scope)은 없다(모두 `read:jira-work`). 제한 댓글 이벤트용 `read:restricted-comment-event:jira`는 넣지 않았다 → 제한 댓글은 자동 스캔이 돌지 않을 수 있고, 다음 본문 스캔 때 반영된다.
- **Jira 변경 기록에는 이전 요약·설명이 남는다.** 앱은 지울 수 없다(README 알려진 한계).

---

## 13. 감사 로그는 KVS 커스텀 엔티티에 건수만, 180일 보관

**결정**
- 스캔 결과·설정 변경을 Forge KVS(`@forge/kvs`) 커스텀 엔티티 `audit-event`에 이벤트 하나씩 **추가만** 한다.
- 인덱스: `by-project-time`(partition `projectKey`, range `timestamp`)으로 프로젝트별 최신순 조회와 cursor 페이지를 한다. `by-time`(range `timestamp`)은 보관 기간 정리용이다.
  설정 변경은 전역이라 `_settings` 파티션에 둔다(프로젝트 키는 대문자로 시작하므로 겹치지 않는다).
- 결과·실행 방식·실행자 필터는 엔티티 필터로 건다. 필터는 limit 뒤에 적용되므로 결과가 모자라면 서버가 cursor로 최대 5페이지까지 이어 읽는다.
- 이벤트는 `auditEvent.js`의 build 함수로만 만든다. 입력 객체를 펼쳐 복사하지 않고 허용 필드만 골라 담는다. 건수는 숫자로 바꾸고 오류는 코드만 남긴다. 커스텀 룰의 패턴은 남기지 않는다.
- 보관 기간은 기본 180일. 저장할 때 TTL을 붙이고(거절되면 TTL 없이 저장), 매일 `scheduledTrigger`가 `by-time` 인덱스로 기간이 지난 것을 지운다(한 번에 최대 20초). Forge 변수 `AUDIT_RETENTION_DAYS`로 바꿀 수 있다.
- 볼 수 있는 사람: 프로젝트를 볼 수 있고(BROWSE_PROJECTS) Jira 관리자(ADMINISTER) **또는** 프로젝트 관리자(ADMINISTER_PROJECTS). `mypermissions`로 리졸버에서 확인한다. 설정 변경 기록은 Jira 관리자만.
- 실행자는 accountId만 저장하고 이름은 볼 때 현재 사용자 권한으로 조회한다. 자동 스캔은 `app/auto`.
- 첨부파일 삭제(결정 12)도 남긴다: 실제로 지운 파일은 결과 `deleted`, 실패는 결과 `error` + 오류 코드(`delete_forbidden`, `delete_failed:500` 등), 실행 방식은 `delete`. 이미 없던 파일과 형식이 틀린 요청은 남기지 않는다. 이슈 키·프로젝트·파일명은 화면이 보낸 값이 아니라 Jira에서 읽은 값을 쓴다.

**이유**
- 이슈 속성은 이슈를 볼 수 있는 누구나 API로 읽고 편집 권한이 있으면 고칠 수 있어 감사 기록 자리로 맞지 않다. 프로젝트별·시간순 조회도 안 된다.
- 기존 키-값 Storage(`storage.query`)는 키 접두사 조회만 되고 정렬·범위·필터가 없다. 커스텀 엔티티는 파티션+범위 인덱스로 "프로젝트 X, 기간, 최신순, 다음 페이지"를 한 번에 조회한다.
- `@forge/api`의 `storage`는 deprecated(forge lint 경고)라 새 코드는 `@forge/kvs`를 쓴다. 같은 앱 저장소를 쓰므로 기존 데이터와 섞이지 않는다.
- 결정 1과 같은 이유로 값은 남기지 않는다. 키워드 룰에는 사람 이름 같은 값이 들어갈 수 있어 패턴도 남기지 않는다. 예외 메시지에는 파일 내용 조각이 섞일 수 있어 코드만 남긴다.
- 스캔 기록에는 누가 어떤 파일을 열어봤는지가 드러나므로 일반 사용자에게는 보이지 않게 관리자급으로 제한했다. 프로젝트 관리자도 자기 프로젝트 점검을 위해 볼 수 있게 했다.
- 보관 기간을 두지 않으면 저장 용량이 계속 늘고, 파일명처럼 이벤트에 남는 정보가 무기한 남는다.

**대가**
- 이벤트마다 쓰기 1회, 자동 스캔은 프로젝트 키를 알기 위해 이슈 조회 1회가 더 든다.
- 파일명은 남는다. 파일명 자체에 개인정보가 있으면 이벤트에도 남는다(이슈 속성과 같은 수준). 보관 기간이 지나면 지워진다.
- 필터를 여러 개 걸면 "더 보기"를 눌러도 몇 건만 더 나올 수 있다.
- 매니페스트에 `app.storage.entities`와 `scheduledTrigger`가 추가된다. 새 권한(scope)은 없다.

---

## 12. 첨부파일 다운로드와 삭제

**결정**
- 다운로드: `@forge/bridge`의 `router.open('/rest/api/3/attachment/content/{id}')`로 새 탭을 연다. 브라우저가 사용자의 Jira 세션으로 직접 받는다. 리졸버로 파일 바이트를 중계하지 않는다.
- 삭제: 리졸버 `deleteAttachments`가 `DELETE /rest/api/3/attachment/{id}`를 **`asUser()`**로 호출한다.
  - 삭제 전에 `asUser()`로 이슈의 첨부파일 목록을 읽어, 그 파일이 요청한 이슈에 실제로 있는지 확인한다. 볼 수 없는 이슈면 `issue_not_found`.
  - 첨부파일 ID는 숫자, 이슈는 키나 숫자 ID만 받는다(`src/agentInput.js` 규칙 재사용). 한 번에 최대 10개, 동시 2개.
  - Jira 403은 파일별 `delete_forbidden`으로 돌려주고 화면에 그대로 보여준다. 404(이미 없음)는 성공으로 보고 정리만 한다.
  - 성공하면 `pii-scan-file-<id>`를 지우고 `pii-scan` 집계를 다시 만든다(결정 3의 재시도 포함). 정리에 실패하면 삭제는 성공으로, `cleanup_failed` 경고와 함께 보고한다.
  - 화면은 지운 파일의 마스킹 값 캐시를 비우고 행을 뺀 뒤 목록을 새로고침한다.
- 삭제 전에는 항상 확인 창을 띄운다. 파일·이슈·PII 상태(예: "개인정보 있음: 3건")를 보여주고 되돌릴 수 없음을 강조한다.
- 새 권한(scope)은 필요 없다. 첨부파일 삭제와 이슈 속성 삭제 모두 기존 `write:jira-work`로 된다.

**이유**
- 파일을 리졸버로 받아 다시 내려주면 앱 서버를 개인정보가 담긴 파일이 지나가고, 응답 크기 한도도 걸린다. 브라우저가 직접 받으면 Jira 권한이 그대로 적용되고 앱은 바이트를 보지 않는다.
- `asApp()`으로 지우면 Jira에서 첨부파일 삭제 권한이 없는 사람도 앱을 통해 지울 수 있게 된다. 결정 6처럼 화면에서 버튼만 숨기는 것으로는 부족하다.
- 클라이언트가 보낸 이슈 ID로 앱 권한(`asApp`) 정리를 하므로, 파일이 그 이슈에 있는지 사용자 권한으로 먼저 확인해야 다른 이슈의 속성을 건드리지 않는다.
- PII가 든 파일을 지우는 것은 대표적인 조치(remediation)다. 무엇을 지우는지 건수로 보여줘야 실수를 줄인다. 탐지 값은 보여주지 않는다(결정 1).

---

## 11. Rovo 에이전트도 건수만 답한다

**결정**
- Rovo 에이전트(PII Scanner)의 액션은 유형별·위험도별 **건수**와 파일 상태만 돌려준다. 원문·마스킹 값은 돌려주지 않는다.
- 액션은 `asUser()`로 Jira를 조회·다운로드한다.
- 프로젝트 키·이슈 키·첨부파일 ID는 정규식으로 검사한 뒤에만 JQL·REST 경로에 넣는다. 스캔할 파일 이름과 소속 이슈는 입력값 대신 Jira에서 확인한다.
- 프롬프트는 영어로 쓰고 사용자의 언어로 답하게 한다.

**이유**
- LLM 응답은 대화 기록에 남고 다른 곳으로 복사되기 쉽다. 결정 1(저장하지 않음)을 지키려면 에이전트가 값을 받지도 않아야 한다.
- 액션 입력값은 사용자 문장에서 LLM이 만든다. 검사 없이 JQL 따옴표 안에 넣으면 `HR" OR project != "X` 같은 값으로 조건을 바꿀 수 있다.
- `asApp()`으로 조회하면 사용자가 볼 권한이 없는 프로젝트의 첨부파일 목록·건수까지 에이전트가 답하게 된다.

---

## 1. 탐지된 값은 저장하지 않는다

**결정**
- 탐지된 값은 원문이든 마스킹이든 Forge Storage, 이슈 속성, 댓글 어디에도 저장하지 않는다.
- 저장하는 것은 파일별 상태와 유형별·위험도별 **건수**뿐이다.
- 마스킹된 값은 상세 화면을 열 때만 보여준다. 스캔 직후에는 스캔 응답을 화면 메모리에 두고, 새로고침 뒤에는 파일을 다시 스캔한다.
- 이슈 댓글에는 "주민등록번호 2건, 이메일 1건"처럼 유형별 건수만 쓴다.

**이유**
- 개인정보를 찾는 앱이 개인정보 조각을 퍼뜨리면 안 된다. 마스킹해도 주민등록번호 앞자리(생년월일·성별)처럼 다시 식별할 수 있는 정보가 남는다.
- 이슈 속성은 이슈를 볼 권한이 있는 사람이 API로 읽을 수 있고, 이슈를 편집할 수 있는 사람이 고칠 수 있다.
- 저장하지 않으면 보관 기간, 삭제, 용량 한도(이슈 속성 32KB, Storage 키당 240KB)를 신경 쓸 필요가 없다.
- "탐지 값을 저장하지 않는다"는 Marketplace 보안 질문서와 심사에서 내세울 수 있는 문장이다.

**대가**
- 새로고침 뒤 상세를 열면 몇 초 동안 다시 스캔한다.

**검토했지만 하지 않은 것**
- 마스킹 샘플을 이슈 속성에 저장: 이슈를 볼 수 있는 사람은 원본 첨부파일도 볼 수 있어 새로 노출되는 대상은 없다. 그래도 파일을 지운 뒤에도 조각이 남고, 위의 제출 문장을 쓸 수 없어 하지 않았다.

## 2. 마스킹은 최소한만 남긴다

| 유형 | 예시 |
|---|---|
| 주민·외국인등록번호 | `90****-*******` (앞 2자리만, 생년월일·성별 숨김) |
| 이메일 | `h***@e***.com` |
| 신용카드 | `****-****-****-1111` |
| 전화번호 | `010-****-**78` |

## 3. 결과는 파일별 이슈 속성에 따로 쓴다

**결정**
- 파일별 결과는 `pii-scan-file-<첨부파일ID>`에 각각 쓴다.
- 이슈 집계 `pii-scan`은 파일별 속성을 모두 읽어 다시 만든다.
- 집계를 쓴 뒤 다시 확인해 그 사이 추가된 파일이 있으면 다시 집계한다(최대 3회).

**이유**
- 한 이슈에 여러 파일이 동시에 올라오면 파일마다 스캔이 따로 돈다.
- 처음에는 속성 하나를 읽고-고치고-쓰는 방식이었는데, 나중 스캔이 앞 파일 결과를 덮어써 "미검사"로 보이는 문제가 있었다.

## 4. 오탐을 줄이기 위해 체크섬과 문맥을 쓴다

- 체크섬이 있는 번호는 반드시 검증한다: 주민·사업자등록번호, 카드(Luhn), IBAN, Steuer-ID, NIR, DNI/NIE, Codice Fiscale, BSN, PESEL, ABA.
- 9~11자리 숫자만으로는 주문번호·티켓번호와 구분되지 않는 패턴은 매치 앞 120자, 뒤 40자 안에 문맥 단어가 있을 때만 탐지한다.
- SSN·ITIN은 하이픈 형식(`123-45-6789`)만 문맥 없이 인정한다. 공백 구분은 표 안의 일반 숫자와 헷갈린다.
- 이미지만 있는 PDF는 "탐지 0건 = 안전"으로 보지 않는다. 신분증 사본처럼 가장 위험한 파일이 여기에 해당하기 때문이다.

## 5. Forge 화면에서는 실행 중에 스타일을 주입하지 않는다

**결정**
- AG Grid는 v33 Theming API 대신 정적 CSS 테마(`theme="legacy"` + `ag-grid.css`, `ag-theme-quartz.css`)를 쓴다.
- 색과 간격은 CSS 변수로 맞춘다.
- 체크박스와 정렬 화살표는 아이콘 글꼴 대신 CSS로 그린다.
- 그 밖의 AG Grid 아이콘 글꼴(agGridQuartz)은 data: URI가 든 `ag-theme-quartz.css` 대신 `ag-theme-quartz-no-font.css`를 쓰고,
  같은 글꼴을 `static/main/src/fonts/agGridQuartz.woff2` 정적 파일로 빌드에 넣어 `'self'`에서 읽는다(`src/agGridFont.css`).
  manifest 권한은 바꾸지 않는다. ag-grid-community를 올리면 `static/main/scripts/extract-ag-grid-font.js`로 글꼴을 다시 뽑는다.

**이유**
- Forge Custom UI의 CSP는 실행 중 삽입되는 `<style>`과 `data:` 글꼴을 막는다.
- Theming API를 썼을 때 로컬에서는 정상이었지만, Jira 안에서는 그리드 레이아웃이 통째로 빠져 셀이 세로로 쌓였다.

**적용 방법**
- 로컬에서 화면을 확인할 때는 `style-src 'self'` CSP를 걸고 본다.
- 빌드 후 `grep -r "data:font" static/main/build`가 비어 있어야 한다.

## 6. 메인 화면과 관리자 설정 화면을 한 번들로

- `static/main/src/index.js`가 `view.getContext()`의 `moduleKey`를 보고 `App` 또는 `Settings`를 띄운다.
- React 앱을 두 개 두면 의존성 설치와 빌드가 두 배가 된다.
- 설정을 바꾸는 리졸버는 서버에서 Jira 관리자 권한(`ADMINISTER`)을 확인한다. 리졸버를 메인 화면과 공유하므로 화면에서 버튼만 숨기는 것으로는 부족하다.

## 7. 첨부파일 목록 조회

- Jira의 구 검색 API(`/rest/api/3/search`)는 제거되어 `/rest/api/3/search/jql`을 쓴다.
- 새 API는 `nextPageToken`으로 이어 받는다. 끝(`isLast`)까지 받되 이슈 2,000개에서 멈춘다.
- 스캔 상태는 같은 요청에 `properties=pii-scan`을 붙여 함께 받는다.

## 8. 첨부파일 다운로드

- `/rest/api/3/attachment/content/{id}`에 `Accept: */*`로 요청한다. `application/octet-stream`으로 요청하면 406이 난다.
- 수동 스캔은 `asUser()`, 업로드 이벤트로 도는 자동 스캔은 사용자 컨텍스트가 없어 `asApp()`을 쓴다.

## 9. 그룹형 첨부파일 표

- AG Grid Community에는 행 그룹 기능이 없어서, 그룹 헤더를 full-width 행으로 직접 넣는다.
- 그룹 보기에서는 열 정렬을 끈다. 그룹 순서가 섞이지 않게 하기 위해서다.
- 표는 고정 높이(최대 12행)에 내부 스크롤을 쓴다. 내용 길이만큼 늘어나는 방식(`autoHeight`)은 Jira iframe 높이 때문에 아래 행이 잘렸다.

## 10. 저장소와 브랜치

- 저장소: https://github.com/eabae/pii-scanner-for-jira
- 작업은 `feature/*` 브랜치에서 하고 `main`에는 PR로 합친다.
