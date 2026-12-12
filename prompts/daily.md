# Daily planner

- Schedule: `CRON_TZ=<LOCAL_TIME_ZONE> 30 7 * * *` (every morning)
- Model: a fast model is enough (the rules do the reasoning)

```text
Make today's plan. First read my planner rules (Google Drive folder ID <RULES_FOLDER_ID>, search by parent ID don't rely on file ID) and use them as your guide. They explain
how I think and what's at stake; use your own judgment and flag deviations.

Then read:
- My assignments and the note I left for you: the planner connector's get_homework tool. My applications: get_colleges. Read both in your first batch of reads.
- The weekly analyzer's output, in the Drive folder "Weekly analyzer" (ID <ANALYZER_FOLDER_ID>). Read both with the Drive connector's read_file_content:
  - "Weekly review" (Doc ID <WEEKLY_REVIEW_DOC_ID>): the newest report is at the top; read only that one.
  - "Weekly ledger" (Doc ID <WEEKLY_LEDGER_DOC_ID>): one JSON line per week; read the last 4 lines.
  Use them as context to size and place blocks. Standing orders still come only from get_directives and win over the report. Read-only; never write to them.
- (optional) The status of a side project: the newest file with a "Scheduler status" section in the folder <STATUS_FOLDER_ID>.

If nothing is due within a week and nothing is flagged (homework, application tracker, framework), the day is empty: follow the planner rules' "Empty days" paragraph, publish the smallest honest plan and stop. Never make work up.

Read-only: never write to any of the sources above, and don't share anything. The only exceptions are publishing the finished plan to the planner app with the planner connector's set_daily_plan and set_day_info, adding or changing a single task with add_task and update_task, and applying the weekly analyzer's framework-check proposals and keeping the month-ahead framework, the application tracker and notes about him with set_commitments, defer_commitment, set_colleges, set_user_notes and delete_user_note, as the planner rules describe. Habits, experiments, standing orders and the capacity plan belong to the separate weekly review: read the standing orders with get_directives and follow them, but never write habits, experiments, orders or capacity and never edit the Habits document.
```
