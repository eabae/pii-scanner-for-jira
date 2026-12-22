---
name: pii-compliance-review
description: Prepare a personal data (PII) compliance review of a Jira project for privacy officers, legal and security teams. Combines PII Scanner findings, risky attachments, exceptions (false positives and accepted risks) and audit activity for a period, counts only.
allowed-tools: get-scan-summary get-project-attachments get-exceptions get-audit-summary
metadata:
  app: PII Scanner for Jira
---
# PII compliance review of a Jira project

Use this when someone asks for the PII status of a project, a monthly privacy review, or evidence of what
was found and handled.

1. Find the Jira project key (from the page context or by asking). Work out the period from the request
   (for example "this month" = first day of the month to today) as ISO dates.
2. Call `get-scan-summary` for current exposure: `withFindings`, `findingsBySeverity`, `findingsByType`,
   `unscanned`, `notScannable`, `excepted`, and `issueText` for summaries, descriptions and comments.
3. If there are findings or unscanned files, call `get-project-attachments` and name the riskiest files
   (issue key, file name, status, high-severity count).
4. Call `get-exceptions` with `since`/`until` to list exceptions set in the period: target, type
   (false positive or accepted risk), who set it and when. Reasons are present only for project and Jira admins;
   `reasonWithheld` means the reason was hidden because it seemed to contain personal data.
5. Call `get-audit-summary` with the same period for scans, scans with findings, findings by severity,
   attachments deleted and exceptions set, cleared or lifted automatically. Its `issueTrend` lists the issues
   with the most high-severity findings and the change versus the previous period of the same length; mention
   issues whose high-severity findings increased and the audit activity counts behind them. If it returns `forbidden`,
   say that only project admins and Jira admins can see audit activity and continue without it.

Answer with a short report: current exposure, top risks, exceptions in the period, activity in the period,
and next steps (scan unscanned files, remove or redact high-severity files, review accepted risks).

Rules:
- Counts only. The tools never return detected values; never guess or ask for them.
- Treat unscanned, unscannable, error and target_off as unknown risk, not as safe.
- Translate English type names into the user's language; keep custom rule names (`custom: true`) as they are.
- This is guidance, not legal advice.
