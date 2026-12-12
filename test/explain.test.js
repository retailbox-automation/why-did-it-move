import test from 'node:test';
import assert from 'node:assert/strict';
import { explainShift, reasonText, definitionText, summarySentence, rewriteWindow } from '../src/lib/explain.js';
import { diffJql, jqlFields, dependsOnTime, topLevelClauses } from '../src/lib/jql.js';

const T0 = '2026-12-07T09:00:00.000Z';
const T1 = '2026-12-12T09:00:00.000Z';
const OLD = 'project = VOL AND statusCategory != Done ORDER BY created DESC';
const NEW = 'project = VOL AND statusCategory != Done AND (labels is EMPTY OR labels not in (internal)) ORDER BY created DESC';

function items(from, to, prefix = 'VOL') {
  const out = [];
  for (let i = from; i <= to; i++) out.push({ id: String(10000 + i), key: `${prefix}-${i}` });
  return out;
}

function hist(at, ...items) {
  return { created: at, items };
}

// The sample story: 42 open requests on Monday; by Saturday 3 were closed, 2 moved to EVENTS,
// 2 new ones came in, and the filter was rewritten to drop issues labelled internal (2 of them).
function story() {
  const baseline = { takenAt: T0, jql: OLD, items: items(1, 42) };
  const oldNowItems = [...items(4, 5), ...items(8, 42), ...items(43, 44)]; // 1-3 closed, 6-7 moved, 43-44 new
  const internal = new Set(['10010', '10011']);
  const nowItems = oldNowItems.filter((i) => !internal.has(i.id));
  const info = new Map();
  for (const i of [...items(1, 3)]) info.set(i.id, { id: i.id, key: i.key, summary: `Request ${i.key}`, status: 'Done', statusCategory: 'done', projectKey: 'VOL', created: '2026-12-01T10:00:00.000Z' });
  info.set('10006', { id: '10006', key: 'EVENTS-1', summary: 'Gala table setup', status: 'To Do', statusCategory: 'new', projectKey: 'EVENTS', created: '2026-12-01T10:00:00.000Z' });
  info.set('10007', { id: '10007', key: 'EVENTS-2', summary: 'Gala coat check', status: 'To Do', statusCategory: 'new', projectKey: 'EVENTS', created: '2026-12-01T10:00:00.000Z' });
  for (const i of items(43, 44)) info.set(i.id, { id: i.id, key: i.key, summary: `New ${i.key}`, status: 'To Do', statusCategory: 'new', projectKey: 'VOL', created: '2026-12-10T10:00:00.000Z' });
  for (const id of internal) info.set(id, { id, key: `VOL-${Number(id) - 10000}`, summary: 'Internal', status: 'To Do', statusCategory: 'new', projectKey: 'VOL', created: '2026-12-01T10:00:00.000Z' });
  const histories = new Map([
    ['10001', [hist('2026-12-08T10:00:00.000Z', { field: 'status', fieldId: 'status', fromString: 'To Do', toString: 'Done' }, { field: 'resolution', fieldId: 'resolution', fromString: null, toString: 'Done' })]],
    ['10002', [hist('2026-12-09T10:00:00.000Z', { field: 'status', fieldId: 'status', fromString: 'In Progress', toString: 'Done' })]],
    ['10003', [hist('2026-12-06T10:00:00.000Z', { field: 'labels', fieldId: 'labels', fromString: '', toString: 'x' }), hist('2026-12-11T10:00:00.000Z', { field: 'status', fieldId: 'status', fromString: 'To Do', toString: 'Done' })]],
    ['10006', [hist('2026-12-10T08:00:00.000Z', { field: 'project', fieldId: 'project', fromString: 'Volunteers', toString: 'Events' }, { field: 'Key', fieldId: 'key', fromString: 'VOL-6', toString: 'EVENTS-1' })]],
    ['10007', [hist('2026-12-10T08:00:00.000Z', { field: 'Key', fieldId: 'key', fromString: 'VOL-7', toString: 'EVENTS-2' })]]
  ]);
  const snapshots = [
    { takenAt: T0, lastSeenAt: '2026-12-09T23:00:00.000Z', jql: OLD },
    { takenAt: '2026-12-10T00:00:00.000Z', lastSeenAt: T1, jql: NEW }
  ];
  return { baseline, now: { at: T1, jql: NEW, items: nowItems }, oldNow: { items: oldNowItems }, info, histories, snapshots };
}

