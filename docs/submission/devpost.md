# Devpost submission draft — PII Scanner for Jira

> Draft for Codegeist 2026. Fill every `<!-- OWNER: … -->` placeholder (search for `OWNER:`) and check against the official rules at
> <https://codegeist2026.devpost.com/rules> before submitting.
> Sources for the Atlassian Guard comparison are listed under [Notes for the owner](#notes-for-the-owner-not-for-devpost).

## Category and bonus prize

- **Category:** Apps for Business Teams
- **Bonus prize:** Best Agents (Rovo)
- **Who it is for:** privacy officers, legal and security teams who must know where personal data
  sits in Jira, reduce it, and show what they did about it — without the tool becoming a new copy of it.

## Tagline

Find personal data in Jira attachments and issue text — and prove you handled it. Runs on Atlassian, stores counts, never values.

## Elevator pitch

Scans Jira attachments (PDF, Office, HWP, ZIP) and issue text for personal data under Korean, EU or
US rules. Runs on Atlassian; stores counts, never the values.

<!-- 161 characters (200 or fewer). -->

## One-paragraph summary

PII Scanner for Jira finds personal data in Jira attachments (PDF, Office, HWP, ZIP and more) and in
issue summaries, descriptions and comments, checked against the Korean, EU or US rules you choose (with
an optional Japan pack). Attachments that contain personal data can be downloaded or deleted right from
the app, and the whole process is governed with an audit log, a compliance report and a Rovo agent. All
processing happens inside Atlassian — the app is **Runs on Atlassian** with no egress — and detected
values are never stored.

## Inspiration

Jira quietly becomes a store of personal data. Customer spreadsheets get attached to support
tickets, ID scans are uploaded "just this once", and phone numbers and national ID numbers are
pasted into descriptions and comments. Privacy laws such as PIPA (South Korea), GDPR (EU/UK) and
CCPA (US) expect teams to know where that data is, reduce it, and show what they did about it —
but in Jira nobody can see it until someone opens every file. The files that have been sitting there
for years are the hardest part.

We also noticed a trap: many scanning tools copy what they find into reports, comments, logs or a
vendor's cloud. A tool that hunts for personal data should not become one more place where personal
data piles up, or one more place it is sent to. That gave us two design rules from day one:

1. **Never store a detected value** — not raw, not masked. Counts and locations only.
2. **Never let data leave Atlassian** — no egress, no remote backend, nothing to trust but Forge.

## What it does

PII Scanner follows one governance loop inside Jira: **Policy → Status → Action → Exception → Audit →
Report.**

- **Policy** — Jira admins choose what to scan (comments, summary, description, attachments) and which
  rule packs apply: PIPA (South Korea, on by default), GDPR (EU/UK) and CCPA (US) on top of common
  patterns, plus an optional Japan (APPI) pack that is off by default. Single patterns can be turned
  off, up to three custom keyword/regex rules can be added, and notification comments are optional.
- **Status** — New attachments and issue text are scanned automatically, and existing attachments can be
  scanned in bulk, so years of old files are covered too. The main page's **Discovery** tab shows status cards and a table
  grouped by issue; the issue panel shows that issue's results. JQL fields (`piiStatus`, `piiCount`,
  `piiHighCount`, `piiTextCount`, `piiTextStatus`, `piiType`) make findings searchable and usable in
  filters and dashboards.
- **Action** — Rescan, bulk scan, **download** (straight from Jira with the user's own session) and
  **delete** single or selected files from the same screen, after a confirmation dialog. Deletion runs
  with the user's own Jira permissions, and download and delete are limited to Jira admins, project
  admins and groups an admin allows.
- **Re-upload comparison** — When someone uploads a "cleaned" file with the same name, the app compares
  counts by type with the previous version ("New version −2"), so you can tell whether the fix worked.
- **Exception** — Mark a file or issue text as a false positive or an accepted risk, with a reason. The
  reason itself is scanned and rejected if it contains personal data. If a later scan finds more items,
  the exception is lifted automatically.
- **Audit log** — Append-only events for scans, deletions, exceptions, settings changes and demo data,
  with counts and error codes only, 180-day retention, filters and CSV export.
- **Compliance report** — One page per project and period: the policy in force, current status, actions
  taken and every exception with its reason. Export as CSV or print to PDF. It is built on demand and
  never stored.
- **Rovo agent** — The *PII Scanner* agent summarizes a project, lists the riskiest files, scans an
  attachment on request, checks a draft text for personal data before it is posted, lists exceptions and
  summarizes audit activity — counts only. Its six actions are also published as tools (`rovo:mcp`) and
  skills that other agents can reuse.
  **Ask Rovo** buttons on the report, audit-log and file views open the agent with the right question
  already filled in.
- **Sample files** — The repository's `samples/demo` folder has synthetic files (Excel, CSV, PDF, Word,
  Hangul, PowerPoint, ZIP, a password-protected ZIP and look-alike files) to attach and see results
  within a minute. A one-click demo-data button exists only in the development environment, for
  development and recording the demo video.

