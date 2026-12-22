# WHY DID IT MOVE: HOW TO TEST

You need: a Jira Cloud test site where you are a Jira admin (the example story creates two projects). Rovo must be on for step 4; the dashboard view works without Rovo. The app calls no external service and no Forge LLM: nothing to configure, no billing.

## 1. INSTALL

1.1 Open the installation link from this submission (you will be asked to log in to Atlassian first), pick your site and Jira.

1.2 Accept the permissions: read and write Jira work items and filters (the example story creates and edits its own sample data), read users, manage projects and Jira configuration (the example story creates and later deletes its two sample projects), read and write boards (one sample board on the sample filter), and read-only Teamwork Graph access to projects and teams.

## 2. LOAD THE EXAMPLE STORY (eight steps)

A new site has no history, and the app explains a shift between two snapshots. The example makes a week of changes happen with real Jira work items.

2.1 Jira Settings (gear icon, top right) > Marketplace apps, then in the left sidebar under Apps choose "Why Did It Move" (if Jira shows "App management has moved to Administration", the sidebar links still work). Press "Load the example story". The warning lists exactly what will be written. Press "Yes, create the example".

2.2 Eight steps run and each one says Done: two projects, Volunteer requests (sample) (WDMVOL) and Events (sample) (WDMEVT); 42 open requests; the saved filter "Open volunteer requests (sample)" with its written definition; the first snapshot (42); then 3 requests are closed, 2 are moved to Events, 2 new ones come in and the filter is rewritten to leave out work items labelled "internal"; the second snapshot (37).

2.3 If a project with key WDMVOL or WDMEVT already exists on your site and was not created by the app, nothing is written. If a step runs out of time, press the button again: finished steps are skipped.

## 3. PUT THE NUMBER ON A DASHBOARD (two equal paths, same view)

Jira > Dashboards > View all dashboards > Create dashboard. Atlassian is rolling out new dashboards, so sites differ. If a window titled "Create a new dashboard" opens, use 3A. If a form asks for a name right away, your site makes classic dashboards: use 3B.

### 3A. New dashboard

- Choose the card "New dashboard". It opens in edit mode.
- Press "Add widget", search for "Why Did It Move", select it and press "Edit widget".
- In "Pick a filter" choose "Open volunteer requests (sample) · tracked" (tracked filters are listed first; the row also shows the owner's name). The definition and its owner load under it, and the preview shows 42 -> 37. Press Add, then Done at the top.
- If "Why Did It Move" is not in the widget list, press Create dashboard again, choose "Create a classic Jira Dashboard" at the bottom of that window and use 3B.

### 3B. Classic dashboard

- Give it a name and press Save. A classic dashboard shows "Add gadget", not "Add widget".
- Press "Add gadget", search for "Why Did It Move (classic dashboards)" and add it.
- In the gadget settings, pick "Open volunteer requests (sample) · tracked". The definition and its owner load under it. Press Save, then Done at the top of the dashboard.

What you should see: Open volunteer requests, sample data, 42 -> 37 and the reasons: -3 closed, -2 moved to Events (sample), +2 created, and "Filter rewritten (added "labels is EMPTY OR labels not in (internal)"): -2 no longer count". The last line adds them up: -3 -2 +2 -2 = -5, Reasons add up: 42 -> 37. On a new dashboard, scroll inside the widget to see that line. Press "Why?" to see the work item keys behind each reason (a moved one shows as WDMVOL-4 -> WDMEVT-1), the JQL that was added and the time window of the filter edit. Under it: the number's written definition and its owner.

If the widget or gadget shows "Did not move since ..." instead of 42 -> 37: open its settings, set "Explain the shift over" to "Since the first snapshot", save. The default period is "Last 7 days", so if the example was loaded more than a week earlier, that period starts after the changes.

## 4. ASK ROVO

4.1 Open Ask Rovo, click the agent name at the top, type "Why Did It Move" in Search agents (or use Browse agents).

4.2 Ask "Why did open volunteer requests drop?" You get the same shift and reasons in words, the time window of the filter rewrite, a plain note that Jira does not record who edits a filter (the agent names the filter owner instead), and the definition with its owner.

4.3 Ask "What does Open volunteer requests count?" You get the written definition, its owner and the JQL.

## 5. ATLASSIAN MCP (bonus: Best app with Atlassian MCP)

5.1 Atlassian Administration > open your site (not the organization view) > Connected apps > Why Did It Move > View app details > Tools ("Expose tools to MCP-compatible apps") > Enable tools > Enable.

5.2 Connect an MCP client (for example Claude or Cursor) to https://mcp.atlassian.com/forge/bbf22b05-d13c-4d63-99dc-2cf50e205c36 and accept the OAuth consent. Three tools appear: list-tracked-numbers, explain-number, get-number-definition.

5.3 Call explain-number with {"metric": "Open volunteer requests"}. You get the same 42 -> 37 with the reasons, work item keys, the filter rewrite and the definition. MCP answers only name work items the signed-in user can browse. Use a test project with no sensitive issues.

## 6. YOUR OWN NUMBERS

Add the widget or gadget with any saved filter you can see. The app takes a snapshot when the view is first shown and every hour after that; the explanation appears from the second snapshot on ("Snapshot now" under the widget takes one at once).

## 7. CLEAN UP

Jira Settings > Marketplace apps > (left sidebar) Why Did It Move > "Remove the example" > "Yes, remove it". It deletes the two sample projects (only if they carry the app's sample mark), the sample filter and board, and the app's snapshots of that filter. If you load the example again later, open the gadget or widget settings and pick the filter again.

## Developer checks (not needed for judging)

When Jira does not allow a viewer lookup, expect null owner fields in MCP tool results, not account IDs.
Check that all three tools still return the number or definition. In the widget and settings, a known
owner whose name is unavailable should not appear as an unowned definition. Reopen as an authorized
viewer to see the current Jira name. On an upgraded site, verify both legacy columns (`filter_owner`,
`definition_owner_name`) are null after initialization and the existing history remains available.
