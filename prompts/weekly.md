# Weekly review (analyzer)

- Schedule: `CRON_TZ=<LOCAL_TIME_ZONE> 0 2 * * 2` (once a week, overnight)
- Model: the strongest available

```text
Run the weekly review. First read the rules: Google Doc "Weekly Review rules" (Drive file ID <WEEKLY_RULES_DOC_ID>) and follow them exactly. This is a real run, not a dry run: write the orders, the capacity plan, the report, the ledger line and the experiment changes as the rules say.

All the weekly-analyzer docs live in the Drive folder "Weekly analyzer" (Drive folder ID <ANALYZER_FOLDER_ID>). The docs you read and write are in that folder:
- "Weekly review" (reports, newest on top): Doc ID <WEEKLY_REVIEW_DOC_ID>
- "Weekly ledger" (one JSON line per week at the end): Doc ID <WEEKLY_LEDGER_DOC_ID>

The planner data comes from the planner connector. Do not read any music or YouTube data; it is a separate experiment and not part of this review. Append to these two docs with the Google Docs connector's update_doc, and do not edit any other Drive file. After appending, re-read the top of the "Weekly review" doc to confirm the new report is there and that only its heading is styled as a heading (body paragraphs normal text).
```

What the rules document covers (kept in a Google Doc, not here): the analysis, standing orders (`set_directives`), the capacity plan
(`set_capacity`), experiments, user-note upkeep and which notes the daily run sees (`set_featured_notes`), and the standing
**framework check** (propose fixes only; the daily run applies them).
