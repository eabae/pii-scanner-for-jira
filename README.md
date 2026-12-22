# PII Scanner for Jira

> 한국어 개발 문서(구조, 로컬 준비, 배포, 브랜치 규칙): [docs/README.ko.md](docs/README.ko.md) ·
> Design decisions (Korean): [docs/decisions.md](docs/decisions.md) ·
> [Security](SECURITY.md) · [Privacy](PRIVACY.md) · [Threat model](docs/threat-model.md)

**A Forge app that finds personal data in Jira attachments (PDF, Office, HWP, ZIP and more) and in
issue text and comments, checked against the Korean, EU or US rules you choose.** Attachments that
contain personal data can be downloaded or deleted right from the app, and everything is governed with
an audit log, a compliance report and a Rovo agent. All processing happens inside Atlassian
(Runs on Atlassian, no egress), and detected values are never stored.

Built for Atlassian Codegeist 2026.

![Main page — attachment and issue-text status by project](docs/images/main-page.png)

---

## Why

Jira collects personal data without anyone deciding it should. Customer spreadsheets get attached
to support tickets, ID card scans are uploaded "just for this one case", and phone numbers and
national ID numbers are pasted into descriptions and comments. Months later nobody knows what is
there, who can see it, or whether it was cleaned up.

Privacy laws such as **PIPA** (South Korea), **GDPR** (EU/UK) and **CCPA** (US) expect
organizations to know where personal data lives, minimize it, and show what they did about it.
PII Scanner gives Jira admins and project admins that visibility and an audit trail inside Jira.

## Key principle: detected values are never stored

A tool that hunts for personal data must not become another place where personal data piles up.

- Detected values — raw **or masked** — are never written to Forge storage, issue properties,
  comments, the audit log, reports or Rovo responses.
- The app stores **status and counts by type and severity only** (for example
  "Resident Registration Number: 2, Email: 1").
- Masked values (such as `90****-*******` or `t***@e***.com`) are shown only in the detail view,
  kept in browser memory, and produced by rescanning the file or issue text on demand.
- Downloads go straight from Jira to the user's browser; file bytes never pass through the app
  for downloading.

### Data flow

```mermaid
flowchart LR
  A["Attachments"] --> X["Extract text<br/>(in memory)"]
  T["Summary, description,<br/>comments"] --> X
  X --> S["Detect PII"]
  S --> C["Counts by type<br/>and severity"]
  S --> V["Detected values"]
  C --> P["Issue properties + JQL"]
  C --> L["Audit log"]
  C --> N["Optional comment"]
  V -. "on request, masked" .-> D["Detail view<br/>(browser memory)"]
  V --> Z["Discarded"]
```

Everything runs on Atlassian Forge with no egress. What is stored, where and for how long:
[PRIVACY.md](PRIVACY.md). Permission checks, input validation and how to report a vulnerability:
[SECURITY.md](SECURITY.md). Slide-ready picture: [docs/brand/data-flow.svg](docs/brand/data-flow.svg).

## Features

The features follow a governance flow: **Policy → Status → Actions → Exceptions → Audit log →
Compliance report**.

### 1. Policy (admin settings)

![Admin settings](docs/images/admin-settings.png)

| Setting | What it does |
| --- | --- |
| Scan targets | Turn each of **comments, summary, description and attachments** on or off (all on by default). Turned-off targets are not scanned (the server also rejects manual scans), and their previous results stay visible but greyed out and are excluded from counts and JQL. |
| Country packs | Common patterns are always on. Enable **PIPA (South Korea)** (on by default), **GDPR (EU/UK)**, **CCPA (US)** and/or **APPI (Japan)** packs. |
| Pattern on/off | Disable individual patterns that do not apply to your organization. |
| Custom rules | Up to **3** keyword or regular-expression rules with a severity (fixed limit for the hackathon build). |
| Notification comment | Optionally post an issue comment when findings appear (counts only), in **English** (default) or **Korean**. |
| Download and delete in PII Scanner | Who can download and delete attachments in the app. **Jira admins and the project's admins** always can; add **Jira groups** to allow more people (in every project). Jira's own permissions still apply on top, so this only narrows access. Changes are in the settings audit log (group names and IDs only). |

Built-in patterns (checksums and context words keep false positives down):

