# PII Scanner for Jira (한국어 개발 문서)

> English overview: [../README.md](../README.md) · 보안: [SECURITY.ko.md](SECURITY.ko.md) · 개인정보: [PRIVACY.ko.md](PRIVACY.ko.md) ·
> 위협 모델(영문): [threat-model.md](threat-model.md)

Jira 첨부파일과 이슈 본문(요약·설명·댓글)에 들어 있는 개인정보(PII)를 찾아 알려주는 Atlassian Forge 앱입니다.
Codegeist 2026 출품작입니다.

- 첨부파일이 올라오면 자동으로 스캔하고, 목록 화면에서 수동·선택 스캔도 할 수 있습니다.
- 이슈를 만들거나 요약·설명을 고칠 때, 댓글을 달거나 고치거나 지울 때 이슈 본문도 자동으로 스캔합니다.
- 한국(PIPA), EU·영국(GDPR), 미국(CCPA), 일본(APPI) 개인 식별번호를 체크섬과 문맥으로 검증해 오탐을 줄입니다.
- **탐지된 값은 원문이든 마스킹이든 저장하지 않습니다.** 이슈에는 파일별·본문 소스별 상태와 유형별 건수만 남습니다.
- HWP/HWPX(한글 문서)를 읽을 수 있습니다.

설계 결정과 그 이유는 [decisions.md](decisions.md)에 있습니다.

---

## 왜 만들었나

Jira에는 누가 정하지 않아도 개인정보가 쌓입니다. 고객 명단 엑셀이 지원 티켓에 첨부되고, 신분증 사본이
"이번 한 번만" 올라오고, 전화번호·주민등록번호가 설명과 댓글에 붙여 넣어집니다. 몇 달이 지나면 어디에 무엇이 있는지,
누가 볼 수 있는지, 정리는 됐는지 아무도 모릅니다.

**PIPA**(한국 개인정보 보호법), **GDPR**(EU·영국), **CCPA**(미국) 같은 법은 조직이 개인정보가 어디에 있는지 알고,
최소한으로 줄이고, 무엇을 했는지 보여줄 수 있기를 요구합니다. PII Scanner는 Jira 관리자와 프로젝트 관리자에게
Jira 안에서 그 현황과 감사 기록을 제공합니다.

## 핵심 원칙: 탐지된 값은 저장하지 않는다

개인정보를 찾는 도구가 개인정보가 또 쌓이는 곳이 되면 안 됩니다 ([결정 1](decisions.md)).

- 탐지된 값은 원문이든 **마스킹이든** Forge 저장소, 이슈 속성, 댓글, 감사 로그, 보고서, Rovo 응답 어디에도 쓰지 않습니다.
- 앱이 저장하는 것은 **상태와 유형별·위험도별 건수뿐**입니다(예: "주민등록번호 2건, 이메일 1건").
- 마스킹 값(`90****-*******`, `t***@e***.com` 등)은 상세 보기에서만, 파일이나 이슈 본문을 그때 다시 스캔해 만들고 브라우저 메모리에만 둡니다.
- 다운로드는 Jira에서 사용자 브라우저로 바로 갑니다. 파일 바이트가 앱을 거쳐 내려가지 않습니다.

---

## 기능

기능은 거버넌스 흐름을 따릅니다: **정책 → 현황 → 조치 → 예외 → 감사 로그 → 준수 보고서**.

| 영역 | 내용 |
|---|---|
| 자동 스캔 | 첨부파일 생성 이벤트 → 비동기 큐에서 스캔 → 이슈 속성에 결과 기록, 탐지 시 이슈 댓글(유형별 건수만) |
| 이슈 본문 스캔 | 요약·설명·댓글. 이슈 생성·수정(요약·설명이 바뀐 경우만), 댓글 생성·수정·삭제 이벤트 → 큐에서 본문 전체 재스캔 → `pii-scan-text`에 소스별 건수. 탐지가 있으면 이슈당 알림 댓글 하나(노랑 경고 패널 + 위치·유형·건수·위험도 표). 다시 검사해 0건이면 같은 댓글을 초록 "더 이상 발견되지 않습니다"로 고쳐 쓰고, 다시 탐지되면 경고로 되돌린다. 처음부터 깨끗한 이슈에는 달지 않음 ([결정 29](decisions.md)). 앱이 단 댓글(이 앱·다른 앱·봇, `accountType: app`)은 검사하지 않음 ([결정 20](decisions.md)) |
| 본문 수동·일괄 스캔 | 목록의 이슈마다 첫 줄 "이슈 본문" 행: 스캔·다시 스캔·상세(마스킹 값, 저장 안 함)·이슈 열기. 체크박스로 고른 이슈 일괄 스캔. 프로젝트 관리자·Jira 관리자용 "이슈 본문 모두 스캔"(큐로 시간차 실행, 최대 2,000개, 댓글 없음) |
| 이슈 패널 | 이 이슈의 본문 결과(소스별 건수)와 스캔·상세 버튼, 그 아래 이 이슈의 첨부파일 목록(스캔·상세·예외·다운로드·삭제, 재업로드 비교 배지). 프로젝트 선택·탭·감사 로그 없음 |
| 첨부파일 목록 | 프로젝트별 전체 첨부파일, 이슈·스캔 상태별 그룹, 접기·펼치기, 검색, 상태 필터 카드 |
| 스캔 | 개별 스캔, 체크박스로 고른 파일 일괄 스캔(동시 2개), 오류 시 재시도 |
| 상세 보기 | 마스킹된 탐지 값 목록. 서버에 저장하지 않고 화면 메모리에만 보관 |
| 다운로드 | 행마다 다운로드 버튼. 서버가 허용 여부를 확인하고 감사 로그를 남긴 뒤 Jira 첨부파일 주소를 새 탭으로 열어 사용자의 Jira 로그인으로 받음(앱 서버를 거치지 않음). 개인정보 탐지 탭에서는 고른 파일을 ZIP 하나로 일괄 다운로드(최대 50개·200MB, [결정 35](decisions.md)) |
| 삭제 | 행마다 삭제 버튼, 체크한 파일 일괄 삭제(동시 2개). 확인 창에 파일·이슈·PII 건수 표시, 되돌릴 수 없음 강조. 사용자 권한으로 삭제해 Jira의 첨부파일 삭제 권한이 그대로 적용되고, 파일별 결과(권한 없음 등)를 보여줌. 삭제 후 파일별 결과 속성 제거·이슈 집계 재계산 |
| 다운로드·삭제 권한 | 앱 안 다운로드(단건·일괄)·삭제는 **Jira 관리자·해당 프로젝트 관리자·관리자가 허용한 그룹**만. 그 밖의 사용자는 버튼이 꺼지고(툴팁 안내) 서버도 `action_not_allowed`로 거부하며 거부를 감사 로그에 남김. Jira 권한은 그대로 함께 적용 ([결정 43](decisions.md)) |
| JQL 검색 | `piiStatus = findings`, `piiCount > 0`, `piiHighCount > 0`, `piiType = "kr-rrn"`(패턴 ID, 커스텀 룰은 룰 이름) (첨부파일 + 본문). 본문만: `piiTextCount > 0`, `piiTextStatus = findings`. 예외로 표시한 대상은 빠지고, 예외만 남은 이슈는 `piiStatus = excepted` |
| Rovo 에이전트 | PII Scanner: 프로젝트 요약(첨부파일 + 본문 `issueText`), 위험 첨부파일 목록, 개별 스캔, 올리기 전 텍스트 검사, 예외 목록, 감사 요약 (건수만 답함). 액션은 `rovo:mcp`로 다른 에이전트도 도구로 씀 ([결정 25](decisions.md)) |
| 예외 처리 | 첨부파일·이슈 본문을 "오탐" 또는 "허용"으로 표시(사유 필수, 개인정보 금지 안내·서버 검사), 해제. 표시한 대상은 집계·JQL·Rovo 요약에서 빠지고 "예외"로 흐리게 보임. 다시 스캔해 건수가 늘면 자동 해제. 권한은 첨부 삭제·이슈 편집 권한을 따름 ([결정 17](decisions.md)) |
| 재업로드 비교 | 같은 이슈에 같은 이름의 파일을 다시 올리면 직전 파일(지운 파일 포함)과 유형별 건수 증감 표시: 파일 행 배지, 앱 댓글 한 줄, 감사 로그. 건수만 비교 ([결정 19](decisions.md)) |
| 준수 보고서 | 메인 화면 "보고서" 탭: 프로젝트·기간을 골라 정책 설정·현황(상태별·유형별·미검사)·기간 내 조치·예외 목록·생성자를 한 장으로. CSV(섹션별) 내려받기, 브라우저 인쇄로 PDF 저장. 건수만, 탐지 값·이슈 제목 없음. 프로젝트 관리자·Jira 관리자 ([결정 18](decisions.md)) |
| 감사 로그 | 프로젝트별 스캔 기록(수동·일괄·재시도·상세·자동·백필·에이전트, 대상: 첨부파일·요약·설명·댓글), 설정 변경 기록. 기간·결과·실행 방식·실행자 필터, 더 보기, CSV 내보내기. 건수만 기록 |
| 관리자 설정 | 스캔 대상(댓글·요약·설명·첨부파일) 켜기·끄기, 국가 팩 켜기·끄기, 패턴별 켜기·끄기, 탐지 시 댓글 여부와 댓글 언어(영어 기본·한국어, [결정 23](decisions.md)), 커스텀 룰(키워드·정규식, Free 3개), 다운로드·삭제 허용 그룹 |

