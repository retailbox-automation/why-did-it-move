import test from 'node:test';
import assert from 'node:assert/strict';
import { fakeJira } from './fake-jira.js';
import { makeMemoryStore } from '../src/lib/store.js';
import { explainMetric, forAgent } from '../src/lib/service.js';
import { sampleSetup, sampleBaseline, sampleStory, sampleAfter, removeSample, sampleStatus, stepProjects, stepIssues, stepClose, stepMove, stepAddAndRewrite, EXPECTED, VOL, EVT, FILTER_NAME, MARKER_PROPERTY } from '../src/lib/sample.js';

function clockAt(start) {
  let t = Date.parse(start);
  return {
    now: () => new Date(t).toISOString(),
    tick: (ms = 60 * 1000) => {
      t += ms;
      return new Date(t).toISOString();
    }
  };
}
const noWait = async () => {};

async function runStory({ jira, store, c }) {
  const setup = await sampleSetup({ jira, store, accountId: 'acc-me', ownerName: 'Dana Reviewer', now: c.tick() });
  assert.equal(setup.ok, true, JSON.stringify(setup));
  const base = await sampleBaseline({ jira, store, now: c.tick(), wait: noWait });
  assert.equal(base.ok, true, JSON.stringify(base));
  c.tick();
  const story = await sampleStory({ jira, store });
  assert.equal(story.ok, true, JSON.stringify(story));
  const after = await sampleAfter({ jira, store, now: c.tick(), wait: noWait });
  assert.equal(after.ok, true, JSON.stringify(after));
  return { setup, base, story, after };
}

test('sample story end to end: 42 → 37, reasons add up, filter rewrite measured', async () => {
  const c = clockAt('2026-12-12T09:00:00.000Z');
  const jira = fakeJira({ clock: c.now });
  const store = makeMemoryStore();
  const { setup, base, after } = await runStory({ jira, store, c });
  assert.equal(setup.issues, 42);
  assert.equal(base.count, EXPECTED.from);
  assert.equal(after.count, EXPECTED.to);
  const r = await explainMetric({ app: jira, user: jira, store, filterId: setup.filterId, baseline: '7d', now: c.tick() });
  assert.equal(r.state, 'explained');
  assert.equal(r.shortHistory, true);
  const x = r.explanation;
  assert.equal(x.from, 42);
  assert.equal(x.to, 37);
  assert.deepEqual(x.check, { sum: -5, delta: -5, ok: true });
  assert.deepEqual(x.groups.map((g) => g.text), ['−3 closed', '−2 moved to Events (sample)', '+2 created']);
  assert.equal(x.definition.net, -2);
  assert.match(x.definition.text, /^Filter rewritten \(added "labels is EMPTY OR labels not in \(internal\)"\): −2 no longer count$/);
  assert.equal(r.boards.state, 'ok');
  assert.equal(r.definition.ownerName, 'Dana Reviewer');
  const agent = forAgent(r);
  assert.equal(agent.reasonsAddUp, true);
  assert.equal(agent.reasons.length, 3);
  assert.match(agent.sentence, /^Open volunteer requests went from 42 to 37/);
});

test('a project with a sample key that is not ours: nothing is written at all', async () => {
  const jira = fakeJira({ foreignProjects: [EVT.key] });
  const store = makeMemoryStore();
  const r = await sampleSetup({ jira, store, accountId: 'acc-me', ownerName: 'Dana' });
  assert.equal(r.ok, false);
  assert.match(r.error, /already has a project with key WDMEVT/);
  const writes = jira.calls.filter(([s]) => /create|set|update|delete|transition|bulk/i.test(s));
  assert.deepEqual(writes, []);
  assert.equal((await store.listMetrics()).length, 0);
});

test('story refuses to run when a sample project lost its marker', async () => {
  const c = clockAt('2026-12-12T09:00:00.000Z');
  const jira = fakeJira({ clock: c.now });
  const store = makeMemoryStore();
  await sampleSetup({ jira, store, accountId: 'acc-me', ownerName: 'Dana', now: c.tick() });
  await sampleBaseline({ jira, store, now: c.tick(), wait: noWait });
  delete jira.projects.get(VOL.key).props[MARKER_PROPERTY];
  const before = jira.calls.length;
  await assert.rejects(() => sampleStory({ jira, store }), /not a Why Did It Move sample project/);
  const writes = jira.calls.slice(before).filter(([s]) => /transition|bulk|create|update/i.test(s));
  assert.deepEqual(writes, []);
});

test('baseline waits for search and asks to retry instead of snapshotting a short set', async () => {
  const c = clockAt('2026-12-12T09:00:00.000Z');
  const jira = fakeJira({ clock: c.now, lagSearches: 100 });
  const store = makeMemoryStore();
  await sampleSetup({ jira, store, accountId: 'acc-me', ownerName: 'Dana', now: c.tick() });
  const r = await sampleBaseline({ jira, store, now: c.tick(), wait: noWait });
  assert.equal(r.ok, false);
  assert.equal(r.retry, true);
  const m = (await store.listMetrics())[0];
  assert.equal(await store.earliestSnapshot(m.filterId), null);
});

