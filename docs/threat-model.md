# Threat model

> See also [SECURITY.md](../SECURITY.md) and [PRIVACY.md](../PRIVACY.md).

What could go wrong when a Jira app looks for personal data, and what PII Scanner does about it.
"Residual" lists what is not covered.

## Assets

- Personal data inside attachments and issue text (the thing being protected).
- Scan results: which issues and files contain which types of personal data (a map of where sensitive
  data lives).
- Audit log, exceptions and their reasons, custom rule patterns.

## Actors

- A Jira user with access to some projects (may be curious or malicious).
- A project admin or Jira admin.
- Rovo and other agents calling the app's actions on a user's behalf (input comes from free text).
- Another app or bot that posts comments.

## Threats and controls

| # | Threat | Control | Residual |
| --- | --- | --- | --- |
| T1 | **The app becomes a new copy of the personal data** (values stored in results, logs, comments, reports) | Values are never stored, raw or masked (decision 1). Stored results hold counts only; audit events are built from an allow-list of fields; error messages are reduced to allow-listed codes before they are stored in file and issue-text results (issue properties) or the audit log, and before resolvers return them (`src/errorCodes.js`, decision 40); logs contain IDs and counts. Tests feed leaky inputs and assert no value survives (`tests/audit.test.js`, `tests/issueText.test.js`, `tests/errorCodes.test.js`). | File names are stored and can contain a name. |
| T2 | **Someone sees results for issues they cannot browse** | Lists and searches run as the user. Scan and detail resolvers check the user can browse the issue and that the attachment is on it. Rovo actions run as the user. Unused resolvers that read issue properties as the app were removed (decision 26). | Issue properties can be read through the REST API by anyone who can browse that issue (same audience as the issue). |
| T3 | **Masked values reach someone who cannot read the source** (for example a restricted comment) | Masked values are built only from text read as the current user; counts are built from the full text as the app, so restrictions cannot hide findings from stored counts. | — |
| T4 | **Notification comments leak values** | Comments show the source or file name, types and counts only (`formatComment`, `formatTextComment`). They are optional and off-able by a Jira admin. | The comment reveals that an issue contains, say, a national ID number, to everyone who can see the issue. |
| T5 | **Notification loops / double counting** (the app's comment triggers another scan; another bot quotes it) | Triggers use `ignoreSelf`; the code also skips self-generated events and every comment written by an app or bot account (decision 20). | — |
| T6 | **Injection through Rovo or the browser** (JQL injection, path traversal, storage query abuse) | Keys, IDs and dates are validated with strict patterns before use; REST paths use Forge `route`; allow-lists for enums. | — |
| T7 | **Exception reasons become a place to paste personal data** | Reason max 200 characters, scanned with every pack and custom rule before saving, rejected if anything is found; not written to the audit log; Rovo returns reasons only to admins and re-checks them. | A reason with personal data the scanner does not recognise (for example a plain name) can still be saved. |
| T8 | **Custom rules leak the identifiers they look for** (a keyword rule with a VIP's name) | Patterns are returned only to Jira admins and never written to the audit log. | Rule names are visible in the audit log. |
| T9 | **Privilege escalation through the shared resolver** (a non-admin calls an admin resolver directly) | Every admin resolver checks `ADMINISTER`; audit / report / backfill / demo check project admin or Jira admin on the server. | — |
| T10 | **Deleting the wrong data** (attachment delete, demo removal) | Attachment deletes run as the user, so Jira permissions apply, after checking the file belongs to the issue. Demo removal deletes only issues with the demo label, the `[PII Scanner demo]` summary prefix **and** an ID recorded when the app created it, after a confirmation dialog, and runs as the user. | — |
| T11 | **Malicious files** (zip bombs, deeply nested archives, huge files, parser bugs) | 5 MB per file, checked against Jira's attachment size **before** downloading (decision 38) and again on the bytes; ZIP limits (1,000 entries, 20 MB unpacked, one level of nesting, 100 files), inflate output capped, encrypted files not opened; parser exceptions are stored only as allow-listed codes (decision 40). SheetJS `xlsx` comes from the official SheetJS CDN tarball 0.20.3 (pinned with an integrity hash in `package-lock.json`), because the npm registry stops at 0.18.5, which has a prototype-pollution and a ReDoS advisory (GHSA-4r6h-8v6p-xvw6, GHSA-5pgg-2g8v-p4x9) (decision 42). | Parser libraries (`pdf-parse`, `mammoth`, `xlsx`) are third-party code running in the Forge sandbox (no egress, 25-second invocation limit). `npm audit` cannot see SheetJS updates outside the npm registry, so its CDN releases must be checked by hand. |
| T12 | **Data leaves Atlassian** | No egress or remotes in the manifest; no analytics. | — |
| T13 | **Tampering with results** (a user edits issue properties to hide findings) | The app rewrites properties on each scan; the audit log records scans made through the app. | Edits made directly through the REST API are not detected or logged by the app. |
| T14 | **Stale personal data from closed accounts** | Audit events expire after the retention period. | Personal data reporting is not implemented yet ([PRIVACY.md](../PRIVACY.md#personal-data-reporting)). |
| T15 | **Removing personal data from Jira does not remove it everywhere** | The app documents it: Jira change history keeps old summary / description values. | Out of the app's control. |
| T16 | **Mass exfiltration or deletion of sensitive files through the app** (any user with Jira attachment permission uses the app's findings list to find and bulk-download or delete the files that contain personal data) | Download (single and bulk) and delete in the app are limited to Jira admins, the project's admins and admin-chosen Jira groups (decision 43), checked on the server per request with `asUser` `mypermissions` and `myself?expand=groups` (fails closed). Deletes are refused per file with `action_not_allowed` before any Jira call; bulk downloads get no ZIP; single downloads open only after the server allows and records them. Refusals are in the audit log. Jira permissions still apply on top (the rule only narrows). Buttons are turned off for other users. | The rule covers PII Scanner screens only: a user with Jira permission can still open or delete an attachment from the Jira issue or the REST API (control: the project's permission scheme), and those downloads are not in the app's audit log. A single download URL, once allowed, is a plain Jira URL. |