### 스캔 대상

관리자 설정 → **스캔 대상**에서 댓글·요약·설명·첨부파일을 각각 켜고 끕니다(기본 모두 켜짐). 끈 대상은

- 자동 스캔하지 않습니다. 수동·일괄 스캔도 서버가 `target_off` 코드로 거절하고, 화면에서는 버튼을 숨깁니다.
- 이미 저장된 결과는 지우지 않고 "스캔 대상 꺼짐"으로 흐리게 보여줍니다.
- 이슈 PII 상태와 JQL(`piiStatus`, `piiCount`, `piiHighCount`, `piiType`, `piiTextCount`)에는 끈 동안 넣지 않습니다. 설정을 저장하면 몇 분에 걸쳐 백그라운드에서 다시 셉니다(다시 스캔하지 않음).
- 본문 대상(요약·설명·댓글)이 모두 꺼지면 목록의 "이슈 본문" 행과 이슈 패널의 본문 카드를 숨깁니다. 네 가지가 모두 꺼지면 메인 화면에 설정으로 가는 배너가 뜹니다.

이전 버전의 "이슈 본문" 소스 설정(`textSources`)은 그대로 옮겨집니다(첨부파일은 켜짐). 자세한 내용은 [결정 15](decisions.md).

### 다운로드·삭제 권한

관리자 설정 → **다운로드·삭제**(PII Scanner에서 다운로드·삭제)에서 앱 안 첨부파일 다운로드·삭제를 쓸 수 있는 사람을 정합니다([결정 43](decisions.md)).

- 항상 허용: **Jira 관리자**(`ADMINISTER`)와 **해당 프로젝트 관리자**(`ADMINISTER_PROJECTS`).
- 추가 허용: 관리자가 고른 **Jira 그룹**의 구성원(모든 프로젝트, 최대 20개). 그룹은 이름으로 검색해 추가·삭제하고, 저장하면 설정 감사 로그에 그룹 이름·ID만 남습니다.
- Jira 권한은 그대로: 이슈 보기·첨부파일 다운로드·삭제에 필요한 Jira 권한도 있어야 합니다. 이 설정은 범위를 좁히기만 합니다.
- 서버에서 강제합니다: 삭제(`deleteAttachments`)는 파일마다 `action_not_allowed`로 거부하고 Jira 삭제를 호출하지 않습니다. 일괄 다운로드 기록(`recordBulkDownload`)이 거부되면 ZIP을 만들지 않습니다. 단건 다운로드는 `recordDownload`가 허용·기록한 뒤에만 새 탭을 엽니다. 거부도 감사 로그에 남습니다(결과 오류, 코드 `action_not_allowed`).
- 한계: PII Scanner 화면에만 적용됩니다. Jira 이슈 화면·REST API에서 직접 여는 첨부파일은 프로젝트 권한 스킴으로 관리하세요.

### 탐지 패턴

| 팩 | 패턴 |
|---|---|
| 공통 | 이메일, 신용카드(Luhn), 한국 전화번호 |
| PIPA (한국) | 주민등록번호(체크섬), 사업자등록번호(체크섬), 여권번호, 운전면허번호, 외국인등록번호, 건강보험번호 |
| GDPR (EU·영국) | IBAN(mod-97), 독일 Steuer-ID(ISO 7064), 프랑스 NIR, 스페인 DNI/NIE, 이탈리아 Codice Fiscale, 네덜란드 BSN*, 폴란드 PESEL*, 영국 NINO |
| CCPA (미국) | SSN, ITIN, Medicare MBI, 여권번호*, 운전면허번호*, ABA 라우팅번호*, 미국 전화번호 |
| APPI (일본) | 마이넘버(체크섬), 재류카드번호, 여권번호*, 운전면허번호*, 기초연금번호*, 건강보험 피보험자번호*, 일본 전화번호(휴대·고정·+81), 법인번호(체크섬, **기본 꺼짐**: 개인이 아니라 법인 번호) |

\* 숫자만으로는 다른 번호와 구분되지 않아 앞뒤에 문맥 단어(예: "BSN", "routing", "パスポート", "年金")가 있을 때만 탐지합니다.

PIPA 팩만 기본으로 켜져 있고 GDPR·CCPA·APPI 팩은 관리자 설정에서 켭니다. 전각 숫자·영문·하이픈(예: `０９０－１２３４－５６７８`)은 모든 팩에서 탐지 전에 반각으로 바꿉니다([결정 24](decisions.md)).

같은 문자열을 여러 패턴이 잡으면 더 구체적인 패턴 하나만 셉니다(예: 외국인등록번호가 주민등록번호를, 사업자등록번호가 건강보험번호를 이김, [결정 21](decisions.md)).

### 알림 댓글

- 관리자 설정 → 알림에서 탐지 시 이슈 댓글을 켜고 끄며, **댓글 언어**를 **영어(기본)** 또는 **한국어**로 고릅니다(`commentLanguage`, [결정 23](decisions.md)).
- 댓글은 이슈를 보는 모든 사람에게 같은 글로 남으므로 사이트 전체에 한 언어입니다. 화면은 계속 각 사용자의 Jira 언어를 따릅니다. 이 값이 없는 기존 설치도 영어로 읽습니다.
- 앱이 쓰는 댓글은 첨부파일 탐지, 이슈 본문 탐지, 그 뒤에 붙는 재업로드 비교 한 줄뿐입니다. **건수만** 쓰고 값은 쓰지 않습니다. 예:
  - 영어: `[PII detected] Possible personal data was found in the issue text.` / `Description: Resident registration no. (KR) 1 (values are not shown)`
  - 한국어: `설명: 주민등록번호 1건`