test('the sample story: 42 → 37 and the reasons add up to −5', () => {
  const x = explainShift(story());
  assert.equal(x.from, 42);
  assert.equal(x.to, 37);
  assert.equal(x.delta, -5);
  assert.deepEqual(x.check, { sum: -5, delta: -5, ok: true });
  const byReason = Object.fromEntries(x.groups.map((g) => [`${g.reason}${g.project ? ':' + g.project : ''}`, g.sign * g.count]));
  assert.deepEqual(byReason, { closed: -3, 'moved-out:EVENTS': -2, created: 2 });
  assert.equal(x.definition.rewritten, true);
  assert.equal(x.definition.net, -2);
  assert.deepEqual(x.definition.clausesAdded, ['labels is EMPTY OR labels not in (internal)']);
  assert.deepEqual(x.definition.clausesRemoved, []);
  assert.deepEqual(x.definition.window, { after: '2026-12-09T23:00:00.000Z', before: '2026-12-10T00:00:00.000Z' });
  const moved = x.groups.find((g) => g.reason === 'moved-out');
  assert.deepEqual(moved.items.map((i) => i.detail), ['VOL-6 → EVENTS-1', 'VOL-7 → EVENTS-2']);
});

test('texts: one line per reason and the filter line', () => {
  const x = explainShift(story());
  assert.deepEqual(x.groups.map(reasonText), ['−3 closed', '−2 moved to EVENTS', '+2 created']);
  assert.equal(definitionText(x.definition), 'Filter rewritten (added "labels is EMPTY OR labels not in (internal)"): −2 no longer count');
  assert.match(summarySentence(x, { name: 'Open volunteer requests' }), /^Open volunteer requests went from 42 to 37 since 2026-12-07T09:00:00.000Z: −3 closed; −2 moved to EVENTS; \+2 created; Filter rewritten/);
});

test('a change before the baseline is not a reason (only the window counts)', () => {
  const s = story();
  // Issue 10003 had a labels edit before the baseline; it must still read as closed.
  const x = explainShift(s);
  const closed = x.groups.find((g) => g.reason === 'closed');
  assert.ok(closed.items.some((i) => i.id === '10003'));
});

test('same JQL: no definition part, everything is data', () => {
  const s = story();
  s.now = { at: T1, jql: OLD, items: s.oldNow.items };
  s.oldNow = null;
  const x = explainShift(s);
  assert.equal(x.definition.rewritten, false);
  assert.equal(x.delta, -3);
  assert.ok(x.check.ok);
});

test('JQL that differs only in spacing and keyword case is not a rewrite', () => {
  const s = story();
  s.now = { at: T1, jql: 'PROJECT = VOL and statusCategory  !=  Done order by created desc', items: s.oldNow.items };
  s.oldNow = null;
  const x = explainShift(s);
  assert.equal(x.definition.rewritten, false);
  assert.ok(x.check.ok);
});

test('issues the viewer cannot see are counted but not named', () => {
  const s = story();
  s.visible = new Set([...s.info.keys()].filter((id) => id !== '10006'));
  const x = explainShift(s);
  assert.ok(x.check.ok);
  const hidden = x.groups.find((g) => g.reason === 'hidden');
  assert.equal(hidden.count, 1);
  assert.deepEqual(hidden.items, [{ id: '10006', hidden: true }]);
  assert.equal(x.groups.find((g) => g.reason === 'moved-out').count, 1);
  assert.equal(reasonText(hidden), '−1 issue you cannot see');
});

test('deleted issue (the app cannot read it any more) is "gone"', () => {
  const s = story();
  s.info.delete('10002');
  const x = explainShift(s);
  assert.ok(x.check.ok);
  assert.equal(x.groups.find((g) => g.reason === 'gone').count, 1);
});

test('time-bound filter with no edits: aged out of the window', () => {
  const jql = 'project = VOL AND created >= -30d';
  const base = { takenAt: T0, jql, items: items(1, 5) };
  const now = { at: T1, jql, items: items(2, 5) };
  const info = new Map([['10001', { id: '10001', key: 'VOL-1', summary: 'old', status: 'To Do', statusCategory: 'new', projectKey: 'VOL', created: '2026-11-07T08:00:00.000Z' }]]);
  const x = explainShift({ baseline: base, now, info });
  assert.deepEqual(x.groups.map(reasonText), ["−1 aged out of the filter's date window"]);
  assert.ok(x.check.ok);
});

test('a field the filter reads beats a field it does not read', () => {
  const jql = 'project = VOL AND labels = urgent';
  const base = { takenAt: T0, jql, items: items(1, 2) };
  const now = { at: T1, jql, items: items(2, 2) };
  const info = new Map([['10001', { id: '10001', key: 'VOL-1', summary: 'a', status: 'To Do', statusCategory: 'new', projectKey: 'VOL', created: '2026-11-07T08:00:00.000Z' }]]);
  const histories = new Map([['10001', [
    hist('2026-12-08T10:00:00.000Z', { field: 'labels', fieldId: 'labels', fromString: 'urgent', toString: '' }),
    hist('2026-12-09T10:00:00.000Z', { field: 'assignee', fieldId: 'assignee', fromString: 'Ann', toString: 'Bo' })
  ]]]);
  const x = explainShift({ baseline: base, now, info, histories });
  assert.equal(x.groups[0].reason, 'field');
  assert.equal(x.groups[0].field, 'labels');
  assert.equal(x.groups[0].items[0].detail, 'urgent → —');
  assert.equal(x.groups[0].inferred, false);
});