Detection uses checksums (Luhn, mod-97, ISO 7064 and national ID checksums such as the Korean Resident
Registration Number and Alien Registration Number) and context words to keep false positives down. It
reads `txt`, `csv`, `json`, `xml`, `html`, `pdf`, `docx`, `xlsx`, `xls`, `pptx`, the Korean `hwp`/`hwpx`
formats and `zip` archives, up to 5 MB per file. Image-only PDFs and password-protected files are flagged
as "not scanned", never as clean. The UI is available in English and Korean.

### Runs on Atlassian, and nothing to leak

- **Runs on Atlassian.** The app is built entirely on Forge, declares no external fetch domains and no
  remotes, and keeps its data only in Jira and Forge hosted storage. The latest development build is
  shown as eligible for the Runs on Atlassian program in the developer console.
  <!-- OWNER: attach a screenshot of the developer console "Runs on Atlassian" eligibility status for the build you submit -->
- **Counts and locations, never values.** The app stores statuses and counts by type and severity, per
  file and per issue. Detected values — raw or masked — are never written to issue properties, comments,
  the audit log, the report, Rovo answers, Forge storage or logs. When a user opens *Details*, the file is
  rescanned on the spot and the masked values live only in that browser tab.
- **Honest about what is stored.** To be useful, the app does keep some data: **file names** (a file name
  can contain a person's name), Atlassian **account IDs** of people who scanned, deleted or set
  exceptions (display names are looked up when a page is viewed, not stored), and **exception reasons**
  (free text, rejected if the scanner finds personal data in it). [PRIVACY.md](../../PRIVACY.md) lists
  every key, what it holds, who can see it and how long it is kept.

<!-- IMAGE: docs/brand/data-flow.svg — "Scan, count, discard" data-flow picture. Place it here in the
Devpost gallery and as the first image in this section. -->

### How it complements Atlassian Guard

Atlassian Guard is Atlassian's own security product, and its sensitive data detection (part of Guard
Premium) covers a wide range of credentials, financial and identity data across Jira and Confluence.
PII Scanner is not a replacement; it fills specific gaps for teams that work under Korean, EU and US
privacy rules:

| | Atlassian Guard (public documentation) | PII Scanner for Jira |
| --- | --- | --- |
| Plan | Sensitive data detection is a Guard Premium feature | A Forge app for Jira |
| Attachments | Attachment content is scanned for new file uploads; compressed files are not scanned | Scans new attachments automatically **and existing attachments in bulk**; reads inside ZIP archives |
| File formats | Office, PDF, OpenDocument, text and more | Office, PDF, text and **Korean HWP / HWPX** |
| National ID numbers | US Social Security Numbers are named as an example of identity data | Korean Resident Registration and Alien Registration Numbers with checksum validation, EU national IDs, US SSN/ITIN, optional Japan pack |
| Rules | Organization-wide detections | **Per-regulation packs** (PIPA, GDPR, CCPA, optional APPI) and up to 3 custom rules |
| Evidence | Findings for admins | Exceptions with reasons, audit log and a per-project compliance report |

A team with Guard can keep using it for org-wide detection and policies, and add PII Scanner where it
needs Korean IDs and HWP files, a sweep of attachments that were uploaded before detection was turned
on, and project-level evidence for an auditor.

Demo video: <https://youtu.be/tk3Gto4zyZA>

## How we built it

- **Atlassian Forge** on the Node.js 22 runtime, with no egress and no remotes — the app qualifies for
  Runs on Atlassian.