- 패턴 이름은 패턴 ID로 언어별 이름을 찾고, 커스텀 룰은 관리자가 지은 이름을 그대로 씁니다. 댓글 언어 변경도 설정 변경 감사 로그에 남습니다.

### 예외 처리 (오탐·허용)

- 첨부파일 하나 또는 이슈 본문(요약·설명·댓글 전체)을 **오탐** 또는 **허용(수용한 위험)**으로 표시합니다. 탐지가 있는 결과에만 걸 수 있고, 해제할 수 있습니다 ([결정 17](decisions.md)).
- **사유는 필수**(최대 200자)입니다. 화면에 "사유에 개인정보를 쓰지 마세요" 안내가 늘 보이고, 서버가 사유를 모든 국가 팩과 커스텀 룰로 스캔해 개인정보가 있으면 거절합니다(`reason_has_pii`). 감사 로그에는 사유를 넣지 않고 유형만 남깁니다. Rovo `get-exceptions`는 프로젝트 관리자·Jira 관리자에게만 사유를 주고, 사유에 개인정보가 보이면 빼고 표시만 합니다([결정 25](decisions.md)).
- 예외로 표시한 대상은 목록에 "예외: 오탐/허용"으로 흐리게 남고, 마지막 결과도 흐리게 보입니다. 건수·JQL·Rovo 요약에서는 빠지며, 예외만 남은 이슈는 `piiStatus = excepted`입니다. 상태 카드에 "예외"를 따로 셉니다.
- **자동 해제**: 다시 스캔해서 건수가 지정할 때보다 **늘면** 예외를 자동으로 풀고 감사 로그에 `exception_released`(이전·새 건수)를 남깁니다. 같거나 줄면 유지합니다. 첨부파일을 지우면 그 예외도 지웁니다.
- 권한: 첨부파일은 첨부파일 삭제 권한(모든 첨부 삭제, 또는 자기가 올린 파일이면 자기 첨부 삭제), 이슈 본문은 이슈 편집 권한이 있어야 합니다. 프로젝트 관리자·Jira 관리자는 둘 다 할 수 있습니다. 서버에서 사용자 권한으로 확인합니다.

### 준수 보고서

- 메인 화면 세 번째 탭 **보고서**에서 프로젝트와 기간(기본 최근 30일, 최대 400일)을 고르고 "보고서 만들기"를 누르면 한 장으로 만듭니다 ([결정 18](decisions.md)).
  - **정책**: 스캔 대상 4가지, 국가 팩, 끈 패턴, 커스텀 룰 수(이름·패턴은 넣지 않음), 탐지 시 댓글 설정
  - **현황**: 첨부파일·이슈 본문 상태별, 유형별 건수, 미검사 수(지금 기준, 기간과 무관)
  - **기간 내 조치**: 감사 로그의 스캔·삭제·예외 이벤트(최대 1,000건)
  - **예외 목록**: 대상(이슈 키, 파일명 또는 "이슈 본문")·유형·사유·지정자·일시
  - 생성 시각·생성자
- **CSV**(파일 하나에 섹션별) 내려받기, 또는 브라우저 **인쇄**의 "PDF로 저장"으로 남깁니다.
- 그때그때 만들고 **저장하지 않습니다.** 탐지 값과 이슈 제목은 넣지 않고 이슈 키만 씁니다.
- 볼 수 있는 사람은 감사 로그와 같습니다(프로젝트 보기 + 프로젝트 관리자 또는 Jira 관리자).
- **미검사 범위 안내**: 미검사 첨부파일·이슈 본문이 있으면 머리에 "검사 비율 82% (첨부 12개, 본문 5건 미검사). 이 보고서는 검사된 범위만 반영합니다."와 "미완료" 배지를 보여 줍니다(CSV·인쇄에도). **미검사·이전 기준 항목 다시 검사** 버튼은 미검사 항목(과 아래 이전 기준 항목)만 백그라운드 스캔 대기열에 넣습니다(첨부 200개·본문 2,000건씩, 댓글 없음, 감사 로그 기록). 끝나면 보고서를 다시 만듭니다. 여러 프로젝트 비교 표는 검사 비율 100% 미만인 프로젝트를 강조합니다 ([결정 34](decisions.md)).
- **이전 기준 표시**: 결과마다 그 결과를 만든 검사 기준의 짧은 지문(해시)을 함께 저장합니다(규정 팩·패턴 켜기/끄기·켜진 커스텀 룰·엔진 버전. 검사 대상·알림 설정은 넣지 않음). 기준이 바뀌면 이전 결과는 Discovery 탭에 "이전 기준" 배지가 붙고, 보고서·CSV·여러 프로젝트 비교에서 미검사와 따로 세며 "미완료"에 포함됩니다. 지문이 바뀌는 설정을 저장하면 영향 이슈 추정치와 함께 프로젝트별 보고서에서 다시 검사하라고 안내합니다 ([결정 36](decisions.md)).

### 그 밖에

- **마지막 프로젝트와 탭 기억**: 메인 화면에서 마지막으로 본 프로젝트 key와 탭을 브라우저 localStorage에 사이트별로 기억합니다(그 두 값만).
- **영어·한국어 화면**: 사용자의 Jira 언어 설정을 따릅니다.

### 지원 형식과 제한

| 항목 | 값 |
|---|---|
| 형식 | `txt` `csv` `tsv` `log` `json` `md` `xml` `html` `htm` `xlsx` `xls` `pdf` `docx` `pptx` `hwp` `hwpx` `zip` |
| 최대 파일 크기 | **5MB** (넘는 파일은 건너뜀) |
| 이미지로만 된 PDF | "검사 안 됨 · 이미지 PDF"로 표시하고 깨끗함으로 보지 않음. 일부 쪽만 이미지면 나머지를 검사하고 "일부만 검사" |
| 암호 걸린 파일 | "검사 안 됨 · 암호" |
| ZIP 압축 파일 | 안의 지원 형식 파일을 각각 검사해 건수를 합침(zip 안의 zip은 한 단계까지). 제한: 항목 1,000개, 풀었을 때 합계 20MB, 파일당 5MB, 검사 파일 100개. 항목 수·합계 제한을 넘으면 "검사 안 됨", 안에서 건너뛴 파일(미지원 형식·암호·5MB 초과·중첩 초과)이 있으면 "일부만 검사". 암호 걸린 압축 파일은 "검사 안 됨 · 암호"이고 깨끗함으로 보지 않음 ([결정 22](decisions.md)) |
| 이미지 파일 | "지원 안 함" |
| 이슈당 댓글 | 최대 1,000개 검사 |
| 메인 화면 목록 | 프로젝트별 최근 수정된 이슈 2,000개 |

---

## 구조

