# Security

> 한국어: [docs/SECURITY.ko.md](docs/SECURITY.ko.md) · Privacy: [PRIVACY.md](PRIVACY.md) ·
> Threat model: [docs/threat-model.md](docs/threat-model.md)

PII Scanner for Jira is a tool that looks for personal data, so it is built so that it does not become
another place where personal data leaks or piles up. This page describes the controls that are in the
code today. Each item points to the file that implements it.

## Runs on Atlassian: no egress

- The app is a Forge app. All code runs on Atlassian's Forge platform, and all data the app keeps is in
  Forge hosted storage or in Jira itself (issue properties and comments).
- [`manifest.yml`](manifest.yml) declares **no** `permissions.external` (no fetch, image, script or
  frame domains) and **no** `remotes`. The app cannot call any server outside Atlassian, and the
  browser UI cannot load anything from outside the app bundle.
- No third-party analytics, telemetry or error reporting is included.

## Scopes

| Scope | Why the app needs it |
| --- | --- |
| `read:jira-work` | Read issues, comments, attachments and issue properties; run JQL; check the user's permissions (`/mypermissions`); receive issue, comment and attachment events |
| `write:jira-work` | Write scan results to issue properties, post the optional notification comment, delete attachments when a user asks, and create / delete demo issues when an admin asks |
| `read:jira-user` | Show display names for the account IDs in the audit log and report (names are looked up at view time and never stored); read the current user's groups (`/myself?expand=groups`) and let a Jira admin search groups (`/groups/picker`) for the download and delete rule |
| `storage:app` | Settings, custom rules, the audit log (Forge KVS custom entity) and the demo-issue record |

There is no admin-level scope and no scope for other Atlassian apps. The Rovo actions use the same
scopes.

## Who can do what (checked on the server)

The Custom UI resolver is shared by the main page, the issue panel and the admin page, so **every
resolver checks permissions itself**; hiding a button in the UI is never the only control.

| Action | Server check | Calls run as |
| --- | --- | --- |
| List attachments, issue text results | Jira search / issue read as the user (only issues they can browse) | `asUser` |
| Scan one file, detail view (masked values) | User can browse the issue **and** the attachment is on that issue; file name taken from Jira, not from the client | download `asUser`, result write `asApp` |
| Scan issue text, detail view | User can browse the issue; masked values only from text the user can read | read `asUser`, result write `asApp` |
| Scan all issue text in a project | Project admin or Jira admin | search `asUser` |
| Delete attachments | App rule first: Jira admin, admin of the issue's project, or member of an allowed group (decision 43); otherwise each file is refused with `action_not_allowed` **before** any Jira delete call. Then Jira's own delete-attachment permission (the delete call itself is made as the user) | `asUser` |
| Download attachments (single and bulk ZIP) | Same app rule (decision 43), plus the attachment must be on an issue the user can browse in that project. Bulk: `recordBulkDownload` refuses and the screen builds no ZIP. Single: `recordDownload` must allow and record before the screen opens the Jira URL. The file itself is fetched by the browser with the user's Jira session | `asUser` |
| Search groups for the download and delete rule | Jira admin (`ADMINISTER`) | `asUser` |
| Set / clear an exception | Delete-attachment permission (files) or edit-issue permission (issue text); admins always | `asUser` check, `asApp` write |
| Audit log, compliance report, Rovo audit summary | Browse project **and** (project admin **or** Jira admin) | `asUser` |
| Settings-change log, change settings and custom rules | Jira admin (`ADMINISTER`) | `asUser` check |
| Read custom rule patterns | Jira admin only (other callers get names without patterns) | — |
| Create / remove demo data | Browse project **and** (project admin or Jira admin) **and** create-issue / attachment / comment permission (or delete-issue permission) | `asUser` |
| Rovo actions | Jira calls run as the user who is chatting; exception reasons and audit summary follow the audit-log rule | `asUser` |

Implementation: [`src/index.js`](src/index.js) (resolvers), [`src/audit.js`](src/audit.js)
(`canViewAudit`), [`src/settings.js`](src/settings.js) (`isJiraAdmin`),
[`src/exceptions.js`](src/exceptions.js) (`canManageException`),
[`src/demoData.js`](src/demoData.js) (`demoPermissionProblem`), [`src/agent.js`](src/agent.js).

`asApp` is used only where there is no user (event triggers and the async queue), for writing the
app's own issue properties and notification comments, and for counting issue text the user may not see
in full (so a restricted comment cannot hide findings from the stored count). Masked values are only
ever built from content the current user can read.

## Input validation