| Pack | Patterns |
| --- | --- |
| Common | Email address, credit card number (Luhn), Korean phone number |
| PIPA (South Korea) | Resident Registration Number (checksum), Business Registration Number (checksum), passport number, driver license number, Alien Registration Number, health insurance number |
| GDPR (EU/UK) | IBAN (mod-97), German Tax ID (ISO 7064), French NIR, Spanish DNI/NIE, Italian Codice Fiscale, Dutch BSN\*, Polish PESEL\*, UK National Insurance Number |
| CCPA (US) | SSN, ITIN, Medicare Beneficiary Identifier, US passport number\*, US driver license number\*, ABA routing number\*, US phone number |
| APPI (Japan) | My Number (check digit), Residence Card Number, Japanese passport number\*, driver's license number\*, Basic Pension Number\*, health insurance number\*, Japanese phone number (mobile, landline, +81), Corporate Number (check digit, **off by default**: it identifies companies, not people) |

\* Detected only when a context word (for example "BSN", "routing", "パスポート" or "年金") appears near the number,
because the digits alone look like order or ticket numbers.

Full-width digits, letters and hyphens (for example `０９０－１２３４－５６７８`, common in Japanese documents)
are normalized to half-width before matching, for every pack.

### 2. Status

- **Main page** (Apps → PII Scanner), **Discovery** tab: pick a project and see status cards (findings, clean,
  unscanned, unscannable, error, excepted, target off) and a grouped table of every attachment,
  plus an "Issue text" row per issue. Search, filter by status, expand or collapse groups.
- **Issue panel**: the issue-text result by source (summary, description, comments) and this
  issue's attachments, with the same scan, detail, exception, download and delete actions.
- **JQL** (issue property index):

  ```text
  piiStatus = findings          -- attachment or issue-text findings
  piiCount > 0
  piiHighCount > 0              -- high-severity findings
  piiTextCount > 0              -- issue text only
  piiTextStatus = findings
  piiStatus = excepted          -- only excepted findings remain
  piiType = "kr-rrn"            -- by pattern ID (custom rules: by rule name)
  ```

  `piiType` values are pattern IDs such as `common-email`, `common-card`, `kr-rrn`, `eu-iban`,
  `us-ssn` (language-independent), or the rule name for custom rules.