```
manifest.yml              Forge 모듈 정의 (전역 페이지, 이슈 패널, 관리자 페이지, 트리거, 큐, 이슈 속성 인덱스, Rovo 에이전트·액션·스킬·MCP)
skills/                   rovo:skill 지시문 (pii-safe-posting, pii-compliance-review의 SKILL.md)
src/
  index.js                리졸버 (프론트엔드가 invoke로 부르는 API)
  triggers.js             첨부파일 생성 이벤트, 이슈·댓글 이벤트 → 큐
  queue.js                큐 소비자 (첨부파일 자동 스캔, 본문 스캔, 백필)
  scanService.js          다운로드·스캔·이슈 속성 저장·댓글 공통 로직
  textScanService.js      이슈 본문(요약·설명·댓글) 읽기·스캔·pii-scan-text 저장·댓글·감사 로그
  issueText.js            ADF→텍스트, 이벤트→작업, 앱 댓글 판별, 본문 결과(건수만) — 순수 함수
  textBulk.js             목록 JQL, 백필 큐 묶음 — 순수 함수
  agentText.js            에이전트용 본문 탐지 요약 — 순수 함수
  attachmentList.js       첨부파일 목록 응답 만들기(프로젝트 전체·이슈 하나 공용) — 순수 함수
  attachmentActions.js    첨부파일 삭제(입력 검사·동시 2개·파일별 결과)와 이슈 집계 계산 (테스트 가능하게 분리)
  settings.js             앱 설정 (Forge Storage) + 관리자 권한 확인
  scanTargets.js          스캔 대상 켜기·끄기, 이전 설정 옮기기, 거절 검사, 집계 다시 만들기 묶음 (순수 함수)
  customRules.js          커스텀 룰 CRUD
  demoData.js             데모 데이터 규칙(이슈 내용·권한·지울 대상·multipart 본문) — 순수 함수 (결정 27)
  demoService.js          데모 데이터 만들기·지우기 (asUser로 이슈·댓글·첨부 생성, 이슈 삭제)
  demoFiles.js            samples/demo 샘플 파일 base64 묶음 (자동 생성: scripts/make-demo-bundle.js)
  audit.js                감사 로그 저장·조회·보관 기간 정리 (Forge KVS 커스텀 엔티티), recordEvent()
  reuploadDiff.js         같은 이름 재업로드 직전 파일 찾기·유형별 증감 — 순수 함수
  commentText.js          알림 댓글 문구(영어·한국어), 패턴 ID별 표시 이름, JQL piiType 값 — 순수 함수
  report.js               준수 보고서 만들기(정책·현황·조치·예외) — 순수 함수
  exceptions.js           예외(오탐·허용) 저장 모양·자동 해제·권한 판단 — 순수 함수
  auditEvent.js           감사 이벤트 만들기(허용 필드·건수만), 보관 기간 계산, 접근 권한 판단 — 순수 함수
  agent.js                Rovo 에이전트 액션 6개 (PII Scanner, rovo:mcp 도구)
  agentInput.js           Rovo 액션 입력값 검사 (프로젝트 키·이슈 키·첨부파일 ID·날짜·예외 유형)
  agentViews.js           Rovo 응답 모양(패턴 ID + 영어 유형 이름, 텍스트 검사·예외·감사 요약, 건수만) — 순수 함수
  engine/scanner.js       패턴 매칭 엔진
  patterns/               common, pipa, gdpr, ccpa, helpers(문맥·마스킹)
  parsers/                형식별 텍스트 추출, zip.js(공용 ZIP 리더), archive.js(.zip 압축 파일)
static/main/              React 프론트엔드 (메인 화면 + 관리자 설정 화면을 한 번들로)
  src/App.jsx             첨부파일 목록 (AG Grid Community)
  src/Settings.jsx        관리자 설정
  src/DemoData.jsx        관리자 설정의 데모 데이터 만들기·지우기
  src/AuditLog.jsx        감사 로그 보기 (메인 화면 상단 탭 '감사 로그')
  src/auditFormat.mjs     감사 로그 요약 문구·CSV 만들기
  src/Report.jsx          준수 보고서 보기·CSV·인쇄 (메인 화면 탭 '보고서')
  src/reportFormat.mjs    준수 보고서 CSV (섹션별)
  src/reuploadView.mjs    재업로드 증감 배지·CSV 문구
  src/download.mjs        파일 내려받기(Blob, 감사 로그·보고서 공용)
  src/IssueTextCard.jsx   이슈 패널 상단의 이슈 본문 결과
  src/issueTextRows.mjs   목록의 "이슈 본문" 행 만들기
  src/lastView.mjs        메인 화면에서 마지막 프로젝트 key·탭을 브라우저 localStorage에 사이트별로 기억 (값은 key·탭 이름뿐)
  src/screen.mjs          컨텍스트(moduleKey, 없으면 extension.type)로 화면 판별: 메인(page)·이슈 패널(panel)·관리(admin)
  src/index.js            screen.mjs 결과에 따라 App(page·panel) / Settings 선택
samples/gdpr-sample.txt   데모용 가상 데이터 (실존 인물 아님)
tests/                    패턴·엔진 테스트 (node:test)
```

### 저장 위치

| 데이터 | 위치 | 내용 |
|---|---|---|
| 파일별 결과 | 이슈 속성 `pii-scan-file-<첨부파일ID>` | 상태, 유형별 건수, 위험도별 건수, 오류 코드, 스캔 시각 |
| 본문 결과 | 이슈 속성 `pii-scan-text` | 소스별(요약·설명·탐지 있는 댓글) 상태·유형별·위험도별 건수·스캔 시각, 합계. 32KB를 넘지 않게 댓글은 탐지 있는 것만(최대 150개), 합계는 모든 댓글 기준 |
| 이슈 집계 | 이슈 속성 `pii-scan` (JQL 인덱싱) | 가장 심각한 상태, 총 건수, 높음 건수, 유형 목록(첨부파일 + 본문), 파일별 요약, 본문 요약(`text`, `textTotal`, `textStatus`). 끈 스캔 대상은 건수·상태에서 뺌(`off`) |
| 재업로드 비교 | 이슈 속성 `pii-scan-versions` | 파일 이름별 최근 3개 결과의 유형별 건수(첨부파일 ID, 스캔 시각). 지운 파일과도 비교하기 위해 남김 |
| 예외 | 이슈 속성 `pii-scan-exceptions` | 첨부파일별·본문 예외의 유형, 사유, 지정자 accountId, 지정 시각, 지정할 때 건수 |
| 설정 | Forge Storage `settings` | 스캔 대상(`scanTargets`: 댓글·요약·설명·첨부파일), 활성 국가 팩, 끈 패턴, 댓글 여부, 댓글 언어(`commentLanguage`: `en` 기본 · `ko`) |
| 커스텀 룰 | Forge Storage `custom-rules` | 이름, 종류, 패턴, 위험도, 사용 여부 |
| 감사 로그 | Forge KVS 커스텀 엔티티 `audit-event` (인덱스 `by-project-ts`, `by-ts`, 시각은 문자열 `ts`, [결정 16](decisions.md)) | 시각, 프로젝트·이슈·첨부파일 ID, 파일명, 대상(`source`: 첨부파일·요약·설명·댓글, 댓글 ID), 실행자(accountId 또는 `app/auto`), 실행 방식, 결과, 유형별·위험도별 건수, 오류 코드. 180일 보관 |

---

## 동작 방식

```text
첨부파일 생성 ──────┐                                    ┌─ 이슈 속성 pii-scan-file-<id>
이슈 생성·수정 ─────┤                                    ├─ 이슈 속성 pii-scan-text
댓글 생성·수정 ─────├─ Forge 트리거 ─▶ 비동기 큐 ─────────▶├─ 이슈 속성 pii-scan (JQL 인덱스)
댓글 삭제 ──────────┘   (ignoreSelf)    (스캔 작업자)     ├─ KVS 엔티티 audit-event
                                                         └─ (선택) 알림 댓글
```

| Forge 모듈 | 용도 |
|---|---|
| `jira:globalPage` | 메인 화면: 개인정보 탐지(현황·조치), 감사 로그·보고서 탭 |
| `jira:issuePanel` | 이슈별 결과와 조치 |
| `jira:adminPage` | 정책 설정 (Jira 관리자) |
| `jira:entityProperty` | JQL용 `pii-scan` 인덱스 (`piiStatus`, `piiCount`, `piiHighCount`, `piiType`, `piiTextCount`, `piiTextStatus`) |
| `trigger` | `avi:jira:created:attachment`; `avi:jira:created:issue`, `updated:issue`(요약·설명이 바뀐 경우만), `commented:issue`, `deleted:comment` |
| `consumer` (큐 `pii-scan-queue`) | 첨부파일 스캔, 이슈 본문 스캔, 프로젝트 백필, 설정 변경 후 재집계 |
| `scheduledTrigger` | 하루 한 번 감사 로그 보관 기간 정리 |
| `rovo:agent` + `action` × 3 | PII Scanner 에이전트 |
| Custom UI (`resource: main`) | 세 화면이 쓰는 React 번들 하나 |

