# Privacy

> 한국어: [docs/PRIVACY.ko.md](docs/PRIVACY.ko.md) · Security: [SECURITY.md](SECURITY.md)

This page lists what PII Scanner for Jira reads, what it stores, where, for how long, and what it never
stores. It describes the code in this repository; file references point to the implementation.

**The key rule: detected values are never stored** — neither the raw value nor a masked one
([decision 1](docs/decisions.md)). The app keeps statuses and counts by type and severity.

## Data flow

```mermaid
flowchart LR
  subgraph Jira["Jira Cloud (your site)"]
    A["Attachments"]
    T["Summary, description, comments"]
  end
  subgraph Forge["PII Scanner on Forge (Runs on Atlassian, no egress)"]
    X["Extract text<br/>(in memory)"]
    S["Detect PII<br/>checksums + context words"]
    C["Counts by type<br/>and severity"]
    V["Detected values<br/>raw + masked"]
  end
  P["Issue properties<br/>status + counts"]
  L["Audit log (Forge storage)<br/>counts, IDs, file names"]
  N["Optional comment<br/>types + counts"]
  D["Detail view<br/>masked values,<br/>browser memory only"]
  Z["Discarded<br/>when the function ends"]

  A --> X
  T --> X
  X --> S
  S --> C
  S --> V
  C --> P
  C --> L
  C --> N
  V -. "on request, to a user<br/>who can read the source" .-> D
  V --> Z
```

A picture of the same flow for slides: [docs/brand/data-flow.svg](docs/brand/data-flow.svg).

## What the app reads

| Data | When | How |
| --- | --- | --- |
| Attachment files (supported formats, up to 5 MB) | When an attachment is added (automatic) or a user scans it | Downloaded into function memory, text extracted, scanned, then dropped |
| Issue summary, description and comments (up to 1,000 comments) | When an issue is created, the summary or description changes, a comment is added, edited or deleted, or a user scans | Read into function memory, scanned, then dropped |
| Text sent to the Rovo action `check-text-for-pii` | When a user or agent asks | Scanned in memory, never stored |
| Account IDs and display names | Audit log, report and exception views | Display names are looked up when a page is viewed and not stored |

The app does not read worklogs, custom fields, change history or other Atlassian apps.

