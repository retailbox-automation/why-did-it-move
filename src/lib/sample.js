// The sample story for an empty site (a judge's demo site has no history): two clearly named
// sample projects, 42 open volunteer requests, a saved filter with a written definition, a
// baseline snapshot, then real edits made through the Jira API — 3 closed, 2 moved to the events
// project, 2 new requests, and the filter rewritten so issues labelled internal no longer count —
// and a second snapshot. Every number comes from Jira; only the time between steps is short.
//
// Safety: this code only ever writes to projects whose key is in SAMPLE_KEYS AND that carry our
// project property (set right after we create them). A project with the same key that is not
// ours is never touched; the run stops before any write.
import { takeSnapshot } from './service.js';

export const MARKER_PROPERTY = 'wdim-sample';
export const APP_ID = 'why-did-it-move';
export const VOL = { key: 'WDMVOL', name: 'Volunteer requests (sample)' };
export const EVT = { key: 'WDMEVT', name: 'Events (sample)' };
export const SAMPLE_KEYS = [VOL.key, EVT.key];
export const FILTER_NAME = 'Open volunteer requests (sample)';
export const BOARD_NAME = 'Volunteer desk (sample)';
export const METRIC_NAME = 'Open volunteer requests';
export const MARKER_TEXT = 'Sample data of the Why Did It Move app. Remove it on the app admin page (Apps → Why Did It Move).';
export const OLD_JQL = `project = ${VOL.key} AND statusCategory != Done ORDER BY created DESC`;
export const NEW_JQL = `project = ${VOL.key} AND statusCategory != Done AND (labels is EMPTY OR labels not in (internal)) ORDER BY created DESC`;
export const DEFINITION = 'Volunteer requests that came in through the website form and nobody has finished yet. Staff to-dos labelled internal are not requests and do not count.';

const TASKS = [
  'Sort food donations', 'Drive a neighbour to a clinic visit', 'Read with kids at the library', 'Pack winter coat bags',
  'Help at the Saturday market stall', 'Walk dogs at the shelter', 'Translate a flyer into Spanish', 'Paint the community room',
  'Deliver groceries to a senior', 'Answer the phone line', 'Set up chairs for the town hall', 'Tutor maths after school',
  'Fix bikes for the bike library', 'Plant bulbs in the park', 'Serve soup on Sunday'
];
const PLACES = ['north side', 'east side', 'downtown'];
export const BASE_COUNT = 42;
export const INTERNAL_COUNT = 2;
export const STORY = { close: 3, move: 2, add: 2 };
export const EXPECTED = { from: BASE_COUNT, to: BASE_COUNT - STORY.close - STORY.move + STORY.add - INTERNAL_COUNT };

export function sampleSummaries() {
  const out = [];
  for (let i = 0; out.length < BASE_COUNT; i++) out.push(`${TASKS[i % TASKS.length]} (${PLACES[Math.floor(i / TASKS.length) % PLACES.length]})`);
  return out;
}

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

export class SampleError extends Error {}

// Is `key` one of our sample projects? 'absent' | 'ours' | 'foreign'.
export async function projectState(jira, key) {
  if (!SAMPLE_KEYS.includes(key)) return 'foreign';
  let project;
  try {
    project = await jira.getProject(key);
  } catch (e) {
    if (e.status === 404) return 'absent';
    throw e;
  }
  const mark = await jira.getProjectProperty(project.key || key, MARKER_PROPERTY);
  return mark && mark.app === APP_ID ? 'ours' : 'foreign';
}

async function assertOurs(jira, key) {
  const st = await projectState(jira, key);
  if (st !== 'ours') throw new SampleError(`Project ${key} is not a Why Did It Move sample project (${st}); nothing was written to it.`);
}

function pickType(types) {
  const usable = (types || []).filter((t) => !t.subtask);
  return usable.find((t) => /^task$/i.test(t.name)) || usable[0] || null;
}

async function waitForCount(jira, jql, expected, { tries = 5, delayMs = 2000, wait = sleep } = {}) {
  let last = null;
  for (let i = 0; i < tries; i++) {
    last = await jira.searchAll(jql, { max: 500 });
    if (last.items.length === expected) return { ok: true, items: last.items, tries: i + 1 };
    await wait(delayMs);
  }
  return { ok: false, items: last ? last.items : [], tries };
}

export async function sampleStatus({ jira, store }) {
  const projects = {};
  for (const k of SAMPLE_KEYS) projects[k] = await projectState(jira, k);
  const metric = (await store.listMetrics()).find((m) => m.sample) || null;
  const snaps = metric ? await store.listSnapshots(metric.filterId) : [];
  const partial = Object.values(projects).some((s) => s === 'ours') || Boolean(metric);
  return { projects, filterId: metric ? metric.filterId : null, snapshots: snaps.length, partial, loaded: Object.values(projects).every((s) => s === 'ours') && Boolean(metric) && snaps.length >= 2 };
}