- **Rovo agent "PII Scanner"**: project summaries, riskiest attachments, on-demand scans,
  text checks before posting, exceptions and audit summaries — counts only, and reusable by other
  agents as tools (see [Rovo agent](#rovo-agent)).

### 3. Actions

Download (single and bulk) and delete are limited to **Jira admins, project admins and the groups an
admin allows** (see *Download and delete in PII Scanner* in settings). Other users see these buttons
turned off with a tooltip, and the server refuses them (`action_not_allowed`) and records the refusal in
the audit log. Jira's own view, download and delete permissions still apply as well.

- **Scan / rescan** a single file or issue text, scan selected rows in bulk, retry on error, and
  (project or Jira admins) **scan all issue text** in a project in the background.
- **Download**: the server first checks the user is allowed and writes an audit log entry, then the
  app opens the Jira attachment URL in a new tab, so the browser downloads it with the user's own
  Jira session.
- **Bulk download** (Discovery tab): pick up to 50 attachments (200MB) and save them as one ZIP
  (`<issue key>/<file name>`), fetched in your browser with your own Jira permissions, with progress,
  cancel, a "store it safely" reminder and an audit log entry per file (no values).
- **Delete** per row or for selected files. A confirmation dialog shows the file, issue and PII
  count and stresses that deletion cannot be undone. Deletion runs **as the user**, so Jira's
  attachment-delete permissions apply, and per-file results (for example "no permission") are shown.
- **Notification comment** when findings appear, for example
  "Description: Resident registration no. (KR) 1 (values are not shown)" — counts only, never the
  value. Comment language is an admin setting (English by default, or Korean).
  For issue text there is **one comment per issue**: a yellow warning panel
  ("[PII detected] PII Scanner: 2 possible personal data items found") followed by a table of
  location · type · count · risk (HIGH / MEDIUM / LOW lozenges, highest risk first). When a rescan
  finds nothing, the same comment is rewritten as a green "personal data is no longer found" panel;
  new findings turn it back into a warning. Clean issues never get a comment.

### 4. Exceptions

- Mark an attachment or an issue's text as **False positive** or **Accepted risk**, with a
  required reason (max 200 characters). The UI warns not to put personal data in the reason, and
  the server scans the reason and rejects it if it contains PII.
- Excepted items stay visible (greyed out) but are excluded from counts, JQL and Rovo summaries.
- If a later scan finds **more** items than when the exception was set, the exception is lifted
  automatically and the release is logged.
- Who can set exceptions follows Jira permissions: delete-attachment permission for files,
  edit-issue permission for issue text.

### 5. Audit log

- Append-only events for scans (manual, bulk, retry, detail, automatic, backfill, Rovo),
  deletions, exceptions and settings changes — **counts only**, error codes instead of messages,
  and custom rule names without their patterns.
- Filters by date range, result, trigger and actor; "Load more" paging; **CSV export**
  (formula-injection safe).
- Retained for **180 days** by default.
- Visible to users who can browse the project **and** are project admins or Jira admins
  (checked on the server). The settings-change log is for Jira admins only.

### 6. Compliance report

![Compliance report](docs/images/evidence-report.png)

- One page per project and date range: **policy** (scan targets, packs, disabled patterns,
  custom rule count, comment setting), **status** (by state and type, unscanned count),
  **actions** in the period (scans, deletions, exceptions) and the **exception list**
  (target, type, reason, who, when).
- Export as **CSV** (one file, one section per block) or **print to PDF** from the browser.
- **Multiple projects** mode: pick up to 20 projects you can view (checked again on the server) to see
  the totals and a by-project comparison sorted by high-severity findings; select a project to open its own report.
- **Coverage warning**: if any attachments or issue text are not scanned yet, the report shows
  "Scan coverage 82% (12 attachments and 5 issue texts not scanned). This report reflects only what has
  been scanned." and an *Incomplete* badge (also in the CSV and the printout). **Scan unscanned and earlier-settings items**
  queues only those items for a background scan (200 attachments and 2,000 issue texts at a time, no
  comments, recorded in the audit log); create the report again when they finish. In multiple-projects
  mode, projects below 100% coverage are highlighted.
- **Earlier settings**: each result stores a short fingerprint (hash) of the detection settings that
  produced it — packs, pattern toggles, enabled custom rules and engine version, not scan targets or
  notification options. When the settings change, older results show an *Earlier settings* badge on the
  Discovery tab, are counted separately from unscanned items in the report, CSV and project comparison,
  and keep the report *Incomplete*. The button is now **Scan unscanned and earlier-settings items**
  (unscanned first, same limits). After saving settings that change the fingerprint, admins see an
  estimate of affected issues and are pointed to each project's report.
- Generated on demand and never stored. No detected values and no issue summaries (issue keys only).

### Also included

- **Re-upload comparison**: when a file with the same name is uploaded again to the same issue,
  the app compares counts by type with the previous file (even if it was deleted) and shows a
  badge such as "New version +2 −1", plus a line in the notification comment and the audit log.
- **Demo data (development environment only)**: in the development environment, admin settings →
  Demo data creates and removes sample issues with fake values in a chosen project, for development
  and recording the demo video. It is hidden and refused on the server in staging and production
  ([decision 44](docs/decisions.md)).
- **Remembers your last project and tab** on the main page (browser local storage, per site;
  only the project key and tab name are kept).
- **English and Korean UI**, following the user's Jira language.

## Supported file formats and limits

| Item | Value |
| --- | --- |
| Formats | `txt` `csv` `tsv` `log` `json` `md` `xml` `html` `htm` `xlsx` `xls` `pdf` `docx` `pptx` `hwp` `hwpx` `zip` |
| Max file size | **5 MB** (larger files are skipped) |
| Image-only PDF | Marked "Not scanned · image PDF" — never treated as clean. PDFs with some image pages are scanned and marked "Partially scanned". |
| Encrypted files | Marked "Not scanned · password" |
| ZIP archives | Supported files inside are scanned and counted together (one level of zip-in-zip). Limits: 1,000 entries, 20 MB unpacked in total, 5 MB per file, 100 files scanned. Over the entry or total limit → "Not scanned"; files skipped inside (unsupported, password, too large, too deep) → "Partially scanned". A password-protected archive is "Not scanned · password", never clean. |
| Images | Marked "Unsupported" |
| Comments per issue | Up to 1,000 comments are scanned |
| Main page list | The 2,000 most recently updated issues per project |

## Rovo agent

The **PII Scanner** agent (`rovo:agent` key `pii-scanner`) is built for privacy officers,
legal and security teams. It has six actions, and the same actions are reusable by other agents:

| Action | Verb | Returns (counts only) |
| --- | --- | --- |
| `get-scan-summary` | GET | Project statistics: attachments scanned / unscanned / clean, findings by type and severity, exceptions, and issue-text findings |
| `get-project-attachments` | GET | Up to 50 attachments, riskiest first (issue key, file name, attachment ID, upload and scan time, status, counts) |
| `scan-attachment` | TRIGGER | Scans one attachment now and saves the counts to the issue |
| `check-text-for-pii` | GET | Checks a piece of text (a draft comment, description, page or reply) before it is posted: whether personal data was found, counts by type and severity. The text is not stored; the check is logged as counts only (trigger "Rovo agent") when a project is known |
| `get-exceptions` | GET | Exceptions (false positive / accepted risk) in a project: target, type, who set it, when, finding count at that time. Filter by `since` / `until` / type. Reasons only for project admins and Jira admins (withheld if they appear to contain personal data) |
| `get-audit-summary` | GET | Audit counts for a project and period (default 30 days): scans, findings by severity, deletions, exceptions set / cleared / lifted, plus `issueTrend`: the top 10 issues by high-severity findings with the change versus the previous period of the same length, main types, file names and audit activity counts per issue (uploads, re-uploads, rescans, issue text scans, exceptions, deletions). Project admins and Jira admins only |

Each PII type is returned as a stable `patternId` plus the English display name used in the app
(for example `kr-rrn` = "Resident registration no. (KR)"); the agent translates the names into the
user's language. Custom rules keep the name an admin gave them.

**Reusable by other agents**

- `rovo:mcp` (`pii-scanner-tools`) exposes all six actions as tools that custom agents in Rovo Studio
  can add (and, if a site admin enables it, external MCP clients). Example: a support agent calls
  `check-text-for-pii` before posting a reply.
- `rovo:skill` playbooks used by the PII Scanner agent:
  `pii-safe-posting` (check text before posting, rewrite and check again) and
  `pii-compliance-review` (summary + risky files + exceptions + audit activity for a period).
  Their instructions are in [`skills/`](skills/).

Example prompts:

```text
Summarize PII findings in project <KEY>
Which attachments contain high-risk personal data?
Which files have not been scanned yet?
Scan attachment <id> on <ISSUE-KEY>
Is there personal data in this text? "<draft comment>"
Which exceptions were approved this month in project <KEY>?
Show the PII audit summary for project <KEY> for November
Which issues in project <KEY> had high-severity findings increase in the last 30 days, and why?
이 프로젝트 첨부파일의 개인정보 현황을 알려줘
```

The agent never sees or returns detected values. Jira calls run as the current user, so it only
answers about projects and issues that user can browse; the exception reasons and the audit summary
follow the audit-log rule (project admins and Jira admins). Project keys, issue keys, attachment IDs
and dates are validated before they reach JQL, REST paths or storage queries. It answers in the
user's language. Rovo must be enabled on the site.

**Ask Rovo buttons**

The Report tab, the Audit log tab (project view) and the finding detail view have an **Ask Rovo**
button. It opens Rovo chat with the PII Scanner agent and a ready-made question in the user's
language (English or Korean):

| Where | Question |
| --- | --- |
| Report | Summarize the project's compliance report for the chosen period and list the 3 risks to handle first |
| Report (multiple projects) | Which of the chosen projects to handle first, and why |
| Audit log | Which issues had high-severity findings increase in the chosen period, and the likely causes |
| Detail view | Which obligations under PIPA, GDPR, CCPA and APPI relate to the detected types |

The question contains only the project key, issue key, file name, period, PII type names and counts,
never detected values (raw or masked). The button is hidden when Rovo is not enabled on the site.

## How it works

```text
attachment created ─┐                                  ┌─ issue property pii-scan-file-<id>
issue created/edited├─ Forge triggers ─▶ async queue ─▶├─ issue property pii-scan-text
comment added/edited│   (ignoreSelf)     (scan worker) ├─ issue property pii-scan (JQL index)
comment deleted ────┘                                  ├─ KVS entity audit-event
                                                       └─ optional notification comment
```

| Forge module | Purpose |
| --- | --- |
| `jira:globalPage` | Main page: Discovery (status, actions), Audit log and Report tabs |
| `jira:issuePanel` | Per-issue results and actions |
| `jira:adminPage` | Policy settings (Jira admins) |
| `jira:entityProperty` | Indexes `pii-scan` for JQL (`piiStatus`, `piiCount`, `piiHighCount`, `piiType`, `piiTextCount`, `piiTextStatus`) |
| `trigger` | `avi:jira:created:attachment`; `avi:jira:created:issue`, `updated:issue` (summary/description changes only), `commented:issue`, `deleted:comment` |
| `consumer` (queue `pii-scan-queue`) | Attachment scans, issue-text scans, project backfill, re-aggregation after settings change |
| `scheduledTrigger` | Daily audit-log retention sweep |
| `rovo:agent` + `action` × 3 | PII Scanner agent |
| Custom UI (`resource: main`) | One React bundle for all three screens |

Storage:

| Data | Where | Contents |
| --- | --- | --- |
| Per-file result | Issue property `pii-scan-file-<attachmentId>` | Status, counts by type and severity, error code, scan time |
| Issue-text result | Issue property `pii-scan-text` | Per source (summary, description, comments with findings): status and counts |
| Issue aggregate | Issue property `pii-scan` (JQL-indexed) | Worst status, totals, high-severity count, types |
| Re-upload history | Issue property `pii-scan-versions` | Counts by type for the last 3 versions of each file name |
| Exceptions | Issue property `pii-scan-exceptions` | Type, reason, who, when, count at the time |
| Settings, custom rules | Forge app storage | Scan targets, packs, disabled patterns, rules |
| Audit log | Forge KVS custom entity `audit-event` | Events with counts only, indexed by project and time |

Other details:

- Text is extracted per format (PDF, Office, HWP/HWPX, markup); Atlassian Document Format is
  converted to plain text keeping table rows on one line so context-word patterns still work.
- Loop prevention: triggers use `ignoreSelf`, and the code also skips self-generated events by
  author account (not by comment wording; the first-line marker `[PII detected]` or the older
  `[개인정보 탐지]` is only a fallback when the event lacks the account type).
  **Comments written by apps or bots (`accountType: app`) — this app or any other — are not
  scanned**, so another tool's notification cannot double-count the same data.
- Manual scans and deletions check the user's Jira permissions (`asUser`); automatic scans run
  as the app. Downloads and deletions also check the app's own rule (Jira admin, project admin or
  allowed group) on the server with `asUser` `mypermissions` and `myself?expand=groups`.

## Permissions

| Scope | Why |
| --- | --- |
| `read:jira-work` | Read issues, comments, attachments and issue properties; run JQL; receive issue, comment and attachment events |
| `write:jira-work` | Write scan results to issue properties, post notification comments, delete attachments on the user's request, create and remove demo issues on an admin's request |
| `read:jira-user` | Show actor names in the audit log and report (only account IDs are stored); read the user's groups and search groups in settings for the download and delete rule |
| `storage:app` | Store settings, custom rules and the audit log in Forge storage |

No egress: the app makes no calls outside Atlassian. Details: [SECURITY.md](SECURITY.md).

## Installation and quick test

### Before you start

- A Jira Cloud site where you are a Jira admin, such as `your-site.atlassian.net`.
- **Rovo enabled on the site** (Atlassian Administration → Rovo) to try the agent and the Ask Rovo buttons.
- **One Scrum or Kanban project** (a software project with the default issue types and **no required
  custom fields**). A new site may have no project, and you need one to attach sample files to.

### Install (judges and testers)

Install from the **production** installation link:
[Install PII Scanner for Jira (production)](https://developer.atlassian.com/console/install/0d50bb72-e632-49eb-a277-69b9aaf2b551?signature=AYABeEU8pPi2GAlV7F7DaGaYSCUAAAADAAdhd3Mta21zAEthcm46YXdzOmttczp1cy13ZXN0LTI6NzA5NTg3ODM1MjQzOmtleS83MDVlZDY3MC1mNTdjLTQxYjUtOWY5Yi1lM2YyZGNjMTQ2ZTcAuAECAQB4CxqLTo9l4lqXuFjNim1xJM%2Bp%2F3TVP9xHS2BrU5DRRucB2Be6q5%2F9%2Bs29wBy%2BkQCR7AAAAH4wfAYJKoZIhvcNAQcGoG8wbQIBADBoBgkqhkiG9w0BBwEwHgYJYIZIAWUDBAEuMBEEDFRdk%2F3LpVQLSXdt%2FwIBEIA78%2B31jIQCd8inlgtSBa8YnmlJYHxUbHV93oLiYPHQPfLjBunQ7i0yqoa3OjxXjeP6Ih6tWImzNwfp%2BrgAB2F3cy1rbXMAS2Fybjphd3M6a21zOmV1LXdlc3QtMTo3MDk1ODc4MzUyNDM6a2V5LzQ2MzBjZTZiLTAwYzMtNGRlMi04NzdiLTYyN2UyMDYwZTVjYwC4AQICAHi9bVMAkme4qVQX1fQHo6ePw3H40A7cGfz7yrmSfBWMXgH6JmsCaGUTgG24SEN%2BoYEeAAAAfjB8BgkqhkiG9w0BBwagbzBtAgEAMGgGCSqGSIb3DQEHATAeBglghkgBZQMEAS4wEQQMQsQ1%2FSWa1o%2FRWQnTAgEQgDt4GMqWkH2%2BB50r9crN4Ib21Iwx3fYyFBgycmAYBt8folCoxRP0u7ElqJvr%2B4xcryz7iiIk1h3nl7Q6PgAHYXdzLWttcwBLYXJuOmF3czprbXM6dXMtZWFzdC0xOjcwOTU4NzgzNTI0MzprZXkvNmMxMjBiYTAtNGNkNS00OTg1LWI4MmUtNDBhMDQ5NTJjYzU3ALgBAgIAeDYASx0XCjkny4iLV6vz%2BKtEGSGT6kdt0QRpkn6D%2FlVEAVGP0q0bvSYt7RWOBjmdnNwAAAB%2BMHwGCSqGSIb3DQEHBqBvMG0CAQAwaAYJKoZIhvcNAQcBMB4GCWCGSAFlAwQBLjARBAyCg17RGnPD%2Bq2IXhwCARCAO3OzaSdAioLLi1WCfFBtPBlqi03Ad%2Be2lw87St1iRZ9Mit%2BGXwXjIvBQRKkyotG8AQRnEa4oJc0fX8bXAgAAAAAMAAAQAAAAAAAAAAAAAAAAACQHeksPASjQvrSBfOZwW5P%2F%2F%2F%2F%2FAAAAAQAAAAAAAAAAAAAAAQAAADLQXgQBqoGtFYTUQSfwSeOprA6oEbj0KuETwvekrGPiMVswGG9uBUn6axtlgG1uqJPk3pwx%2BsY3%2FAsyc5RE29Kh0MM%3D&product=jira)

Use the production link. An install from the development environment shows developer-only screens
(a scan log panel, a build number and the demo data menu, [decisions 32 and 44](docs/decisions.md)).

### Build and deploy it yourself

Prerequisites: **Node.js 22.23.4 or later (or 24.22.1 or later)**, the
[Forge CLI](https://developer.atlassian.com/platform/forge/getting-started/) **16 or later**, installed globally
(`npm install -g @forge/cli@latest`) and logged in (`forge login`).

```bash
npm ci
(cd static/main && npm ci && npm run build)
forge deploy -e production
forge install -e production --site your-site.atlassian.net --product jira
```

For development use `-e development` instead (it shows the scan log panel, the build number and the
demo data menu).

`npm ci` installs exactly what the lock files pin. `static/main/.npmrc` sets `legacy-peer-deps=true`
because react-scripts 5 declares peer ranges (for example TypeScript ^3 || ^4) that conflict with
other dependencies; the lock file was resolved the same way, so no extra flag is needed.

### Try it

Fastest way to try it: attach one of the sample files in [samples/demo](samples/demo) (for example
`suspect-ko.xlsx` or `suspect-gdpr-ccpa-en.txt`, all fake values) to an issue in the project from
"Before you start". Then open **Apps → PII Scanner** and pick that project. Attachments are scanned
within a minute; issue-text results can take a few minutes. To see the whole flow without installing,
watch the [demo video](https://youtu.be/tk3Gto4zyZA).

Quick test by hand — use only fake sample values:

1. Create an issue and put this in the description (all values are synthetic test data):

   ```text
   Resident Registration Number: 900101-1234568
   Card: 4111-1111-1111-1111
   Contact: test@example.com
   ```

2. Wait for the event (up to a few minutes) or press **Scan** in the issue panel. The issue-text
   card shows 3 findings (2 high, 1 low).
3. Save the same text as a `.txt` file and attach it. The attachment is scanned automatically.
4. Try JQL `piiStatus = findings` and `piiTextCount > 0`.
5. Open **Apps → PII Scanner**, then the **Audit log** and **Report** tabs.
6. Ask the Rovo agent: `Summarize PII findings in project <KEY>`, or press **Ask Rovo** on the
   Report tab, the Audit log tab or a finding detail view.

More synthetic data for the GDPR pack is in [samples/gdpr-sample.txt](samples/gdpr-sample.txt).

Run unit tests with `npm test`.

## Known limitations

- **Jira's change history keeps old summary and description values.** Editing personal data out
  of an issue does not remove it from history, and the app cannot delete it.
- **No OCR**: text in images and scanned PDFs is not read (such files are flagged, not passed).
- Comment edit history, worklogs and custom fields are not scanned.
- Issue events can take up to about 3 minutes to arrive.
- **Comments with restricted visibility (limited to a group or project role) are not scanned
  automatically.** Forge does not send comment events for them by default (the app would need the
  `read:restricted-comment-event:jira` scope, which it does not request — see
  [Jira events: Comment events](https://developer.atlassian.com/platform/forge/events-reference/jira/)).
  They are counted only when the issue text is rescanned (manual, bulk or report rescan) and only if
  the app can read them.
- Results scanned before the detection settings changed (packs, pattern toggles, custom rules or
  engine version) are marked **Earlier settings**; they are not rescanned automatically. Use
  "Scan unscanned and earlier-settings items" in each project's compliance report. Results from
  before this feature are treated as scanned with the settings in place when it was first deployed.
- Context-word patterns can miss rows far below a table header in long tables.
- The main page lists up to 2,000 recently updated issues per project.
- Notification comments use one site-wide language (English or Korean, set by an admin), not
  each reader's language.
- `piiType` switched from Korean pattern names to pattern IDs in this version. Issues scanned
  earlier keep the old values until their result is rebuilt (any rescan, or changing scan targets
  in settings), so saved filters such as `piiType = "주민등록번호"` should be changed to
  `piiType = "kr-rrn"`.
- After an app update, Rovo may keep showing a cached agent name or icon in the chat header for a while.
- `get-exceptions` reads exceptions from issues that have attachments or issue-text findings, so an
  issue-text exception on an issue without attachments may be missing (the compliance report has the
  same limit).
- `check-text-for-pii` is logged in the audit log only when a project is known (input or page context).
- The 3-rule limit for custom rules is a fixed value for the hackathon build.
- Anyone who can edit an issue can also edit its issue properties through the REST API; the audit
  log covers changes made through the app.
- The download and delete rule covers PII Scanner screens only. People with Jira permission can still
  open or delete attachments from the Jira issue itself or the REST API; control that with the
  project's permission scheme. Downloads made outside the app are not in the app's audit log.

## Tech stack

- Atlassian Forge (Node.js 22 runtime), Custom UI, Forge triggers, Async Events queue,
  Forge KVS custom entities, Rovo agent, actions, skills and MCP tools (`rovo:agent`, `action`, `rovo:skill`, `rovo:mcp`)
- Backend: `@forge/api`, `@forge/resolver`, `@forge/events`, `@forge/kvs`; parsers `pdf-parse`,
  `mammoth`, `xlsx` (SheetJS 0.20.3 from the official SheetJS CDN, since npm stops at 0.18.5), and a built-in ZIP/HWP reader
- Frontend: React 18, AG Grid Community 33 (static CSS theme), i18next (English, Korean),
  `@forge/bridge`
- Tests: Node.js built-in test runner (`node:test`)

## License

[MIT](LICENSE) © 2026 PII Scanner for Jira contributors
