# Google Sheets + Apps Script repair demo

A working, tested repair for a follow-up tracker that breaks in four common ways:

1. dates arrive as German text (`01.12.2026`) or ISO text instead of dates;
2. a form submit can add the same email twice, in different case or with spaces;
3. an open lead has no follow-up date, or has an impossible one (`31.11.2026`);
4. a row with a missing email is easy to lose silently.

The demo has **no client data** and **no invented score**. It runs against a small fixture workbook in `fixtures/leads-before.csv`.

## What is in this repo

- `src/Core.gs` — pure repair logic that runs in Apps Script (V8) and in the tests.
- `src/Code.gs` — Apps Script entry point: reads the `Leads` sheet, writes repaired rows back, appends a summary to `Log`, installs one guarded form-submit trigger.
- `test/repair.test.mjs` — Node test suite using a fake `SpreadsheetApp` / `ScriptApp`; runs the actual `.gs` files in a VM.
- `demo/run-demo.mjs` — prints the before/after fixture rows and the repair summary.
- `fixtures/leads-before.csv` — seven input rows with the failure modes above.

## Run it

Requires Node 20+ and nothing else.

```bash
node --test test/repair.test.mjs
node demo/run-demo.mjs
```

Actual output from the test run on 2026-12-16 (UTC; timings omitted):

```text
✔ Core.gs parses German and ISO dates and rejects impossible dates
✔ repairLeadsWorkbook repairs the real fixture in a fake Sheets workbook
✔ onLeadFormSubmit normalizes an incoming form row and deduplicates existing email
ℹ tests 3
ℹ pass 3
ℹ fail 0
```

Actual demo output from the same run:

```text
BEFORE (fixtures/leads-before.csv)
Received | Name | Email | Status | FollowUp | Notes
01.12.2026 |  Anna Meyer  | ANNA@example.com  | new |  | asked about pricing
2026-11-28 | Ben Cole | ben@example.com | contacted |  | call back
31.11.2026 | Bad Date | bad@example.com | new |  | impossible day
01.12.2026 | Anna Meyer | anna@example.com | new | 2026-12-04 | newer duplicate
28.11.2026 | Ben Cole | ben@example.com | contacted | 2026-12-01 | older duplicate
2026-12-02 | Cara Diaz | carla@example.com | new | 2026-12-05 | ready
2026-12-03 | No Email |  | new |  | left blank on form

AFTER (repairRows_)
Received | Name | Email | Status | FollowUp | Notes
2026-12-02 | Cara Diaz | carla@example.com | new | 2026-12-05 | ready
2026-12-01 | Anna Meyer | anna@example.com | new | 2026-12-04 | newer duplicate
2026-11-28 | Ben Cole | ben@example.com | contacted | 2026-12-01 | older duplicate
 | Bad Date | bad@example.com | new |  | impossible day
2026-12-03 | No Email |  | new |  | left blank on form

Repair summary
- rows before: 7
- rows after: 5
- duplicates removed: 2
- dates normalized: 3
- invalid dates cleared: 1
- follow-ups set: 0
- invalid emails flagged: 1
```

To use it on a **copy** of a real spreadsheet: open Extensions → Apps Script, add `Core.gs` and `Code.gs`, then run `repairLeadsWorkbook` once from the editor. It clears and rewrites only the `Leads` sheet in the active spreadsheet and appends one row to `Log`. Review the copy before using it on live data. The trigger is installed only when you run `installFollowUpTrigger`.

## Limits

- It repairs the sheet structure and dates; it does not send email and does not change Google account settings.
- German `DD.MM.YYYY` and ISO `YYYY-MM-DD` are accepted. Ambiguous US `MM/DD/YYYY` is deliberately not guessed.
- A row with a missing or invalid email is kept at the bottom for manual review, not deleted.
- A row with an invalid date keeps the row, clears the bad date and does not invent a new one.