// Progress of the sample lives in the marker property of the volunteers project, which is
// strongly consistent (search is not), so every step can be repeated after a timeout without
// doing its work twice.
async function getMark(jira) {
  return (await jira.getProjectProperty(VOL.key, MARKER_PROPERTY)) || {};
}
async function setMark(jira, patch) {
  const cur = await getMark(jira);
  const next = { ...cur, ...patch, app: APP_ID };
  await jira.setProjectProperty(VOL.key, MARKER_PROPERTY, next);
  return next;
}

// Step 1: the two sample projects, each marked as ours right after it is created.
export async function stepProjects({ jira, accountId, now = new Date().toISOString() }) {
  const states = {};
  for (const k of SAMPLE_KEYS) states[k] = await projectState(jira, k);
  for (const k of SAMPLE_KEYS) {
    if (states[k] === 'foreign') return { ok: false, error: `This site already has a project with key ${k} that the app did not create. The sample was not loaded and nothing was written.` };
  }
  const created = {};
  for (const p of [VOL, EVT]) {
    if (states[p.key] === 'ours') continue;
    const r = await jira.createProject({
      key: p.key,
      name: p.name,
      projectTypeKey: 'business',
      projectTemplateKey: 'com.atlassian.jira-core-project-templates:jira-core-simplified-task-tracking',
      leadAccountId: accountId,
      assigneeType: 'UNASSIGNED',
      description: MARKER_TEXT
    });
    created[p.key] = String(r.id);
    try {
      await jira.setProjectProperty(p.key, MARKER_PROPERTY, { app: APP_ID, createdAt: now, createdBy: accountId });
    } catch (e) {
      // Without the mark the app would never touch the project again, so it would stay as an
      // orphan: delete what this very call created (and only that), then report the failure.
      for (const k of Object.keys(created)) {
        try {
          await jira.deleteProject(k);
        } catch (e2) {
          console.log('why-did-it-move: rollback of', k, 'failed', String(e2.message || e2).slice(0, 200));
        }
      }
      throw e;
    }
  }
  return { ok: true, step: 'projects', created: Object.keys(created) };
}

// Step 2: 42 requests (2 of them staff to-dos labelled internal), created once.
export async function stepIssues({ jira }) {
  await assertOurs(jira, VOL.key);
  const mark = await getMark(jira);
  if (mark.issues) return { ok: true, step: 'issues', skipped: true };
  const existing = await jira.searchAll(`project = ${VOL.key}`, { max: 200 });
  if (existing.items.length) return { ok: false, error: `The sample project already has ${existing.items.length} work items but no record of creating them; remove the example and load it again.` };
  const type = pickType(await jira.issueTypes(VOL.key));
  if (!type) throw new SampleError(`No issue type in ${VOL.key}.`);
  const updates = sampleSummaries().map((summary, i) => ({
    fields: { project: { key: VOL.key }, issuetype: { id: type.id }, summary, labels: i >= BASE_COUNT - INTERNAL_COUNT ? ['internal'] : ['website-form'] }
  }));
  // The internal ones read like staff to-dos, so the story makes sense.
  updates[BASE_COUNT - 2].fields.summary = 'Order printer toner for the office';
  updates[BASE_COUNT - 1].fields.summary = 'Renew the volunteer insurance policy';
  await jira.createIssues(updates);
  await setMark(jira, { issues: updates.length });
  return { ok: true, step: 'issues', created: updates.length };
}

// Step 3: the saved filter, the number's written definition, a board on the filter.
export async function stepFilter({ jira, store, accountId, now = new Date().toISOString() }) {
  await assertOurs(jira, VOL.key);
  let mark = await getMark(jira);
  let filterId = mark.filterId ? String(mark.filterId) : null;
  let filterOwnerId = null;
  if (!filterId) {
    const vol = await jira.getProject(VOL.key);
    const filter = await jira.createFilter({ name: FILTER_NAME, description: MARKER_TEXT, jql: OLD_JQL, sharePermissions: [{ type: 'project', project: { id: String(vol.id) } }] });
    filterId = String(filter.id);
    // Created as the current user. On a marker-only retry, wait for refresh instead of guessing.
    filterOwnerId = filter.owner?.accountId || accountId;
    mark = await setMark(jira, { filterId });
  }
  if (!(await store.getMetric(filterId))) {
    await store.saveMetric({ filterId, name: METRIC_NAME, jql: OLD_JQL, filterName: FILTER_NAME, filterOwnerId, definition: DEFINITION, definitionOwnerId: accountId, sample: true }, now);
  }
  let board = mark.boardId ? { id: mark.boardId } : null;
  if (!board) {
    try {
      // A business project cannot hold an agile board (Jira: "The project is not supported"), so the
      // board lives under the user who loads the sample; it still counts as a board on this filter.
      const b = await jira.createBoard({ name: BOARD_NAME, type: 'kanban', filterId: Number(filterId), location: { type: 'user' } });
      board = { id: b.id, name: b.name };
      await setMark(jira, { boardId: b.id });
    } catch (e) {
      board = { error: String(e.message || e).slice(0, 200) };
    }
  }
  return { ok: true, step: 'filter', filterId, board };
}