Values from the browser and from Rovo (which come from free text a user typed) are validated before they
reach JQL, REST paths or storage queries:

- Project keys `^[A-Z][A-Z0-9_]{0,254}$`, issue keys `^[A-Z][A-Z0-9_]{0,254}-[1-9][0-9]*$`, numeric IDs
  `^[1-9][0-9]{0,18}$`, ISO dates — [`src/agentInput.js`](src/agentInput.js). JQL is only built from
  values that passed these checks; REST paths are built with Forge's `route` template, which encodes
  each value.
- Allow-lists for triggers, results, exception types, scan targets, country packs and pattern IDs;
  unknown values are dropped ([`src/auditEvent.js`](src/auditEvent.js), [`src/settings.js`](src/settings.js)).
- Exception reasons: required, max 200 characters, control characters removed, and **rejected if the
  scanner finds personal data in them** ([`src/exceptions.js`](src/exceptions.js)).
- Custom rules: max 3, name 50 characters, pattern 200 characters, regex must compile and must not match
  the empty string ([`src/customRules.js`](src/customRules.js)).
- Rovo `check-text-for-pii`: max 50,000 characters.
- File parsing has size and structure limits: 5 MB per file; ZIP archives at most 1,000 entries, 20 MB
  unpacked, one level of nesting, 100 files scanned; password-protected files are not opened.
- CSV exports escape cells that start with `=`, `+`, `-`, `@`, tab or carriage return (formula
  injection) — [`static/main/src/auditFormat.mjs`](static/main/src/auditFormat.mjs).

## Content Security Policy

- The UI is one static Custom UI bundle (`static/main/build`). It does not relax Forge's CSP: no
  `permissions.content` entries, no external scripts, styles or fonts.
- No runtime style injection: all styles are in static CSS files; the AG Grid theme is the static CSS
  theme, and its icon font is extracted to a file at build time instead of a `data:` URL
  ([decision 5](docs/decisions.md)).
- No `dangerouslySetInnerHTML` and no `eval`.

## Data handling controls

- **Detected values are never stored** — raw or masked — in issue properties, comments, the audit log,
  reports, Rovo responses or Forge storage ([decision 1](docs/decisions.md)). Masked values are produced
  on demand for the detail view and kept only in browser memory. See [PRIVACY.md](PRIVACY.md).
- Audit events are built from an allow-list of fields, store error **codes** (never exception
  messages), and store custom rule names without their patterns ([`src/auditEvent.js`](src/auditEvent.js)).
  File and issue-text results in issue properties also keep only allow-listed error codes
  ([`src/errorCodes.js`](src/errorCodes.js), decision 40).
- Rovo actions and MCP tools return keys, IDs, file names, statuses and counts — never issue summaries,
  descriptions, comments or file contents (decision 37, `tests/agentResponseText.test.js`).
- Function logs contain IDs, keys, file names, statuses and counts, never detected values or file
  contents.
- Notification comments contain types and counts only, for example
  `Description: Resident registration no. (KR) 1 (values are not shown)`.

## Audit log

Append-only Forge KVS custom entity `audit-event`, counts only, kept 180 days by default (TTL plus a
daily purge). It records scans (with trigger: manual, bulk, retry, detail, automatic, backfill, Rovo),
attachment deletions and downloads (including refusals with `action_not_allowed`), exceptions, settings
and custom-rule changes (including the allowed groups, as group IDs and names), and demo data creation / removal.
There is no code path that edits an event. Details: [README](README.md#5-audit-log),
[decision 13](docs/decisions.md).

## Known limitations

- Issue properties written by the app can be read and edited through the Jira REST API by anyone who can
  browse / edit the issue. The app's audit log covers changes made through the app only.
- Jira's change history keeps old summary and description values; the app cannot remove them.
- The download and delete rule (decision 43) applies to PII Scanner screens only. A user with Jira
  permission can still open or delete an attachment from the Jira issue or the REST API, and such
  downloads are not in the app's audit log. Control that with the project's permission scheme.
- The app stores Atlassian account IDs (audit log actors, exception owners) but does not yet call
  Atlassian's personal data reporting API. See [PRIVACY.md](PRIVACY.md#personal-data-reporting).

## Reporting a vulnerability

Please **do not** put exploit details or any real personal data in a public issue.

1. Open an issue in this repository titled `Security report` with no details, and ask for a private
   channel; or use the repository host's private vulnerability reporting if it is enabled.
2. We will reply with a private channel, confirm receipt within 5 business days, and agree a fix and
   disclosure timeline with you.

Use only synthetic test data (such as the files in [`samples/demo`](samples/demo)) when reproducing an
issue.
