# PII Scanner for Jira — 데모 영상 대본 (목표 4분 30초, 최대 5분)

- 내레이션: 영어(Devpost 심사용). 화면 동작: 한국어 메모.
- 화면에 나오는 값은 모두 가짜 시험 값. 사이트 주소는 개인/시험 사이트만 보이게.
- 촬영 전 준비: 앱 최신 배포, 데모 프로젝트(예: DEMO) 비워 두기, samples/demo/ 파일 준비, 검사 대상 4개 모두 켜기, 설정 Notifications의 Comment language = English, 브라우저 확대 110%, 알림·북마크바 숨기기.

---

## 0. 오프닝 — 0:00~0:20
**화면:** Jira 이슈 하나에 첨부파일(엑셀·PDF)이 잔뜩 달린 화면 → 천천히 스크롤.
**내레이션:**
> Jira is where teams share everything — including spreadsheets, contracts and screenshots that quietly carry personal data. Under PIPA, GDPR and CCPA, that is a liability nobody can see.
> PII Scanner for Jira finds it — in attachments and issue text, under Korean, EU or US rules — helps you act on it, and proves what you did. It runs entirely on Atlassian, and never stores the personal data itself.

## 1. 핵심 원칙 — 0:20~0:35
**화면:** 앱 메인 화면 상단 + 감사 로그 탭의 "Counts only — detected values are never recorded" 문구 확대 → docs/brand/data-flow.svg 한 장(2초).
**내레이션:**
> Two rules drive the whole design. Nothing leaves Atlassian — the app is Runs on Atlassian, with no egress. And detected values are never stored, not even masked. We only keep counts by type.

## 2. 정책(Policy) — 0:35~1:05
**화면:** Jira 설정 > 앱 > PII Scanner Settings → Scan targets 4개 스위치 → Country packs → Detection patterns → Custom rules(0/3) 순으로 짧게 클릭.
**내레이션:**
> Admins set the policy first: what to scan — comments, summary, description, attachments — which country packs apply, which patterns to skip, and up to three custom rules.
> Trying it out? One button — Create demo data — fills a test project with synthetic issues and files, so you see results in minutes.
(화면: Demo data 카드의 Create demo data 버튼을 가리키기만 한다. 본 촬영은 수동 업로드로 진행.)

## 3. 자동 검사 → 현황(Status) — 1:05~2:00
**화면:**
1. DEMO-1 이슈 생성, 설명에 가짜 주민등록번호 붙여넣기 → 저장.
2. `customer-list.xlsx`(v1)와 `suspect-ko.pdf`, `archive-ko.zip` 업로드.
3. 몇 초 뒤 앱 댓글이 달림(건수만, 원문 없음) → 확대.
4. 이슈 패널 열기: 본문 카드 + "Attachments on this issue" 표.
5. JQL 검색 `piiStatus = findings` → DEMO-1 표시.
6. 메인 화면 Discovery 탭: 프로젝트 선택 → 상태 카드(Suspected/Clean/Unscanned) → 이슈별 그룹 표.
**내레이션:**
> As soon as text is written or a file is uploaded, the app scans it in the background — Excel, Word, PDF, PowerPoint, Hangul, ZIP and text.
> The issue gets a short comment with counts only. The issue panel shows what was found, and because results are indexed, you can search them with JQL — piiStatus, piiCount, piiTextCount.
> The project view rolls everything up, so a privacy officer sees the whole project at a glance.

## 4. 조치(Action) — 2:00~2:35
**화면:** 메인 화면 Discovery 탭에서 의심 파일 행 → Details(마스킹 값이 화면에만 보임) → 다운로드 버튼 → Delete → 확인 창("can't be undone", 파일·이슈·PII 상태 표) → 삭제.
**내레이션:**
> Need to look closer? Details re-scans the file on the fly and shows masked values on screen only — nothing is written back.
> Then act: download to fix it, or delete it. Deletion always shows exactly what will go, and respects Jira permissions.

## 5. 재업로드 비교 — 2:35~3:00
**화면:** 같은 이슈에 `customer-list.xlsx`(v2, 주민 1건) 다시 업로드 → 행에 "New version −2" 배지 → 앱 댓글의 "vs. previous file" 줄.
**내레이션:**
> When someone uploads a "cleaned" version with the same name, PII Scanner compares it with the previous one by count — so you can tell whether the fix actually worked.

## 6. 예외(Exception) — 3:00~3:25
**화면:** `false-positive-order-ko.txt` 행 → Exception → "False positive" 선택 → 사유 입력("Order number, not a card") → 저장 → 상태 카드에서 Suspected 감소, Exception 1 증가.
**내레이션:**
> Not every match is personal data. Mark it as a false positive or an accepted risk, with a reason. It leaves the counts and JQL, stays visible, and is lifted automatically if a later scan finds more.

## 7. Rovo — 3:25~3:50
**화면:** Rovo Chat → PII Scanner 에이전트 → "Summarize PII findings in project DEMO" → 건수 요약 답변. (Ask Rovo 버튼이 배포됐으면: 보고서 화면의 Ask Rovo 버튼으로 시작 — 다른 작업자가 구현 중, 촬영 전 확인)
**내레이션:**
> Prefer to ask? The Rovo agent summarizes findings, checks a draft for personal data before you post it, and can scan a file on request — and it, too, only ever answers with counts. Other agents can reuse the same tools.
> (촬영 전 확인: 머리글이 옛 이름 "PII Compliance Advisor"이면 머리글이 안 보이게 구도 잡기)

## 8. 감사 기록 → 준수 보고서 — 3:50~4:25
**화면:** 감사 로그 탭(스캔·삭제·예외 이벤트, 필터) → Report 탭 → 기간 선택 → Create report → (a) 정책 (b) 현황 (c) 조치 (d) 예외 섹션 스크롤 → Download CSV / Print / PDF.
**내레이션:**
> Every scan, deletion and exception is in the audit log — counts only, kept for 180 days.
> And when the auditor asks, one click builds a compliance report: the policy in force, the current status, the actions taken and every exception with its reason. Export it as CSV or PDF.

## 9. 마무리 — 4:25~4:40
**화면:** 메인 화면 전체 → 로고.
**내레이션:**
> Policy, status, action, exception, audit, evidence — the full privacy loop, inside Jira, Runs on Atlassian, and without keeping a single piece of the data it protects.
> PII Scanner for Jira.

---

## 촬영 체크리스트
- [ ] 모든 화면의 값이 가짜인지(실제 사용자 이름·이메일 노출 주의: 프로필 아바타·작성자 이름 가리기 고려)
- [ ] 다른 PII 앱이 설치돼 있지 않은지
- [ ] 감사 로그에 데모 전 이벤트가 정리돼 있는지(새 데모 프로젝트 사용 권장)
- [ ] 설정 Comment language = English
- [ ] 영상 길이 5분 이하, 자막(영어) 추가
- [ ] Rovo 머리글 이름 확인
- [ ] Ask Rovo 버튼 배포 여부 확인(안 됐으면 7번은 Rovo Chat에서 바로 시작)