// Steps 1–3 in one go (tests and small sites).
export async function sampleSetup(args) {
  const p = await stepProjects(args);
  if (!p.ok) return p;
  const i = await stepIssues(args);
  if (!i.ok) return i;
  const f = await stepFilter(args);
  return { ok: f.ok, step: 'setup', filterId: f.filterId, issues: i.created || null, board: f.board };
}

// Step 4: wait until search sees all 42, then the baseline snapshot.
export async function sampleBaseline({ jira, store, now = new Date().toISOString(), wait }) {
  await assertOurs(jira, VOL.key);
  const metric = (await store.listMetrics()).find((m) => m.sample);
  if (!metric) return { ok: false, error: 'Load the sample first.' };
  const first = await store.earliestSnapshot(metric.filterId);
  if (first) return { ok: true, step: 'baseline', skipped: true, filterId: metric.filterId, count: first.count, at: first.takenAt };
  const seen = await waitForCount(jira, OLD_JQL, BASE_COUNT, { wait });
  if (!seen.ok) return { ok: false, retry: true, error: `Jira search shows ${seen.items.length} of ${BASE_COUNT} sample requests so far; trying again.` };
  const { row } = await takeSnapshot({ app: jira, store, filterId: metric.filterId, jql: OLD_JQL, now, source: 'sample' });
  return { ok: true, step: 'baseline', filterId: metric.filterId, count: row.count, at: row.takenAt };
}

async function openRequests(jira) {
  const open = await jira.searchJql(`project = ${VOL.key} AND statusCategory != Done AND labels = website-form ORDER BY created ASC`, { max: 100 });
  return open.filter((i) => i.projectKey === VOL.key && i.key.startsWith(`${VOL.key}-`));
}

// Step 5: close 3 requests (each one recorded as it is done).
export async function stepClose({ jira, store }) {
  for (const k of SAMPLE_KEYS) await assertOurs(jira, k);
  const metric = (await store.listMetrics()).find((m) => m.sample);
  if (!metric || !(await store.earliestSnapshot(metric.filterId))) return { ok: false, error: 'Take the baseline snapshot first.' };
  let mark = await getMark(jira);
  const closed = [...(mark.closed || [])];
  if (closed.length >= STORY.close) return { ok: true, step: 'close', skipped: true, closed };
  const candidates = (await openRequests(jira)).filter((i) => !closed.includes(i.key));
  for (const issue of candidates.slice(0, STORY.close - closed.length)) {
    const tr = (await jira.getTransitions(issue.key)).find((t) => t.to && t.to.statusCategory && t.to.statusCategory.key === 'done');
    if (!tr) throw new SampleError(`No transition to Done for ${issue.key}.`);
    await jira.transition(issue.key, tr.id);
    closed.push(issue.key);
    mark = await setMark(jira, { closed });
  }
  return { ok: closed.length >= STORY.close, step: 'close', closed, ...(closed.length < STORY.close ? { error: 'Not enough open requests to close.' } : {}) };
}

// Step 6: move 2 requests to the events project (Jira's bulk move runs as a background task).
export async function stepMove({ jira, wait = sleep }) {
  for (const k of SAMPLE_KEYS) await assertOurs(jira, k);
  let mark = await getMark(jira);
  if (mark.moved) return { ok: true, step: 'move', skipped: true, moved: mark.moved };
  let task = mark.moveTask || null;
  if (!task) {
    const closed = mark.closed || [];
    const movers = (await openRequests(jira)).filter((i) => !closed.includes(i.key)).slice(0, STORY.move).map((i) => i.key);
    if (movers.length < STORY.move) return { ok: false, error: 'Not enough open requests to move.' };
    const evt = await jira.getProject(EVT.key);
    const evtType = pickType(await jira.issueTypes(EVT.key));
    const r = await jira.bulkMove(String(evt.id), evtType.id, movers);
    task = { id: r && r.taskId, keys: movers };
    mark = await setMark(jira, { moveTask: task });
  }
  let status = null;
  for (let i = 0; i < 8; i++) {
    const p = await jira.bulkTask(task.id);
    status = p.status;
    if (p.status === 'COMPLETE' || p.progressPercent === 100) {
      await setMark(jira, { moved: task.keys });
      return { ok: true, step: 'move', moved: task.keys };
    }
    if (p.status === 'FAILED' || p.status === 'CANCELLED') return { ok: false, error: `Jira bulk move ${p.status.toLowerCase()}.` };
    await wait(1500);
  }
  return { ok: false, retry: true, error: `Jira is still moving the work items (${status}); trying again.` };
}