Comments whose visibility is restricted to a group or project role are not scanned automatically:
Forge does not deliver comment events for them unless an app requests
`read:restricted-comment-event:jira`, and this app does not
([Jira events: Comment events](https://developer.atlassian.com/platform/forge/events-reference/jira/)).
They are counted only when the issue text is rescanned and only if the app can read them.

## What the app stores

| Where | Key / entity | Contents | Personal data in it |
| --- | --- | --- | --- |
| Jira issue property | `pii-scan-file-<attachmentId>` ([src/scanService.js](src/scanService.js)) | Status, counts by pattern and severity, error / warning code, scan time, **file name**, re-upload change counts, detection settings fingerprint | File name (may itself contain a name) |
| Jira issue property | `pii-scan-text` ([src/issueText.js](src/issueText.js)) | Per source (summary, description, each comment with findings): status, counts, scan time, comment ID; detection settings fingerprint | None |
| Jira issue property | `pii-scan` (JQL index) | Worst status, totals, high-severity count, pattern IDs, per-file summaries as above, current exceptions | File names; exception owner **account ID** and reason |
| Jira issue property | `pii-scan-versions` ([src/reuploadDiff.js](src/reuploadDiff.js)) | For the last 3 files of each **file name**: attachment ID, counts by type, scan time | File names |
| Jira issue property | `pii-scan-exceptions` ([src/exceptions.js](src/exceptions.js)) | Exception type, **reason** (max 200 characters; rejected if the scanner finds personal data in it), owner **account ID**, time, count at that time | Account ID; the reason is free text |
| Jira issue property | `pii-scan-comment` ([src/commentAdf.js](src/commentAdf.js)) | ID and state (warning / resolved) of this app's issue-text comment, a hash of the counts shown in it | None |
| Jira comment (optional, admin setting) | — | "PII detected" notice: source or file name, types, counts and risk level | File name |
| Forge KVS custom entity | `audit-event` ([src/auditEvent.js](src/auditEvent.js)) | Time, project key, issue key / ID, attachment ID, **file name**, actor **account ID** (or `app/auto`), trigger, result, counts by type and severity, error code, exception type; settings changes (packs, patterns, targets, comment options, custom rule name / type / severity) | Account IDs, file names, custom rule names |
| Forge KVS | `settings` ([src/settings.js](src/settings.js)) | Packs, disabled patterns, scan targets, comment options, last change time | None |
| Forge KVS | `policy-baseline` ([src/policyState.js](src/policyState.js)) | Detection settings fingerprint when this feature was first used, and when | None |
| Forge KVS | `custom-rules` ([src/customRules.js](src/customRules.js)) | Rule name, type, **pattern**, severity, on/off, created time | A keyword rule can contain a name or other identifier an admin typed in. Patterns are shown only to Jira admins and never written to the audit log |
| Forge KVS | `demo-issues:<projectKey>` ([src/demoData.js](src/demoData.js)) | IDs and keys of demo issues the app created, and when | None |
| Browser local storage | — ([static/main/src/lastView.mjs](static/main/src/lastView.mjs)) | Last project key and tab on the main page | None |

### What the app never stores

- **Detected values, raw or masked**, anywhere: not in issue properties, comments, the audit log, the
  compliance report, Rovo responses, Forge storage or logs.
- The masked values in the detail view (for example `90****-*******`) are built by rescanning the file
  or text when the view is opened, returned in that response only, and kept in browser memory. Closing
  the view drops them. They are built only from content the current user can read.
- File contents, extracted text, issue text and text sent to `check-text-for-pii`.
- Display names or email addresses (only account IDs; names are looked up at view time).
- Custom rule patterns in the audit log (only rule name, type and severity).
- Exception reasons in the audit log.

## Who can see stored data

- Issue properties belong to the issue: the app shows them to users who can browse the issue, and
  anyone who can browse the issue can also read them through the Jira REST API. This includes file
  names, exception owners and exception reasons. The Rovo action `get-exceptions` returns reasons only
  to project admins and Jira admins.
- The audit log and compliance report: project admins and Jira admins who can browse the project. The
  settings-change log: Jira admins.
- **Ask Rovo** buttons put a question into the user's own Rovo chat. It contains the project key,
  issue key, file name, period, PII type names and counts, never detected values. Rovo keeps the
  conversation under Atlassian's Rovo data handling, not in the app.
- Function logs (Atlassian developer console, visible to the app's developers) contain issue / attachment
  IDs, project keys, file names, statuses, counts and error codes — never detected values.

## Retention and deletion

| Data | Retention |
| --- | --- |
| Audit events | 180 days by default (`AUDIT_RETENTION_DAYS`, 1–3,650), enforced by a per-event TTL and a daily purge |
| Issue properties | As long as the issue exists, rewritten on each scan. Deleting an attachment through the app removes its property; deleting an issue removes all of them |
| Exceptions | Until cleared by a user, lifted automatically when a later scan finds more items, or the attachment / issue is deleted |
| Settings, custom rules, demo record | Until changed or removed (removing demo data deletes the record) |
| Masked values in the detail view | Browser memory only, until the view is closed |

**When the app is uninstalled**, Forge hosted storage (settings, custom rules, audit log, demo record) is
soft-deleted and then removed after Atlassian's retention period. Atlassian's
[data lifecycle for Forge-hosted storage](https://developer.atlassian.com/platform/forge/storage-reference/hosted-storage-data-lifecycle/)
currently states a 28-day storage retention period after uninstall, with recovery requests possible within
21 days. Issue properties and notification comments are Jira data on your issues and **stay** after
uninstall; a Jira admin can remove them with the issue property REST API (keys starting with `pii-scan`)
and by deleting the comments.

## Data residency

- The app has no egress and no remotes. Everything it keeps is either in Jira (issue properties,
  comments) or in Forge hosted storage (KVS and a custom entity).
- Atlassian's [Forge data residency](https://developer.atlassian.com/platform/forge/data-residency/) page
  states that every persistent Forge hosted storage capability is data residency-enabled, and that an app
  storing all in-scope End-User Data exclusively in Forge hosted storage qualifies for `PINNED` status
  without extra configuration. Based on that, the app's data should follow your Jira site's location.
  We have not yet confirmed the `PINNED` status shown for a production installation.
- In-scope End-User Data for this app: file names, exception reasons, account IDs, custom rule
  patterns, issue / attachment IDs and keys. Out of scope: settings and counts.

## Personal data reporting

The app stores Atlassian **account IDs** (audit log actors, exception owners).
Atlassian's [user privacy guide for Forge apps](https://developer.atlassian.com/platform/forge/user-privacy-guidelines/)
says that apps storing personal data must periodically report the account IDs they store with the
personal data reporting API (scope `report:personal-data`, Forge `privacy.reportPersonalData`), and must
erase that data when Atlassian reports an account as closed.

**Current status: not implemented in this build.** What the work involves
([decision 26](docs/decisions.md)):

1. Add the `report:personal-data` scope. This is a scope change, so every site has to approve the
   upgrade (`forge install --upgrade`).
2. A weekly `scheduledTrigger` that collects account IDs from the audit log (scan the time index) and
   from exception records, and reports them in batches of 90.
3. For accounts reported as `closed`: replace the actor in their audit events and the owner in their
   exception records. Exception records live in issue properties spread across issues, so finding them
   needs either a new indexed property or a full scan of issues with PII Scanner results.
4. Tests, and a check on a real site with Atlassian's test account IDs.

Estimate: about 1.5–2 days. Until then, the audit log keeps actor IDs for at most the retention period
(180 days by default), and exception owner IDs stay until the exception is cleared or the issue is
deleted.

## Demo data

The admin "Create demo data" button creates sample issues filled with **synthetic** values only (for
example `900101-1234568`, `4111-1111-1111-1111`, `test@example.com`) from [`samples/demo`](samples/demo).
The issues are created in the name of the admin who presses the button, and the audit log records the
issue keys and the number of files, not the values.

## Contact

Questions about privacy or a request about data the app stores: open an issue in this repository
(do not include personal data), or see [SECURITY.md](SECURITY.md#reporting-a-vulnerability) for a private
channel.