test('remove: deletes only what the sample created, then the sample can load again', async () => {
  const c = clockAt('2026-12-12T09:00:00.000Z');
  const jira = fakeJira({ clock: c.now, foreignProjects: ['OPS'] });
  const store = makeMemoryStore();
  const { setup } = await runStory({ jira, store, c });
  const outsider = jira.seed('OPS', 'Someone else\'s work');
  const otherFilter = await jira.createFilter({ name: 'My team filter', jql: 'project = OPS' });
  const r = await removeSample({ jira, store });
  assert.equal(r.ok, true);
  assert.deepEqual(r.projects, { [VOL.key]: 'deleted', [EVT.key]: 'deleted' });
  assert.equal(r.filter, setup.filterId);
  assert.equal(r.boards.length, 1);
  assert.deepEqual(r.refused, []);
  assert.ok(jira.projects.has('OPS'));
  assert.ok(jira.issues.has(outsider.id));
  assert.ok(jira.filters.has(otherFilter.id));
  assert.equal(jira.filters.has(setup.filterId), false);
  assert.equal((await store.listMetrics()).length, 0);
  assert.equal(store._snaps.length, 0);
  const st = await sampleStatus({ jira, store });
  assert.equal(st.loaded, false);
  const again = await sampleSetup({ jira, store, accountId: 'acc-me', ownerName: 'Dana', now: c.tick() });
  assert.equal(again.ok, true);
});

test('remove: a project that lost the marker and a filter without the marker are left alone', async () => {
  const c = clockAt('2026-12-12T09:00:00.000Z');
  const jira = fakeJira({ clock: c.now });
  const store = makeMemoryStore();
  const { setup } = await runStory({ jira, store, c });
  delete jira.projects.get(EVT.key).props[MARKER_PROPERTY];
  jira.filters.get(setup.filterId).description = 'taken over by a team';
  const r = await removeSample({ jira, store });
  assert.equal(r.projects[VOL.key], 'deleted');
  assert.equal(r.projects[EVT.key], 'foreign');
  assert.ok(jira.projects.has(EVT.key));
  assert.ok(jira.filters.has(setup.filterId));
  assert.deepEqual(r.refused.sort(), [`filter ${setup.filterId} (no sample marker)`, `project ${EVT.key} (not created by the app)`].sort());
  assert.equal(jira.filters.get(setup.filterId).name, FILTER_NAME);
});

test('setup twice: the second run is a no-op (every step is resumable), nothing is created twice', async () => {
  const jira = fakeJira();
  const store = makeMemoryStore();
  await sampleSetup({ jira, store, accountId: 'acc-me', ownerName: 'Dana' });
  const before = jira.calls.length;
  const r = await sampleSetup({ jira, store, accountId: 'acc-me', ownerName: 'Dana' });
  assert.equal(r.ok, true);
  assert.equal(jira.calls.slice(before).filter(([s]) => /create/i.test(s)).length, 0);
  assert.equal([...jira.issues.values()].length, 42);
});

test('a step cut off half way (timeout) continues where it stopped', async () => {
  const c = clockAt('2026-12-12T09:00:00.000Z');
  const jira = fakeJira({ clock: c.now });
  const store = makeMemoryStore();
  await sampleSetup({ jira, store, accountId: 'acc-me', ownerName: 'Dana', now: c.tick() });
  await sampleBaseline({ jira, store, now: c.tick(), wait: noWait });
  c.tick();
  // First close attempt dies after one transition.
  const realTransition = jira.transition;
  let n = 0;
  jira.transition = async (...a) => {
    if (++n === 2) throw new Error('Function timed out');
    return realTransition(...a);
  };
  await assert.rejects(() => stepClose({ jira, store }), /timed out/);
  jira.transition = realTransition;
  const r = await stepClose({ jira, store });
  assert.equal(r.ok, true);
  assert.equal(r.closed.length, 3);
  assert.equal([...jira.issues.values()].filter((i) => i.statusCategory === 'done').length, 3);
  const again = await stepClose({ jira, store });
  assert.equal(again.skipped, true);
  assert.equal([...jira.issues.values()].filter((i) => i.statusCategory === 'done').length, 3);
  // Move twice: the second call only reads the recorded result.
  const m1 = await stepMove({ jira, wait: noWait });
  const m2 = await stepMove({ jira, wait: noWait });
  assert.deepEqual(m1.moved, m2.moved);
  assert.equal([...jira.issues.values()].filter((i) => i.projectKey === EVT.key).length, 2);
  const a1 = await stepAddAndRewrite({ jira, store });
  const a2 = await stepAddAndRewrite({ jira, store });
  assert.deepEqual(a1.added, a2.added);
  assert.equal(a2.filterRewritten, false);
  const after = await sampleAfter({ jira, store, now: c.tick(), wait: noWait });
  assert.equal(after.count, EXPECTED.to);
});

test('issues step refuses to create a second batch when the project already has work items', async () => {
  const jira = fakeJira();
  const store = makeMemoryStore();
  await stepProjects({ jira, accountId: 'acc-me' });
  jira.seed(VOL.key, 'made by hand');
  const r = await stepIssues({ jira });
  assert.equal(r.ok, false);
  assert.match(r.error, /already has 1 work items/);
  assert.equal([...jira.issues.values()].length, 1);
});

test('marker cannot be written: the projects this call created are deleted again, nothing else', async () => {
  const jira = fakeJira({ foreignProjects: ['OPS'] });
  const store = makeMemoryStore();
  let n = 0;
  const real = jira.setProjectProperty;
  jira.setProjectProperty = async (...a) => {
    if (++n === 2) throw Object.assign(new Error('Authentication Required'), { name: 'NEEDS_AUTHENTICATION_ERR' });
    return real(...a);
  };
  await assert.rejects(() => sampleSetup({ jira, store, accountId: 'acc-me', ownerName: 'Dana' }), /Authentication Required/);
  assert.equal(jira.projects.has(VOL.key), false);
  assert.equal(jira.projects.has(EVT.key), false);
  assert.ok(jira.projects.has('OPS'));
  assert.equal((await store.listMetrics()).length, 0);
});