// Step 7: two new requests come in, and someone rewrites the filter to leave out internal ones.
export async function stepAddAndRewrite({ jira, store }) {
  for (const k of SAMPLE_KEYS) await assertOurs(jira, k);
  const metric = (await store.listMetrics()).find((m) => m.sample);
  if (!metric) return { ok: false, error: 'Load the sample first.' };
  let mark = await getMark(jira);
  const added = [...(mark.added || [])];
  const NEW = ['Help at the toy drive (east side)', 'Sort books for the school library (downtown)'];
  if (added.length < NEW.length) {
    const type = pickType(await jira.issueTypes(VOL.key));
    for (const summary of NEW.slice(added.length)) {
      const r = await jira.createIssue({ project: { key: VOL.key }, issuetype: { id: type.id }, summary, labels: ['website-form'] });
      added.push(r.key);
      mark = await setMark(jira, { added });
    }
  }
  const filter = await jira.getFilter(metric.filterId);
  if (filter.name !== FILTER_NAME || !String(filter.description || '').includes('Why Did It Move')) throw new SampleError('The sample filter does not carry our marker; it was not rewritten.');
  let rewritten = false;
  if (filter.jql !== NEW_JQL) {
    await jira.updateFilter(metric.filterId, { name: FILTER_NAME, description: MARKER_TEXT, jql: NEW_JQL });
    rewritten = true;
  }
  return { ok: true, step: 'add-rewrite', added, filterRewritten: rewritten };
}

// Steps 5–7 in one go (tests).
export async function sampleStory({ jira, store }) {
  const c = await stepClose({ jira, store });
  if (!c.ok) return c;
  const m = await stepMove({ jira, wait: async () => {} });
  if (!m.ok) return m;
  const a = await stepAddAndRewrite({ jira, store });
  return { ok: a.ok, step: 'story', closed: c.closed, moved: m.moved, added: a.added, filterRewritten: a.filterRewritten };
}

// Step 8: wait for search to catch up, then the second snapshot (37).
export async function sampleAfter({ jira, store, now = new Date().toISOString(), wait }) {
  await assertOurs(jira, VOL.key);
  const metric = (await store.listMetrics()).find((m) => m.sample);
  if (!metric) return { ok: false, error: 'Load the sample first.' };
  const seen = await waitForCount(jira, NEW_JQL, EXPECTED.to, { wait });
  if (!seen.ok) return { ok: false, retry: true, error: `Jira search shows ${seen.items.length}, expected ${EXPECTED.to}; trying again.` };
  await store.saveMetric({ filterId: metric.filterId, jql: NEW_JQL }, now);
  const { row } = await takeSnapshot({ app: jira, store, filterId: metric.filterId, jql: NEW_JQL, now, source: 'sample' });
  return { ok: true, step: 'after', count: row.count, at: row.takenAt };
}

// Remove everything the sample created — and nothing else.
export async function removeSample({ jira, store }) {
  const report = { projects: {}, filter: null, boards: [], metric: null, refused: [] };
  const metrics = (await store.listMetrics()).filter((m) => m.sample);
  for (const m of metrics) {
    let filter = null;
    try {
      filter = await jira.getFilter(m.filterId);
    } catch (e) {
      if (e.status !== 404 && e.status !== 400) throw e;
    }
    if (filter && filter.name === FILTER_NAME && String(filter.description || '').includes('Why Did It Move')) {
      try {
        for (const b of await jira.boardsForFilter(m.filterId)) {
          if (b.name === BOARD_NAME) {
            await jira.deleteBoard(b.id);
            report.boards.push(b.id);
          }
        }
      } catch (e) {
        report.boards.push({ error: String(e.message || e).slice(0, 200) });
      }
      await jira.deleteFilter(m.filterId);
      report.filter = m.filterId;
    } else if (filter) {
      report.refused.push(`filter ${m.filterId} (no sample marker)`);
    }
    await store.deleteMetric(m.filterId);
    report.metric = m.filterId;
  }
  for (const k of SAMPLE_KEYS) {
    const st = await projectState(jira, k);
    if (st === 'ours') {
      await jira.deleteProject(k);
      report.projects[k] = 'deleted';
    } else {
      report.projects[k] = st;
      if (st === 'foreign') report.refused.push(`project ${k} (not created by the app)`);
    }
  }
  return { ok: true, ...report };
}
