# Scheduled-task prompts

The prompts of the three scheduled tasks (cloud routines) that run the planner. They are the *entry points*: each one points
the run at a rules document and at the planner server's tools, and the real behaviour lives in those rules and in the server.

These copies are **sanitized templates**. Anything personal (document and folder IDs, names, schools, classes, hobbies) has been
replaced by a `<PLACEHOLDER>`; fill them in for your own account. The two rules documents themselves (the daily planner rules and
the weekly review rules) are Google Docs and are not part of this repository.

| File | Task | When it runs | Model | Connectors |
|---|---|---|---|---|
| [daily.md](daily.md) | Builds today's plan | every morning | a fast model is enough | planner server, Google Drive |
| [weekly.md](weekly.md) | Reviews the data, writes standing orders, refreshes the capacity plan, proposes framework fixes | once a week, overnight | the strongest model | planner server, Google Drive, Google Docs |
| [make-framework.md](make-framework.md) | Rebuilds the month-ahead framework when a busy stretch hits | **by hand only** (no schedule) | the strongest model | planner server, Google Drive |

## Who owns what

| Thing | Written by | Read by |
|---|---|---|
| Today's plan (`set_daily_plan`, `set_day_info`) | daily | the phone app |
| Standing orders (`set_directives`) | weekly | daily, Make Framework |
| Capacity plan (`set_capacity`): minutes a day can hold, typical / under load / peak, plus stretch notes | weekly | Make Framework (and daily if it wants) |
| Framework (`set_commitments`, `defer_commitment`) | Make Framework rebuilds it; daily keeps it and applies the weekly's proposals | daily, weekly |
| Assignments (`set_homework`) and the application tracker (`set_colleges`) | the user | everyone |

## Placeholders

| Placeholder | Meaning |
|---|---|
| `<RULES_FOLDER_ID>` | Drive folder holding the daily planner rules document |
| `<ANALYZER_FOLDER_ID>` | Drive folder holding the weekly analyzer documents |
| `<WEEKLY_RULES_DOC_ID>` | the weekly review rules document |
| `<WEEKLY_REVIEW_DOC_ID>` | the weekly report document (newest report on top) |
| `<WEEKLY_LEDGER_DOC_ID>` | the weekly ledger document (one JSON line per week) |
| `<STATUS_FOLDER_ID>` | optional: folder with a side project's status files |
| `<LOCAL_TIME_ZONE>` | your IANA time zone, used by the cron expressions |

Never put the planner server's address, its token or any connector URL in a prompt file: those are secrets.