test('reopened: status back from Done', () => {
  const jql = 'project = VOL AND statusCategory != Done';
  const base = { takenAt: T0, jql, items: items(1, 1) };
  const now = { at: T1, jql, items: items(1, 2) };
  const info = new Map([['10002', { id: '10002', key: 'VOL-2', summary: 'b', status: 'To Do', statusCategory: 'new', projectKey: 'VOL', created: '2026-11-07T08:00:00.000Z' }]]);
  const histories = new Map([['10002', [hist('2026-12-08T10:00:00.000Z', { field: 'status', fieldId: 'status', fromString: 'Done', toString: 'To Do' })]]]);
  const x = explainShift({ baseline: base, now, info, histories });
  assert.deepEqual(x.groups.map(reasonText), ['+1 reopened']);
});

test('moved in from another project uses the old key', () => {
  const jql = 'project = VOL';
  const base = { takenAt: T0, jql, items: items(1, 1) };
  const now = { at: T1, jql, items: [...items(1, 1), { id: '20001', key: 'VOL-9' }] };
  const info = new Map([['20001', { id: '20001', key: 'VOL-9', summary: 'c', status: 'To Do', statusCategory: 'new', projectKey: 'VOL', created: '2026-11-07T08:00:00.000Z' }]]);
  const histories = new Map([['20001', [hist('2026-12-08T10:00:00.000Z', { field: 'Key', fieldId: 'key', fromString: 'EVENTS-4', toString: 'VOL-9' })]]]);
  const x = explainShift({ baseline: base, now, info, histories });
  assert.deepEqual(x.groups.map(reasonText), ['+1 moved in from EVENTS']);
  assert.equal(x.groups[0].items[0].detail, 'EVENTS-4 → VOL-9');
});

test('rewritten filter without the old-JQL run is flagged as unmeasured, sum still holds', () => {
  const s = story();
  s.oldNow = null;
  const x = explainShift(s);
  assert.equal(x.definition.unmeasured, true);
  assert.ok(x.check.ok);
});

test('property: random sets and rewrites always add up', () => {
  let seed = 7;
  const rnd = () => ((seed = (seed * 1103515245 + 12345) % 2147483648) / 2147483648);
  for (let round = 0; round < 300; round++) {
    const pool = items(1, 60);
    const pick = () => pool.filter(() => rnd() < 0.6);
    const baseline = { takenAt: T0, jql: OLD, items: pick() };
    const rewritten = rnd() < 0.5;
    const oldNow = { items: pick() };
    const now = { at: T1, jql: rewritten ? NEW : OLD, items: rewritten ? pick() : oldNow.items };
    const info = new Map(pool.filter(() => rnd() < 0.8).map((i) => [i.id, { ...i, summary: 's', status: 'To Do', statusCategory: rnd() < 0.3 ? 'done' : 'new', projectKey: 'VOL', created: rnd() < 0.2 ? '2026-12-10T00:00:00.000Z' : '2026-11-01T00:00:00.000Z' }]));
    const visible = rnd() < 0.5 ? new Set(pool.filter(() => rnd() < 0.7).map((i) => i.id)) : null;
    const x = explainShift({ baseline, now, oldNow: rewritten ? oldNow : null, info, visible });
    assert.ok(x.check.ok, `round ${round}: ${JSON.stringify(x.check)}`);
    const counted = x.groups.reduce((s, g) => s + g.count, 0) + x.definition.removed.length + x.definition.added.length;
    assert.ok(counted >= Math.abs(x.delta));
  }
});

test('rewriteWindow: last old snapshot to first new one', () => {
  assert.deepEqual(rewriteWindow([{ takenAt: 'a', lastSeenAt: 'b', jql: 'x' }], 'x', 'now'), { after: 'b', before: 'now' });
  assert.equal(rewriteWindow([], 'x', 'now'), null);
});

test('jql helpers', () => {
  assert.deepEqual(topLevelClauses('project = "A AND B" AND (x = 1 OR y = 2) and z ~ "and" ORDER BY key'), ['project = "A AND B"', 'x = 1 OR y = 2', 'z ~ "and"']);
  assert.deepEqual(diffJql('a = 1 AND b = 2', 'B=2 and a = 1'), { same: false, removed: [], added: [] });
  assert.deepEqual(diffJql('a = 1 AND b = 2', 'a = 1 AND c = 3'), { same: false, removed: ['b = 2'], added: ['c = 3'] });
  assert.equal(diffJql('a = 1', 'A  =  1').same, true);
  assert.deepEqual(jqlFields('project = VOL AND statusCategory != Done AND labels not in (internal) AND cf[10020] is EMPTY').sort(), ['cf[10020]', 'labels', 'project', 'statuscategory']);
  assert.equal(dependsOnTime('created >= -30d'), true);
  assert.equal(dependsOnTime('created >= startOfWeek()'), true);
  assert.equal(dependsOnTime('summary ~ "-3d" AND project = VOL'), false);
  assert.equal(dependsOnTime('project = VOL'), false);
});
