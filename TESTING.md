# Testing Why Did It Move (for judges)

About 5 minutes. You need to be a Jira admin of the site you install on (the example story creates two
projects). Rovo must be on for the site to try the agent; the dashboard widget works without Rovo. The
app uses no Forge LLM and no external service: nothing to configure, no billing.

## 1. Install
1. Open the installation link from the submission and pick your site and **Jira**.
2. Accept the permissions: read and write Jira work items and filters (the example story creates and
   edits its own sample data), read users, manage projects and Jira configuration (the example story
   creates and later deletes its two sample projects), read and write boards (one sample board on the
   sample filter), and read-only Teamwork Graph access to projects and teams.

## 2. Load the example story (one click, about a minute)
A new site has no history, and the app explains a shift between two snapshots. The example makes a real
week happen in a minute:
1. Jira **Settings → Apps → Why Did It Move**. Press **Load the example story**. Read the warning: it lists
   exactly what will be written. Press **Yes, create the example**.
2. Eight steps run and each one says **Done**: two projects, *Volunteer requests (sample)* (`WDMVOL`) and
   *Events (sample)* (`WDMEVT`); 42 open requests; the saved filter *Open volunteer requests (sample)* with
   its written definition; the first snapshot (42); then 3 requests are closed, 2 are moved to Events,
   2 new ones come in and the filter is rewritten to leave out work items labelled `internal`; the second
   snapshot (37).
3. If a project with key `WDMVOL` or `WDMEVT` already exists on your site and was not created by the app,
   nothing is written. If a step runs out of time, press the button again: finished steps are skipped.

## 3. The number explains itself
1. Open a dashboard (the new dashboards; on a site with only classic dashboards use the gadget **Why Did It
   Move (classic dashboards)** — same view). **Edit → Add widget → Why Did It Move → Edit widget**.
2. The filter list starts with the numbers the app already tracks: pick **Open volunteer requests
   (sample) · tracked**. The definition and its owner load under it. Press **Add**, then **Done**.
3. The widget shows **37**, **42 → 37**, and under **Why?**: −3 closed, −2 moved to Events (sample)
   (`WDMVOL-4 → WDMEVT-1`, …), +2 created, and *Filter rewritten (added "labels is EMPTY OR labels not in
   (internal)"): −2 no longer count*. The last line adds the reasons up: −3 −2 +2 −2 = −5.

## 4. Ask Rovo
1. **Ask Rovo**, switch the agent to **Why Did It Move** (Browse agents if it is not listed).
2. "Why did open volunteer requests drop?" — the same shift and reasons in words, the time window of the
   filter rewrite, a plain note that Jira does not record who edits a filter (the agent names the filter
   owner instead), the definition and its owner.
3. "What does Open volunteer requests count?" — the written definition, its owner and the JQL.

## 5. The same tools from an external AI client (Atlassian MCP)
1. Atlassian Administration → your site → **Connected apps** → Why Did It Move → **Details** → TOOLS →
   **Enable tools** ("Expose tools to MCP-compatible apps").
2. Connect an MCP client (Claude, Cursor and others) to `https://mcp.atlassian.com/forge/bbf22b05-d13c-4d63-99dc-2cf50e205c36`
   and accept the OAuth consent. Three tools appear: `list-tracked-numbers`, `explain-number`,
   `get-number-definition`.
3. Call `explain-number` with `{"metric": "Open volunteer requests"}`: the same 42 → 37 with reasons, work item keys,
   the filter rewrite and the definition. Work items the signed-in user cannot browse are counted, never named.

When Jira does not allow a viewer lookup, expect null owner fields in tool results, not account IDs.
Check that all three tools still return the number or definition. In the widget and settings, a known
owner whose name is unavailable should not appear as an unowned definition. Reopen as an authorized
viewer to see the current Jira name. On an upgraded site, verify both legacy columns (`filter_owner`,
`definition_owner_name`) are null after initialization and the existing history remains available.

## 6. Your own numbers
Add the widget with any saved filter you can see. The app takes a snapshot when the widget is first shown
and every hour after that; the explanation appears from the second snapshot on (**Snapshot now** takes one
at once). Work items you cannot see are counted but never named.

## 7. Clean up
Settings → Apps → Why Did It Move → **Remove the example**. It deletes the two sample projects (only if
they carry the app's sample mark), the sample filter and board, and the app's snapshots of that filter.
