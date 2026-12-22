# Why Did It Move

A number on a Jira dashboard that explains its own shift. Pick a saved filter; the widget shows the count,
how far it moved since a past snapshot, and why — work item by work item: closed, moved to another space,
a field edited, created, reopened, aged out of a date window, or counted differently because someone
rewrote the filter itself. The reasons always add up to the shift. Next to the number: its written
definition and the person who owns it. The same answer is one question away in Rovo.

## Why
When a dashboard number drops, the first meeting is spent on "is this real?". Jira keeps no history of a
filter's JQL and does not record who edits a filter, so a quiet edit to a shared filter looks exactly like
work getting done. Why Did It Move keeps the history and does the arithmetic.

## How it works
- **Snapshots in Forge SQL.** Every hour (and whenever the widget is shown) the app runs each tracked
  filter as the app and stores the JQL and the set of work item IDs. Unchanged sets extend the previous
  row instead of adding a new one, so a quiet filter costs one row, not one per hour.
- **Two parts, no remainder.** Between a past snapshot and now, the shift splits into
  `|new JQL today| − |old JQL today|` (the filter was rewritten) and `|old JQL today| − |old JQL then|`
  (work items moved under the same rules). Every work item in a set difference gets exactly one reason
  from its changelog (bulk changelog API), so the reasons add up to the shift by construction; the widget
  prints the check (`−3 −2 +2 −2 = −5`). Issue IDs, not keys, so a work item moved to another space is
  still the same work item.
- **Clause diff** of the old and new JQL, and the time window in which the rewrite happened (between the
  last snapshot with the old JQL and the first with the new one).
- **Privacy by viewer.** Sets are read as the app so everyone sees the same history; keys and summaries are
  shown only for work items the viewer can see.
- **Who depends on the number.** Boards that use the filter and the teams linked to their projects
  (Teamwork Graph).

## Forge modules
| Module | What it does |
|---|---|
| `dashboards:widget` | the number, why it moved, the definition (new Jira dashboards) |
| `jira:dashboardGadget` | the same view on classic dashboards |
| `jira:adminPage` | the example story for an empty site (load / remove) and the list of tracked numbers |
| `scheduledTrigger` (hourly) | snapshots of every tracked filter |
| `trigger` (installed/upgraded) | Forge SQL schema migrations |
| `sql` | snapshots and definitions |
| `rovo:agent` + 3 `action`s | list tracked numbers, explain a shift, give a definition |
| `rovo:mcp` | the same three actions as tools for external AI clients through the Atlassian MCP server |

No Forge LLM, no Forge Containers, no external egress: the app is eligible for **Runs on Atlassian**.

## The example story
A judge's site has no history. Jira Settings (gear icon) → **Marketplace apps** → **Why Did It Move** in the
left sidebar → **Load the example story** makes a real week happen in a minute, through the Jira API: two sample projects, 42 open volunteer requests, a saved
filter with a written definition, a first snapshot, then 3 closed, 2 moved to the events project, 2 new
ones and the filter rewritten to leave out work items labelled `internal`, and a second snapshot: 42 → 37.
The app only ever writes to projects with the sample keys that carry its own project property; a project
with the same key that the app did not create is never touched. Every step can be repeated after a
timeout without doing its work twice. See [TESTING.md](TESTING.md).

## Owner privacy
Forge SQL stores owner account IDs, not copies of profile names. Widget, admin and Rovo views request
names with the viewer's Jira permissions. MCP tools still return results without names when no viewer
lookup is possible. See [PRIVACY.md](PRIVACY.md) for upgrade behavior.

## Development
Use Node.js 24 or newer for the local tests (built-in SQLite and module hooks).
```bash
npm install
npm test                      # node --test: the explanation core, the store, the example story on an in-memory Jira
forge deploy -e development   # then: forge install -e development --site <your-site> --product jira
```
Code map: `src/lib/explain.js` (the core), `src/lib/jql.js`, `src/lib/store.js` (Forge SQL + in-memory),
`src/lib/service.js`, `src/lib/sample.js`, `src/lib/jira.js`, `src/index.js` (resolvers, trigger, actions),
`src/frontend/` (UI Kit).

## License
MIT — see [LICENSE](LICENSE). Privacy — see [PRIVACY.md](PRIVACY.md).
