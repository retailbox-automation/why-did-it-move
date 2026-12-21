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
  optional link and the Atlassian account IDs of the filter owner and definition owner, when available.
  This includes the sample. The app does not copy profile display names into owner fields. User-written
  filter names, JQL, definitions and links are stored as supplied and may themselves contain personal data.
- Snapshots: the filter's JQL and the list of work item IDs and keys it returned, with the time range in
  which that exact set was seen. A new row is written only when the set or the JQL differs.

## How owner names are shown
The app asks Jira for names as the current viewer, not as the app. It reuses a result only within that
request. If Jira denies access or the viewer context is unavailable (for example, in an MCP tool call),
the name is omitted or shown as unavailable. Account IDs are not shown in place of names.
Admin and agent metric lists look up at most four distinct owners at a time and wait up to 1.2 seconds
in total for names. Pending lookups may finish later, but their results are discarded.

On upgrade, schema initialization automatically clears the two legacy owner-name fields without deleting
metrics or snapshots. Existing definition owner IDs are preserved. The next successful filter refresh
supplies the filter owner ID without rewriting the definition or its owner. The app never tries to
identify an account by its old name. A newly created sample uses the owner ID from Jira's creation
response or the account that created the filter. If setup resumes from a marker without an owner ID,
the ID stays empty until refresh.

## What it writes in Jira
Only the example story writes to Jira, and only after an admin confirms it: two sample projects, their work
items, one saved filter and one board, all marked as sample data; "Remove the example" deletes them.
Tracking your own filters never writes to Jira.

## Contact
Questions: open an issue in this repository.