- **Triggers** for attachment, issue and comment events feed an **Async Events queue**, where a
  worker downloads, extracts text, scans and writes results. The same queue runs bulk scans of existing
  data and re-aggregation after settings change.
- **Issue properties** hold per-file and per-issue-text results. An aggregate property is indexed
  with `jira:entityProperty`, so the counts work in JQL.
- **Forge KVS custom entities** store the audit log, indexed by project and time. A daily
  `scheduledTrigger` enforces retention.
- **Custom UI** in React 18 with AG Grid Community serves the global page, issue panel and admin
  page from one bundle, with i18next for English and Korean, under Forge's default CSP.
- Our own text extraction for **HWP/HWPX and ZIP**, plus `pdf-parse`, `mammoth` and `xlsx`, with size and
  structure limits against zip bombs and deeply nested archives.
- A **Rovo agent** (`rovo:agent`) with six actions, two `rovo:skill` playbooks, and a `rovo:mcp`
  module that exposes the actions as tools for other agents. It calls Jira as the user, applies the
  audit-log permission to reasons and audit counts, and validates every key, ID and date before it
  reaches JQL, a REST path or a storage query.
- **Security by design, written down:** [SECURITY.md](../../SECURITY.md) (scopes, server-side permission
  checks per action, input validation, CSP), [PRIVACY.md](../../PRIVACY.md) (what is read, stored,
  retained and deleted) and a [threat model](../threat-model.md) with 16 threats, their controls and what
  is left over.
- Pure-function modules (aggregation, exceptions, report, re-upload diff, audit events, demo data) covered
  by `node:test` unit tests, including tests that feed leaky inputs and check that no value survives.

## Challenges we ran into

- **The audit log was silently empty.** Forge KVS custom entities rejected our events: `null`
  values are refused even for undeclared fields, and the `integer` type is 32-bit, so a
  millisecond timestamp does not fit. Because audit writes were designed never to block a scan,
  the failures were invisible. We moved the time to a zero-padded string `ts` with new indexes,
  kept stored attributes to exactly the declared set (the rest goes into one JSON `payload`), and
  added a pre-write check plus tests that compare the stored shape with the manifest.
- **Custom UI CSP blocks runtime styles.** AG Grid's theming API injects `<style>` tags and
  `data:` fonts at runtime. It worked locally, but inside Jira the grid layout collapsed. We
  switched to static CSS themes, CSS variables and CSS-drawn checkboxes and sort arrows.
- **Showing details without storing values.** Users still need to see *what* was found. Instead
  of saving masked samples, the detail view rescans the file or issue text on demand and keeps the
  masked results only in browser memory.
- **Permissions on a shared resolver.** The main page, issue panel and admin page share one resolver, so
  hiding a button is not a control. Every resolver checks the caller's Jira permissions itself, and masked
  values are built only from content the current user can read.
- **Event loops and double counting.** Our own notification comments can trigger comment events.
  We filter at three levels (`ignoreSelf`, a self-generated check, and skipping app-authored
  comments). We later found that another app's PII alerts were being counted twice, so all
  comments from app/bot accounts are now excluded.
- **Concurrent uploads.** Several files on one issue are scanned in parallel. A single
  read-modify-write property lost results, so each file gets its own property and the aggregate
  is rebuilt and re-checked.
- **Making it testable without real data.** A privacy tool with no data to find looks empty. We built
  synthetic sample files for every format and pack, and a development-only demo-data button that creates
  issues, attachments and comments as the admin who pressed it and removes only what it created (label,
  summary prefix *and* a recorded ID must match). We kept that button out of production: an app that
  writes fake issues into a customer's site is a risk we did not want to ship.

## Accomplishments that we're proud of

- A complete governance loop — policy, status, action, exception, audit and compliance report — that
  never stores a detected value, not even masked, and never sends data outside Atlassian.
- Coverage where Jira teams in Korea had nothing: checksum-validated Korean national IDs and HWP/HWPX
  documents, alongside EU and US packs.
- Existing data, not just new data: bulk scans of attachments that were uploaded long before the app.
- Permission-faithful actions: deletes and exceptions follow the user's real Jira permissions,
  enforced on the server rather than only hidden in the UI.