그 밖의 동작:

- 텍스트는 형식별로 뽑습니다(PDF, Office, HWP/HWPX, 마크업). Atlassian Document Format(ADF)은 일반 텍스트로 바꾸되 표의 한 행을 한 줄로 유지해 문맥 단어 패턴이 동작하게 합니다.
- 무한 반복 방지: 트리거는 `ignoreSelf`를 쓰고, 코드에서도 작성자 계정으로 앱 자신의 이벤트를 건너뜁니다(댓글 문구로 판단하지 않음). 첫 줄 표식 `[PII detected]` 또는 이전 표식 `[개인정보 탐지]`는 이벤트에 계정 유형이 빠졌을 때만 씁니다.
  **앱이나 봇이 단 댓글(`accountType: app`)은 이 앱이든 다른 앱이든 검사하지 않습니다.** 다른 도구의 알림 댓글 때문에 같은 데이터가 두 번 세지지 않게 하기 위해서입니다 ([결정 20](decisions.md)).
- 수동 스캔과 삭제는 사용자의 Jira 권한(`asUser`)으로 하고, 자동 스캔은 앱 권한(`asApp`)으로 합니다. 다운로드·삭제는 앱 규칙(Jira 관리자·프로젝트 관리자·허용 그룹)도 서버에서 `asUser`의 `mypermissions`·`myself?expand=groups`로 확인합니다.

## 권한

| 범위(scope) | 이유 |
|---|---|
| `read:jira-work` | 이슈·댓글·첨부파일·이슈 속성 읽기, JQL 실행, 이슈·댓글·첨부파일 이벤트 받기 |
| `write:jira-work` | 스캔 결과를 이슈 속성에 쓰기, 알림 댓글 달기, 사용자 요청으로 첨부파일 삭제, 관리자 요청으로 데모 이슈 만들기·지우기 |
| `read:jira-user` | 감사 로그·보고서에 실행자 이름 표시 (저장은 accountId만), 다운로드·삭제 규칙용 사용자 그룹 조회와 설정 화면 그룹 검색 |
| `storage:app` | 설정·커스텀 룰·감사 로그를 Forge 저장소에 저장 |

외부 호출(egress) 없음: 앱은 Atlassian 밖으로 아무것도 보내지 않습니다. 서버 권한 확인·입력 검증·취약점 신고는 [SECURITY.ko.md](SECURITY.ko.md),
무엇을 어디에 얼마나 저장하는지는 [PRIVACY.ko.md](PRIVACY.ko.md)에 있습니다.

```mermaid
flowchart LR
  A["첨부파일"] --> X["텍스트 추출<br/>(메모리)"]
  T["요약·설명·댓글"] --> X
  X --> S["개인정보 탐지"]
  S --> C["유형별·위험도별 건수"]
  S --> V["탐지 값"]
  C --> P["이슈 속성 + JQL"]
  C --> L["감사 로그"]
  C --> N["(선택) 알림 댓글"]
  V -. "요청 시, 마스킹" .-> D["상세 보기<br/>(브라우저 메모리)"]
  V --> Z["버림"]
```

---

## Rovo 에이전트 / Rovo agent

**한국어**

- 에이전트 이름: **PII Scanner** (`rovo:agent` 키 `pii-scanner`). 대상 사용자는 개인정보 보호 담당자, 법무·보안팀입니다.
- 액션 6개 (`src/agent.js`, 응답 모양은 `src/agentViews.js`). 모두 건수만 돌려줍니다:

  | 액션 | 동사 | 내용 |
  |---|---|---|
  | `get-scan-summary` | GET | 프로젝트별 첨부파일 수, 검사·미검사·안전 수, 유형별·위험도별 탐지 건수, 예외 수, 이슈 본문 탐지(`issueText`) |
  | `get-project-attachments` | GET | 위험한 순으로 첨부파일 최대 50개 (이슈 키, 파일명, 첨부파일 ID, 상태, 건수) |
  | `scan-attachment` | TRIGGER | 첨부파일 하나를 지금 스캔하고 결과(건수만)를 이슈 속성에 저장 |
  | `check-text-for-pii` | GET | 텍스트(올리기 전 댓글·설명·페이지·답변)에 개인정보가 있는지, 유형별 건수·위험도. 텍스트는 저장하지 않고, 프로젝트를 알면(입력 또는 화면) 감사 로그에 실행 방식 "Rovo agent"·대상 "Rovo 텍스트 검사"로 건수만 남김 |
  | `get-exceptions` | GET | 프로젝트의 예외(오탐·허용) 목록: 대상, 유형, 지정자, 일시, 지정할 때 건수. `since`·`until`(ISO 날짜)·유형으로 거름. 사유는 프로젝트 관리자·Jira 관리자에게만, 사유에 개인정보가 보이면 빼고 `reasonWithheld` |
  | `get-audit-summary` | GET | 프로젝트·기간(기본 30일, 최대 400일)의 감사 요약: 스캔 수, 탐지가 있던 스캔, 위험도별 탐지 건수, 삭제 수, 예외 지정·해제·자동 해제 수, 실행 방식별 수, 그리고 `issueTrend`: 고위험 탐지가 많은 이슈 최대 10개와 직전 같은 길이 기간 대비 증감, 주요 유형, 파일 이름, 이슈별 감사 활동 건수(업로드·재업로드·재검사·본문 검사·예외·삭제, 결정 30). 프로젝트 관리자·Jira 관리자만 |

- 유형 이름: 결과마다 패턴 ID(`patternId`)와 앱 화면과 같은 영어 이름(예: `kr-rrn` = "Resident registration no. (KR)")을 함께 줍니다. 에이전트가 사용자 언어로 옮겨 답합니다(한국어 질문이면 "주민등록번호"). 예전에 저장된 결과(한국어 이름만)도 ID로 찾아 영어 이름을 냅니다. 커스텀 룰은 룰 이름 그대로(`custom: true`).
- **다른 에이전트가 재사용**:
  - `rovo:mcp`(`pii-scanner-tools`)가 액션 6개를 도구로 내보냅니다. Rovo Studio에서 만든 고객 에이전트가 도구로 추가할 수 있고, 사이트 관리자가 켜면 외부 MCP 클라이언트도 쓸 수 있습니다. 예: 고객지원 에이전트가 답변을 올리기 전에 `check-text-for-pii`를 부른다.
  - `rovo:skill` 두 개(PII Scanner 에이전트가 사용): `pii-safe-posting`(올리기 전 검사 → 고쳐 쓰고 다시 검사), `pii-compliance-review`(요약 + 위험 파일 + 기간 내 예외 + 감사 요약). 지시문은 `skills/*/SKILL.md`.
- 예시 프롬프트 (한국어로 물어도 됩니다):

  ```text
  Summarize PII findings in project <KEY>
  Which attachments contain high-risk personal data?
  Which files have not been scanned yet?
  Scan attachment <id> on <ISSUE-KEY>
  Is there personal data in this text? "<초안 댓글>"
  Which exceptions were approved this month in project <KEY>?
  Show the PII audit summary for project <KEY> for November
  Which issues in project <KEY> had high-severity findings increase in the last 30 days, and why?
  이 프로젝트 첨부파일의 개인정보 현황을 알려줘
  <KEY> 프로젝트에서 이번 달 허용으로 지정된 예외를 보여줘
  ```

