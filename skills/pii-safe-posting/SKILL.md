---
name: pii-safe-posting
description: Check a draft Jira comment, issue description, Confluence page or chat reply for personal data (PII) before it is posted, using the PII Scanner rules a Jira admin enabled. Use it whenever an agent is about to write text that people will read, or when a user asks whether a text contains personal data.
allowed-tools: check-text-for-pii
metadata:
  app: PII Scanner for Jira
---
# Check text for personal data before posting

Use `check-text-for-pii` on the exact text you are about to post or that the user asks about.

1. Call `check-text-for-pii` with `text` set to the draft. Pass `projectKey` when you know the Jira project
   (for example from the issue being commented on), so the check is recorded as counts only in that
   project's PII Scanner audit log.
2. Read the result:
   - `containsPersonalData: false` (`status: clean`): the text can be posted. Say that no personal data was
     detected with the current PII Scanner settings; this is not a guarantee.
   - `containsPersonalData: true` (`status: findings`): do not post the text as is. Report `totalFindings`
     and `findingsByType` (type name and severity). Rewrite the draft to remove or generalise the personal
     data (for example "the customer's phone number" instead of the number), then check the new draft again.
3. Errors:
   - `text_too_long`: split the text into parts of up to 50,000 characters and check each part.
   - `project_not_found`: the user cannot browse that project; check again without `projectKey`.
   - `error`: say that the check could not be completed; do not treat the text as clean.

Rules:
- The result never contains the detected values. Never repeat, quote or guess the personal data in your answer.
- Type names come as an English name plus a `patternId`. Translate the name into the user's language
  (for example "Resident registration no. (KR)" is 주민등록번호 in Korean). Keep custom rule names (`custom: true`) as they are.