- Least privilege for the riskiest actions: downloading and deleting files that contain personal data is
  limited to Jira admins, project admins and admin-chosen groups, on top of Jira permissions, checked on
  the server and recorded in the audit log even when refused.
- A Rovo agent that is useful for triage while being structurally unable to leak values — and
  whose tools other agents can reuse, for example to check a reply for personal data before
  posting it.
- Security and privacy documentation that matches the code line by line, including the limits.

## What we learned

- Forge storage entities have strict, partly undocumented constraints. It pays to validate the
  stored shape in code and in tests rather than trust "it saved without throwing".
- Custom UI should be tested under a strict CSP locally, because behavior in Jira can differ.
- "Store less" makes design harder (rescans, count-only diffs, exceptions that cannot compare
  values), but it removes whole classes of retention and deletion problems.
- Building for Runs on Atlassian from the start is far easier than removing egress later.
- Privacy features need honest limits. Jira's change history keeps old values, and we say so in
  the app and the agent instead of implying a clean-up we cannot do.

## What's next for PII Scanner for Jira

- Atlassian Marketplace listing.
- Atlassian's personal data reporting API for the account IDs we store (designed, not yet built).
- OCR for images and scanned PDFs, if it can be done within Forge without sending files outside
  Atlassian.
- An approval workflow for exceptions and deletions.
- More notification comment languages (English and Korean today), more country packs and pattern
  tuning based on feedback.

## How to test (for judges)

You need a Jira Cloud site where you are a Jira admin. All sample values are synthetic.