- 예외로 표시한 대상은 요약 건수에서 빠지고 따로 표시됩니다(`excepted`, `issueText.issuesExcepted`).

- 에이전트도 앱과 같은 원칙을 따릅니다. **탐지 값은 원문이든 마스킹이든 답하지 않고 건수만 답합니다.** 마스킹 값은 앱 상세 화면에서만 볼 수 있습니다.
- Jira 조회와 다운로드는 `asUser()`로 합니다. 에이전트를 쓰는 사람이 볼 수 없는 프로젝트·이슈는 조회되지 않습니다. 예외 사유와 감사 요약은 감사 로그와 같은 권한(프로젝트 관리자·Jira 관리자)을 따릅니다.
- 프로젝트 키·이슈 키·첨부파일 ID·날짜는 형식을 검사한 뒤에만 JQL·경로·저장소 조회에 넣습니다 (`src/agentInput.js`). 파일 이름은 입력값 대신 Jira에서 가져옵니다.
- 프롬프트는 영어로 쓰고, 답은 사용자가 쓴 언어로 합니다.
- 사용하려면 사이트에서 Rovo가 활성화되어 있어야 합니다. 배포·설치 후 Jira에서 Rovo 채팅 → 에이전트 찾아보기 → PII Scanner.

**English**

- Agent: **PII Scanner** (`rovo:agent` key `pii-scanner`) for privacy officers, legal and security teams, with six actions: `get-scan-summary`, `get-project-attachments`, `scan-attachment` (TRIGGER), `check-text-for-pii`, `get-exceptions`, `get-audit-summary`.
- Types come as `patternId` + the English UI name; the agent translates them into the user's language. Custom rules keep their names.
- Reusable: `rovo:mcp` (`pii-scanner-tools`) exposes all six actions as tools for Rovo Studio agents; `rovo:skill` playbooks `pii-safe-posting` and `pii-compliance-review` (in `skills/`).
- Same rule as the app: **the agent never returns detected values, raw or masked — only counts by type and severity.** Masked values appear only in the app's detail view.
- Jira reads and downloads run `asUser()`, so the agent only sees projects and issues the current user can browse. Exception reasons and the audit summary are limited to project admins and Jira admins.
- Project keys, issue keys, attachment IDs and dates are validated before they reach JQL, REST paths or storage queries (`src/agentInput.js`); file names come from Jira, not from agent input.
- The prompt is in English; the agent answers in the user's language.
- Requires Rovo to be activated on the site. After deploy/install, open Rovo Chat in Jira → Browse agents → PII Scanner.

---

## 감사 로그 / Audit log

**한국어**

- 메인 화면 상단의 **개인정보 탐지 / 감사 로그 / 보고서** 탭으로 전환합니다. 프로젝트 선택은 세 보기가 같이 씁니다.
- 기록하는 것: 스캔 결과마다 이벤트 1건 — 시각, 프로젝트, 이슈, 첨부파일 ID, 파일명, 대상(첨부파일·요약·설명·댓글), 실행자, 실행 방식(`manual` 수동, `bulk` 일괄, `retry` 재시도, `detail` 상세 보기 재스캔, `auto` 자동, 백필 "이슈 본문 모두 스캔", `agent` Rovo — Rovo 텍스트 검사는 대상 `agent_text`), 결과(`clean`, `findings`, `error`, `unscannable`, 일부만 검사 표시), 유형별·위험도별 건수, 오류 코드.
  첨부파일 삭제, 예외 지정·해제·자동 해제(`exception_set`, `exception_cleared`, `exception_released`, 사유는 남기지 않음), 재업로드 비교도 기록합니다.
  관리자 설정 변경(스캔 대상·팩·패턴·댓글 여부·댓글 언어·다운로드·삭제 허용 그룹, 커스텀 룰 추가·삭제·켜기/끄기)도 기록합니다. 커스텀 룰은 이름·종류·위험도만 남기고 **패턴은 남기지 않습니다.**
- **탐지 값은 원문이든 마스킹이든 기록하지 않습니다.** 오류는 코드(`download_failed:403` 등)만 남기고 예외 메시지 원문은 남기지 않습니다.
- 추가만 합니다(append-only). 앱에는 기록을 고치는 기능이 없습니다.
- 볼 수 있는 사람: 그 프로젝트를 볼 수 있고(BROWSE_PROJECTS) **Jira 관리자 또는 프로젝트 관리자**인 사용자. 서버(리졸버)에서 확인합니다.
  설정 변경 기록(전역)은 Jira 관리자만 봅니다.
- 실행자 이름은 리졸버가 현재 사용자 권한으로 조회합니다(`/rest/api/3/user/bulk`). 저장하는 것은 accountId뿐입니다.
- 필터: 기간, 결과, 실행 방식, 실행자. 50건씩 "더 보기". **CSV 내보내기**는 현재 필터 전체(최대 약 5,000건)를 건수만 담아 내려받습니다. 수식으로 해석될 수 있는 셀(`=`, `+`, `-`, `@`로 시작)은 앞에 `'`를 붙입니다.
- 보관 기간: 기본 **180일**. 저장할 때 KVS TTL을 붙이고, 하루 한 번 `scheduledTrigger`(`audit-retention-trigger`)가 기간이 지난 이벤트를 한 번 더 지웁니다.
  바꾸려면 `forge variables set -e <환경> AUDIT_RETENTION_DAYS 90` 후 다시 배포합니다(1~3650). 이미 저장된 이벤트의 TTL은 바뀌지 않으므로 줄일 때는 정리 트리거가 지웁니다.
- 다른 기능에서 기록하기: `import { recordEvent } from './audit'` 후
  `recordEvent('attachment', { action: 'deleted', projectKey, issueKey, issueId, attachmentId, fileName, actor: context.accountId })`.
  실패해도 예외를 던지지 않습니다. 화면에는 실행 방식 "삭제", 결과 "삭제됨"으로 보입니다.

**English**

- Switch with the **Discovery / Audit log / Report** tabs at the top of the main page; the project picker is shared.
- One append-only event per scan outcome (manual, bulk, retry, detail-view rescan, automatic, backfill, Rovo agent), plus deletions and exceptions, with time, project, issue, attachment ID, file name, actor (accountId or `app/auto`), trigger, result, counts per pattern and severity, and error code. Admin settings changes are logged too (custom rules: name, type and severity only — never the pattern).
- **No detected values, raw or masked, are ever recorded.** Errors are reduced to codes.
- Access (checked server-side): users who can browse the project **and** are Jira admins or project admins. The global settings-change log is Jira admins only.
- Filters by date range, result, trigger and actor; "Load more" pagination (50 per page); CSV export of the current filter (counts only, formula-safe).
- Retention: **180 days** by default (KVS TTL on write + daily `scheduledTrigger` sweep). Override with the Forge variable `AUDIT_RETENTION_DAYS` (1–3650).
- Other features can log events through `recordEvent('attachment', { action: 'deleted', … })` from `src/audit.js`.

---

## 설치와 빠른 시험

### 시작하기 전에

- Jira 관리자인 Jira Cloud 사이트(예: `your-site.atlassian.net`).
- **사이트에서 Rovo가 켜져 있어야** 에이전트와 Ask Rovo 버튼을 써 볼 수 있습니다(Atlassian Administration → Rovo).
- **Scrum 또는 Kanban 프로젝트 하나**(기본 이슈 유형, **필수 커스텀 필드 없음**). 새 사이트에는 프로젝트가 없을 수 있고, 샘플 파일을 첨부할 프로젝트가 있어야 합니다.

