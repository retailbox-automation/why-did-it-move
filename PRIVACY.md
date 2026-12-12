# Privacy — Why Did It Move

Why Did It Move is a Forge app that runs on Atlassian. It has no backend of its own, makes no calls outside
Atlassian (the manifest declares no external egress) and uses no LLM of its own; the Rovo agent runs inside
your site.

## What it reads
- The saved filters you put on a dashboard: their name, JQL and owner.
- The work items those filters return (ID and key), and, for work items that left or joined a filter, their
  summary, status, project, creation date and change history. Sets and histories are read as the app, so
  every viewer sees the same history; which work items a viewer may see by key and summary is decided as
  that viewer. Work items you cannot see are counted, never named.
- Boards that use a filter, and the teams linked to their projects in Teamwork Graph (as the signed-in user).

## What it stores (Forge SQL on your site)
- For each tracked filter: its name, its JQL as last read, the written definition of the number, the
  definition owner's Atlassian account ID and display name, an optional link.
- Snapshots: the filter's JQL and the list of work item IDs and keys it returned, with the time range in
  which that exact set was seen. A new row is written only when the set or the JQL differs.

## What it writes in Jira
Only the example story writes to Jira, and only after an admin confirms it: two sample projects, their work
items, one saved filter and one board, all marked as sample data; "Remove the example" deletes them.
Tracking your own filters never writes to Jira.

## Contact
Questions: open an issue in this repository.