0. **Before you start** — make sure **Rovo is enabled on the site** (Atlassian Administration → Rovo); the
   agent and the Ask Rovo buttons need it. Then **create one Scrum or Kanban project** (a software
   project with the default issue types and **no required custom fields**). A new site may have no
   project, and you need one to attach the sample files to. To see the whole flow without installing,
   watch the [demo video](https://youtu.be/tk3Gto4zyZA).
1. **Install** — open the **production** installation link and install the app on your Jira site:
   [Install PII Scanner for Jira (production)](https://developer.atlassian.com/console/install/0d50bb72-e632-49eb-a277-69b9aaf2b551?signature=AYABeEU8pPi2GAlV7F7DaGaYSCUAAAADAAdhd3Mta21zAEthcm46YXdzOmttczp1cy13ZXN0LTI6NzA5NTg3ODM1MjQzOmtleS83MDVlZDY3MC1mNTdjLTQxYjUtOWY5Yi1lM2YyZGNjMTQ2ZTcAuAECAQB4CxqLTo9l4lqXuFjNim1xJM%2Bp%2F3TVP9xHS2BrU5DRRucB2Be6q5%2F9%2Bs29wBy%2BkQCR7AAAAH4wfAYJKoZIhvcNAQcGoG8wbQIBADBoBgkqhkiG9w0BBwEwHgYJYIZIAWUDBAEuMBEEDFRdk%2F3LpVQLSXdt%2FwIBEIA78%2B31jIQCd8inlgtSBa8YnmlJYHxUbHV93oLiYPHQPfLjBunQ7i0yqoa3OjxXjeP6Ih6tWImzNwfp%2BrgAB2F3cy1rbXMAS2Fybjphd3M6a21zOmV1LXdlc3QtMTo3MDk1ODc4MzUyNDM6a2V5LzQ2MzBjZTZiLTAwYzMtNGRlMi04NzdiLTYyN2UyMDYwZTVjYwC4AQICAHi9bVMAkme4qVQX1fQHo6ePw3H40A7cGfz7yrmSfBWMXgH6JmsCaGUTgG24SEN%2BoYEeAAAAfjB8BgkqhkiG9w0BBwagbzBtAgEAMGgGCSqGSIb3DQEHATAeBglghkgBZQMEAS4wEQQMQsQ1%2FSWa1o%2FRWQnTAgEQgDt4GMqWkH2%2BB50r9crN4Ib21Iwx3fYyFBgycmAYBt8folCoxRP0u7ElqJvr%2B4xcryz7iiIk1h3nl7Q6PgAHYXdzLWttcwBLYXJuOmF3czprbXM6dXMtZWFzdC0xOjcwOTU4NzgzNTI0MzprZXkvNmMxMjBiYTAtNGNkNS00OTg1LWI4MmUtNDBhMDQ5NTJjYzU3ALgBAgIAeDYASx0XCjkny4iLV6vz%2BKtEGSGT6kdt0QRpkn6D%2FlVEAVGP0q0bvSYt7RWOBjmdnNwAAAB%2BMHwGCSqGSIb3DQEHBqBvMG0CAQAwaAYJKoZIhvcNAQcBMB4GCWCGSAFlAwQBLjARBAyCg17RGnPD%2Bq2IXhwCARCAO3OzaSdAioLLi1WCfFBtPBlqi03Ad%2Be2lw87St1iRZ9Mit%2BGXwXjIvBQRKkyotG8AQRnEa4oJc0fX8bXAgAAAAAMAAAQAAAAAAAAAAAAAAAAACQHeksPASjQvrSBfOZwW5P%2F%2F%2F%2F%2FAAAAAQAAAAAAAAAAAAAAAQAAADLQXgQBqoGtFYTUQSfwSeOprA6oEbj0KuETwvekrGPiMVswGG9uBUn6axtlgG1uqJPk3pwx%2BsY3%2FAsyc5RE29Kh0MM%3D&product=jira)
   Use this production link. A development-environment install shows developer-only screens (a scan log
   panel and a build number).
2. **Settings** — go to **Jira settings → Apps → PII Scanner Settings**. All four scan targets are on and
   the PIPA pack is on by default; you can also turn on GDPR, CCPA or the optional Japan pack.
3. **Attach a sample file** — download a few files from the repository's
   [`samples/demo`](../../samples/demo) folder (for example `suspect-ko.xlsx`, `suspect-gdpr-ccpa-en.txt`
   and `false-positive-order-ko.txt`; all values are synthetic) and attach them to an issue in the project
   from step 0. Each upload is scanned automatically. (The **Demo data** button seen in the video exists
   only in the development environment.)
4. **See the results** — open **Apps → PII Scanner** and pick the project on the **Discovery** tab. Attachments are scanned within
   about a minute; issue text can take a few minutes. Then try:
   - Status cards and the grouped table; **Details** on a file shows masked values (not stored).
   - The issue panel on that issue, and JQL `piiStatus = findings` or `piiTextCount > 0`.
   - **Exception** on the look-alike file (`false-positive-order-ko.txt`), with a reason.
   - Upload a file with the same name again to see the re-upload comparison.
   - **Download** and **Delete** on a file.
   - The **Audit log** and **Report** tabs (export CSV or print to PDF).
   - Rovo Chat → *PII Scanner*: `Summarize PII findings in project <KEY>` or
     `Is there personal data in this text? "Card 4111-1111-1111-1111"`.
5. **Clean up** — delete the test issue or its attachments. Uninstalling the app removes its Forge storage; scan results stored as
   issue properties stay on remaining issues (see [PRIVACY.md](../../PRIVACY.md#retention-and-deletion)).

## Explanation (technical requirements)

PII Scanner for Jira is a Forge app for the **Apps for Business Teams** category, aimed at privacy
officers, legal and security teams. For **Best Agents (Rovo)** it includes the `rovo:agent` module
and reusable `rovo:skill` and `action` modules that other agents can invoke as tools:

- **`rovo:agent` `pii-scanner` ("PII Scanner")** — answers in the user's language,
  counts only. Uses the six actions below and the two skills.
- **`action` modules** (each a Forge function, counts only, never detected values):

  | Action | Verb | What other agents get |
  | --- | --- | --- |
  | `get-scan-summary` | GET | Project PII statistics: coverage, findings by type and severity, exceptions, issue-text findings |
  | `get-project-attachments` | GET | Riskiest attachments with status and counts |
  | `scan-attachment` | TRIGGER | Scan one attachment now; counts saved to the issue |
  | `check-text-for-pii` | GET | Whether a text contains personal data, counts by type and severity; the text is not stored; logged as counts with trigger "Rovo agent" |
  | `get-exceptions` | GET | False positives / accepted risks: target, type, who, when (reasons for project and Jira admins only) |
  | `get-audit-summary` | GET | Scans, findings, deletions, exceptions set / cleared for a period (project and Jira admins only) |

- **`rovo:mcp` `pii-scanner-tools`** — exposes all six actions as tools that custom agents built in
  Rovo Studio can add (and external MCP clients, if a site admin enables it).
- **`rovo:skill` modules** — `pii-safe-posting` (check text before posting, rewrite, check again;
  tool: `check-text-for-pii`) and `pii-compliance-review` (monthly review: summary, risky files,
  exceptions, audit activity). Instructions live in `skills/*/SKILL.md`.
- **Ask Rovo** entry points in the report, audit-log and file views.
- Every type is returned as a stable `patternId` plus an English name, so any agent can present it
  in its user's language.
- Permissions: Jira calls run as the invoking user (`asUser`); exception reasons and audit counts
  require project-admin or Jira-admin permission, like the audit log in the app. No new OAuth
  scopes were needed; no egress, so the app stays Runs on Atlassian.

## Source code

Public repository (MIT): <https://github.com/eabae/pii-scanner-for-jira>

## Built with

`atlassian-forge` · `forge-custom-ui` · `forge-kvs` · `forge-async-events` · `rovo` · `jira` ·
`javascript` · `node.js` · `react` · `ag-grid` · `i18next` · `pdf-parse` · `mammoth` · `xlsx`

## Submission checklist (owner)

- [ ] Team members and roles <!-- OWNER: team members and roles -->
- [x] Demo video link — <https://youtu.be/tk3Gto4zyZA> (4:02, English narration with subtitles, recorded on the production environment)
- [x] Screenshots in `docs/images/` (production, fake demo data): `main-page.png`, `admin-settings.png`,
      `evidence-report.png` (referenced from the README), plus `issue-panel.png` and `rovo-chat.png`
      (draft text check) for the gallery
- [ ] Runs on Atlassian eligibility screenshot from the developer console (owner)
- [x] Data-flow image in the gallery: [docs/images/data-flow.png](../images/data-flow.png) (from [docs/brand/data-flow.svg](../brand/data-flow.svg))
- [x] Repository / code link — <https://github.com/eabae/pii-scanner-for-jira> (public)
- [x] **Production** installation link — fill the placeholder in "How to test" (`forge deploy -e production`,
      then share the production link; never the development one)
- [ ] Re-check the Guard comparison against the links below on submission day
- [x] License — MIT ([LICENSE](../../LICENSE))
- [ ] Prize category / bonus prize selection, checked against the official rules — planned:
      Apps for Business Teams + Best Agents (Rovo)

---

## Notes for the owner (not for Devpost)

### Sources for the Atlassian Guard comparison (checked 2026-12-14)

- Sensitive data detection, content scanning and attachment scanning are listed under **Atlassian Guard
  Premium**:
  <https://support.atlassian.com/security-and-access-policies/docs/atlassian-guard-product-and-plan-availability/>,
  <https://support.atlassian.com/security-and-access-policies/docs/what-sensitive-data-is-detected/>
- Attachment content is scanned "only for new file uploads"; attachments over 5 MB, compressed or archived
  attachments, and images inside PDFs are not scanned; US Social Security Numbers are the identity example
  named; the full detection list is only in the product (Detections → Content scanning):
  <https://support.atlassian.com/security-and-access-policies/docs/what-sensitive-data-is-detected/>
- Supported attachment types (no HWP/HWPX, no ZIP):
  <https://support.atlassian.com/security-and-access-policies/docs/what-types-of-attachments-are-scanned/>
- At-rest content scan: covers "Confluence and Jira apps", capped at three scans every 90 days; the pages
  do not list attachments among what it covers:
  <https://support.atlassian.com/security-and-access-policies/docs/start-a-content-scan-of-your-data-at-rest/>,
  <https://support.atlassian.com/security-and-access-policies/docs/what-is-a-content-scan/>

### Claims left out because they could not be confirmed

- "Guard's at-rest scan does not cover attachments" — the docs neither include nor exclude attachments, so
  the table only says what the docs state (new uploads) and that we also scan existing files.
- "Guard does not detect Korean RRNs" — the public docs do not mention them, but the full detection list is
  only visible in the product. The table names only what Guard's docs show.
- Any user numbers, accuracy or false-positive rates — we have no measured figures.
- Guard's attachment-scanning release status (early access vs. generally available) — sources disagree.