### 설치(심사·시험)

**production** 설치 링크로 설치합니다:
[PII Scanner for Jira 설치 (production)](https://developer.atlassian.com/console/install/0d50bb72-e632-49eb-a277-69b9aaf2b551?signature=AYABeEU8pPi2GAlV7F7DaGaYSCUAAAADAAdhd3Mta21zAEthcm46YXdzOmttczp1cy13ZXN0LTI6NzA5NTg3ODM1MjQzOmtleS83MDVlZDY3MC1mNTdjLTQxYjUtOWY5Yi1lM2YyZGNjMTQ2ZTcAuAECAQB4CxqLTo9l4lqXuFjNim1xJM%2Bp%2F3TVP9xHS2BrU5DRRucB2Be6q5%2F9%2Bs29wBy%2BkQCR7AAAAH4wfAYJKoZIhvcNAQcGoG8wbQIBADBoBgkqhkiG9w0BBwEwHgYJYIZIAWUDBAEuMBEEDFRdk%2F3LpVQLSXdt%2FwIBEIA78%2B31jIQCd8inlgtSBa8YnmlJYHxUbHV93oLiYPHQPfLjBunQ7i0yqoa3OjxXjeP6Ih6tWImzNwfp%2BrgAB2F3cy1rbXMAS2Fybjphd3M6a21zOmV1LXdlc3QtMTo3MDk1ODc4MzUyNDM6a2V5LzQ2MzBjZTZiLTAwYzMtNGRlMi04NzdiLTYyN2UyMDYwZTVjYwC4AQICAHi9bVMAkme4qVQX1fQHo6ePw3H40A7cGfz7yrmSfBWMXgH6JmsCaGUTgG24SEN%2BoYEeAAAAfjB8BgkqhkiG9w0BBwagbzBtAgEAMGgGCSqGSIb3DQEHATAeBglghkgBZQMEAS4wEQQMQsQ1%2FSWa1o%2FRWQnTAgEQgDt4GMqWkH2%2BB50r9crN4Ib21Iwx3fYyFBgycmAYBt8folCoxRP0u7ElqJvr%2B4xcryz7iiIk1h3nl7Q6PgAHYXdzLWttcwBLYXJuOmF3czprbXM6dXMtZWFzdC0xOjcwOTU4NzgzNTI0MzprZXkvNmMxMjBiYTAtNGNkNS00OTg1LWI4MmUtNDBhMDQ5NTJjYzU3ALgBAgIAeDYASx0XCjkny4iLV6vz%2BKtEGSGT6kdt0QRpkn6D%2FlVEAVGP0q0bvSYt7RWOBjmdnNwAAAB%2BMHwGCSqGSIb3DQEHBqBvMG0CAQAwaAYJKoZIhvcNAQcBMB4GCWCGSAFlAwQBLjARBAyCg17RGnPD%2Bq2IXhwCARCAO3OzaSdAioLLi1WCfFBtPBlqi03Ad%2Be2lw87St1iRZ9Mit%2BGXwXjIvBQRKkyotG8AQRnEa4oJc0fX8bXAgAAAAAMAAAQAAAAAAAAAAAAAAAAACQHeksPASjQvrSBfOZwW5P%2F%2F%2F%2F%2FAAAAAQAAAAAAAAAAAAAAAQAAADLQXgQBqoGtFYTUQSfwSeOprA6oEbj0KuETwvekrGPiMVswGG9uBUn6axtlgG1uqJPk3pwx%2BsY3%2FAsyc5RE29Kh0MM%3D&product=jira)

반드시 production 링크를 씁니다. development 환경으로 설치하면 개발용 화면(스캔 로그 패널·build 번호·데모 데이터 메뉴)이 보입니다([결정 32·44](decisions.md)).

### 직접 빌드·배포

준비물: **Node.js 22.23.4 이상(또는 24.22.1 이상)**, 전역 설치(`npm install -g @forge/cli@latest`)하고 `forge login`한
[Forge CLI](https://developer.atlassian.com/platform/forge/getting-started/) **16 이상**.

```bash
npm ci
(cd static/main && npm ci && npm run build)
forge deploy -e production
forge install -e production --site your-site.atlassian.net --product jira
```

개발할 때는 `-e development`를 씁니다(스캔 로그 패널, build 번호, 데모 데이터 메뉴가 보임).

### 체험

가장 빠른 체험: [samples/demo](../samples/demo)의 샘플 파일(예: `suspect-ko.xlsx`, `suspect-ko.hwpx`, 모두 가짜 값)을 "시작하기 전에"의 프로젝트 이슈에 첨부합니다.
그다음 **앱 → PII Scanner**에서 그 프로젝트를 고릅니다. 첨부파일은 1분 안에, 이슈 본문 결과는 몇 분 안에 보입니다.
설치 없이 전체 흐름은 [데모 영상](https://youtu.be/tk3Gto4zyZA)으로 볼 수 있습니다.
관리자 설정의 데모 데이터(샘플 이슈 만들기·지우기)는 development 환경 전용입니다(개발·영상 촬영용, [결정 44](decisions.md)).

직접 시험 — **가짜 예시 값만** 쓰세요:

1. 이슈를 만들고 설명에 아래를 넣습니다(모두 합성 시험 데이터).

   ```text
   Resident Registration Number: 900101-1234568
   Card: 4111-1111-1111-1111
   Contact: test@example.com
   ```

2. 이벤트를 기다리거나(최대 몇 분) 이슈 패널에서 **스캔**을 누릅니다. 이슈 본문 카드에 3건(높음 2, 낮음 1)이 보입니다.
3. 같은 내용을 `.txt` 파일로 저장해 첨부합니다. 첨부파일은 자동으로 스캔됩니다.
4. JQL `piiStatus = findings`, `piiTextCount > 0`을 실행해 봅니다.
5. **앱 → PII Scanner**를 열고 **감사 로그**, **보고서** 탭을 확인합니다.
6. Rovo 에이전트에게 `Summarize PII findings in project <KEY>`라고 물어봅니다.

GDPR 팩용 합성 데이터는 [samples/gdpr-sample.txt](../samples/gdpr-sample.txt)에 있습니다. 단위 테스트는 `npm test`.

---

## 개발 환경

### 준비물

- Node.js 22.23.4 이상 또는 24.22.1 이상 (`nvm install 22 && nvm use 22`로 22의 최신을 받으면 됩니다). Forge CLI 16이 이 버전을 요구합니다(`package.json`의 `engines`).
- Forge CLI **16 이상**을 전역으로 (`npm install -g @forge/cli@latest`) 설치한 뒤 `forge login`.
  저장소에는 CLI를 devDependency로 두지 않습니다. CLI 13.x는 manifest의 `app.rovo`(Ask Rovo, 결정 28)를 거부해 `forge lint`가 실패합니다.

### 설치

```bash
git clone https://github.com/eabae/pii-scanner-for-jira.git
cd pii-scanner-for-jira
npm ci
cd static/main
npm ci   # static/main/.npmrc의 legacy-peer-deps=true가 적용된다
cd ../..
```

- `npm ci`는 lock 파일에 적힌 버전 그대로 설치합니다. 의존성을 바꿀 때만 `npm install <패키지>`를 쓰고 lock을 함께 커밋합니다.
- react-scripts 5의 peer 범위(TypeScript ^3 || ^4 등)가 다른 의존성과 맞지 않아 static/main은 legacy peer 해석으로 lock을 만듭니다.
  `static/main/.npmrc`에 `legacy-peer-deps=true`가 있으므로 따로 플래그를 붙이지 않아도 됩니다.

### 빌드와 배포

```bash
cd static/main && npm run build && cd ../..
forge deploy -e development
```

- 처음 쓰는 사이트라면 `forge install -e development` 로 설치합니다.
- 화면이 예전 그대로면 Jira 탭에서 Cmd+Shift+R. 화면 맨 아래 `build MMDD-HHMM` 으로 어떤 빌드가 떠 있는지 확인할 수 있습니다.
  빌드 번호를 넣으려면 `REACT_APP_BUILD_ID=$(date +%m%d-%H%M) npm run build`.
- 여러 컴퓨터에서 배포하면 마지막 배포가 이깁니다. 배포 전에 `git pull`.

### 로고와 아이콘

- 원본 로고와 PNG는 `docs/brand/`에 있습니다. 자세한 내용은 `docs/brand/README.md`.
- 이슈 패널·관리 페이지·전역 페이지(사이드바 Apps)·Rovo 에이전트 아이콘은 `icon: resource:main;icons/pii-scanner-logo.svg` (파일: `static/main/public/icons/`).
- Developer Console·Marketplace의 앱 아이콘은 manifest와 별개로, 앱 소유자가 직접 업로드합니다.

### 다국어 (영어·한국어)

- 화면 문구는 `static/main/src/en.json`, `ko.json`에 있습니다. 두 파일의 키는 항상 같아야 합니다.
- 언어는 Jira 사용자 설정(`view.getContext().locale`)을 따릅니다. 지원하지 않는 언어는 영어로 표시합니다.
- 패턴·국가 팩 이름은 ID로(`patterns.<id>`, `packs.<id>`), 서버 오류는 `code`로(`errors.<code>`) 번역합니다.
- 언어를 추가하려면 JSON 파일을 하나 더 만들고 `src/i18n.js`의 `resources`와 `SUPPORTED_LANGUAGES`에 넣습니다.

### 테스트와 점검

```bash
npm test          # 패턴·엔진 단위 테스트
forge lint        # Forge 정적 점검 (Forge CLI 16+, npm run lint와 같음)
forge logs -e development   # 백엔드 로그
```

### 브랜치

- 작업은 `feature/<작업명>` 브랜치에서 하고 `main`에는 PR로 합칩니다.
- `main` 직접 푸시, force push, 태그는 하지 않습니다.

---

## 알려진 한계

- 문맥 단어가 필요한 패턴은 긴 표에서 헤더와 멀리 떨어진 아래쪽 행을 놓칠 수 있습니다.
- 첨부파일 목록은 최근 수정된 이슈 2,000개까지 불러옵니다.
- 이미지·스캔 PDF의 글자 인식(OCR)은 하지 않습니다.
- **Jira 변경 기록(History)에는 이전 요약·설명 내용이 남습니다.** 본문을 고쳐 개인정보를 지워도 변경 기록의 옛 값은 남고, 이 앱은 그것을 지울 수 없습니다. 꼭 지워야 하면 이슈를 새로 만들고 옛 이슈를 지우는 등 Jira 관리자 절차가 필요합니다.
- 댓글 수정 이력, 작업 로그(worklog), 사용자 정의 필드(custom field)는 검사하지 않습니다.
- 이슈 이벤트가 앱에 도착하기까지 최대 3분쯤 걸릴 수 있습니다. 한 이슈의 댓글은 최대 1,000개까지 검사합니다.
- **공개 범위가 제한된(그룹·역할 제한) 댓글은 자동으로 검사하지 않습니다.** Forge가 기본으로 이런 댓글의 이벤트를 보내지 않기 때문입니다(`read:restricted-comment-event:jira` 같은 scope가 필요하며 이 앱은 요청하지 않음, [Jira events: Comment events](https://developer.atlassian.com/platform/forge/events-reference/jira/)). 이슈 본문을 다시 검사할 때(수동·일괄·보고서의 다시 검사) 앱이 읽을 수 있는 범위에서만 반영됩니다.
- 검사 기준(규정 팩·패턴 켜기/끄기·커스텀 룰·엔진 버전)이 바뀌기 전에 검사한 결과는 **이전 기준**으로 표시되고 자동으로 다시 검사하지 않습니다. 프로젝트마다 준수 보고서의 "미검사·이전 기준 항목 다시 검사"를 쓰세요. 이 기능 이전 결과는 처음 배포됐을 때의 기준으로 검사한 것으로 봅니다([결정 36](decisions.md)).
- 목록은 첨부파일이 있거나 본문 탐지가 있는 이슈만 보여줍니다. 본문을 아직 스캔하지 않은, 첨부파일 없는 이슈는 "이슈 본문 모두 스캔"을 해야 나타납니다.
- 관리자 설정 화면의 Free 플랜 제한(커스텀 룰 3개)은 해커톤용 고정값입니다.
- 다운로드·삭제 권한 규칙은 PII Scanner 화면에만 적용됩니다. Jira 권한이 있는 사람은 Jira 이슈 화면이나 REST API로 첨부파일을 직접 열거나 지울 수 있고, 그 다운로드는 앱 감사 로그에 남지 않습니다. 프로젝트 권한 스킴으로 관리하세요.
- 알림 댓글은 사이트 전체에 한 언어(관리자가 정한 영어 또는 한국어)로 쓰고, 읽는 사람마다 바꾸지 않습니다.
- 이번 버전에서 JQL `piiType` 값이 한국어 패턴 이름에서 패턴 ID로 바뀌었습니다. 예전에 스캔한 이슈는 결과가 다시 만들어질 때까지(다시 스캔하거나 설정에서 스캔 대상을 저장) 옛 값이 남으므로, `piiType = "주민등록번호"` 같은 저장된 필터는 `piiType = "kr-rrn"`으로 바꿔야 합니다 ([결정 23](decisions.md)).
- 앱을 업데이트한 뒤 한동안 Rovo 채팅 머리글에 예전 에이전트 이름이나 아이콘이 캐시되어 보일 수 있습니다.
- `get-exceptions`는 첨부파일이 있거나 본문 탐지가 있는 이슈에서 예외를 읽으므로, 첨부파일 없는 이슈의 본문 예외는 빠질 수 있습니다(준수 보고서와 같은 한계).
- `check-text-for-pii`는 프로젝트를 알 때(입력 또는 화면 컨텍스트)만 감사 로그에 남습니다.
- 이슈를 편집할 수 있는 사람은 REST API로 이슈 속성도 고칠 수 있습니다. 감사 로그는 앱을 거친 변경만 남습니다.
- 예외는 건수만 비교하므로, 같은 건수로 다른 개인정보가 바뀌어 들어오면 예외가 유지됩니다.

---

## 기술 스택

- Atlassian Forge (Node.js 22 런타임), Custom UI, Forge 트리거, Async Events 큐, Forge KVS 커스텀 엔티티, Rovo 에이전트·액션·스킬·MCP 도구(`rovo:agent`, `action`, `rovo:skill`, `rovo:mcp`)
- 백엔드: `@forge/api`, `@forge/resolver`, `@forge/events`, `@forge/kvs`; 파서 `pdf-parse`, `mammoth`, `xlsx`(SheetJS 공식 CDN tarball 0.20.3 — npm에는 0.18.5까지만 있다, 결정 42), 자체 ZIP/HWP 리더
- 프론트엔드: React 18, AG Grid Community 33 (정적 CSS 테마), i18next (영어·한국어), `@forge/bridge`
- 테스트: Node.js 내장 테스트 러너 (`node:test`)

## 라이선스

[MIT](../LICENSE) © 2026 PII Scanner for Jira contributors
