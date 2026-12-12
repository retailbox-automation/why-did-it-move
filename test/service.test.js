import test from 'node:test';
import assert from 'node:assert/strict';
import { fakeJira } from './fake-jira.js';
import { makeMemoryStore, makeSqlStore, fingerprint, encodeItems, decodeItems, toSqlTime, fromSqlTime, MIGRATIONS } from '../src/lib/store.js';
import { explainMetric, snapshotAll, forAgent } from '../src/lib/service.js';
import { JiraError } from '../src/lib/jira.js';

const iso = (s) => new Date(s).toISOString();

function setupFilter(jira, jql = 'project = OPS AND statusCategory != Done') {
  jira.projects.set('OPS', { id: '900', key: 'OPS', name: 'Operations', props: {} });
  return jira.createFilter({ name: 'Open ops work', jql });
}

test('first view: collecting; a later view with no moves: steady', async () => {
  let t = '2026-12-01T09:00:00.000Z';
  const jira = fakeJira({ clock: () => t });
  const store = makeMemoryStore();
  const f = await setupFilter(jira);
  jira.seed('OPS', 'a');
  const r1 = await explainMetric({ app: jira, store, filterId: f.id, now: t });
  assert.equal(r1.state, 'collecting');
  assert.equal(r1.count, 1);
  t = '2026-12-02T09:00:00.000Z';
  const r2 = await explainMetric({ app: jira, store, filterId: f.id, now: t });
  assert.equal(r2.state, 'steady');
  assert.equal(r2.steadySince, '2026-12-01T09:00:00.000Z');
  assert.equal(store._snaps.length, 1, 'an unchanged set is one row, not one row per view');
  assert.equal(store._snaps[0].lastSeenAt, '2026-12-02T09:00:00.000Z');
  assert.equal(forAgent(r2).state, 'steady');
});

test('7-day baseline picks the run current 7 days ago, and changes before it do not count', async () => {
  let t = '2026-12-01T09:00:00.000Z';
  const jira = fakeJira({ clock: () => t });
  const store = makeMemoryStore();
  const f = await setupFilter(jira);
  const a = jira.seed('OPS', 'a');
  const b = jira.seed('OPS', 'b');
  jira.seed('OPS', 'c');
  await explainMetric({ app: jira, store, filterId: f.id, now: t }); // run 1: a b c
  t = '2026-12-03T09:00:00.000Z';
  jira.close(a.id); // before the 7-day mark (12-05)
  await explainMetric({ app: jira, store, filterId: f.id, now: t }); // run 2: b c
  t = '2026-12-08T09:00:00.000Z';
  jira.close(b.id);
  t = '2026-12-12T09:00:00.000Z';
  const r = await explainMetric({ app: jira, store, filterId: f.id, now: t, baseline: '7d' });
  assert.equal(r.state, 'explained');
  assert.equal(r.explanation.from, 2);
  assert.equal(r.explanation.to, 1);
  assert.deepEqual(r.explanation.groups.map((g) => g.text), ['−1 closed']);
  assert.equal(r.explanation.groups[0].items[0].id, b.id);
  assert.equal(r.shortHistory, false);
});

test('viewer who cannot see an issue gets the count, not the key', async () => {
  let t = '2026-12-01T09:00:00.000Z';
  const app = fakeJira({ clock: () => t });
  const store = makeMemoryStore();
  const f = await setupFilter(app);
  const a = app.seed('OPS', 'secret');
  app.seed('OPS', 'b');
  await explainMetric({ app, store, filterId: f.id, now: t });
  t = '2026-12-02T09:00:00.000Z';
  app.close(a.id);
  const user = { ...app, issuesByIds: async (ids) => new Map([...(await app.issuesByIds(ids))].filter(([id]) => id !== a.id)) };
  const r = await explainMetric({ app, user, store, filterId: f.id, now: t });
  assert.deepEqual(r.explanation.groups.map((g) => g.text), ['−1 issue you cannot see']);
  assert.deepEqual(r.explanation.groups[0].items, [{ id: a.id, hidden: true }]);
  assert.equal(JSON.stringify(forAgent(r)).includes('secret'), false);
});

test('private filter: the app cannot read it, the viewer can', async () => {
  const t = '2026-12-01T09:00:00.000Z';
  const app = fakeJira({ clock: () => t });
  const store = makeMemoryStore();
  const f = await setupFilter(app);
  app.seed('OPS', 'a');
  const appView = { ...app, getFilter: async () => { throw new JiraError('filter', 404, 'not visible to the app'); } };
  const r = await explainMetric({ app: appView, user: app, store, filterId: f.id, now: t });
  assert.equal(r.filter.readAs, 'user');
  assert.equal(r.count, 1);
});

test('snapshotAll: written / unchanged / skipped are counted, nothing is silent', async () => {
  let t = '2026-12-01T09:00:00.000Z';
  const jira = fakeJira({ clock: () => t });
  const store = makeMemoryStore();
  const f = await setupFilter(jira);
  jira.seed('OPS', 'a');
  await store.saveMetric({ filterId: f.id, name: 'Open ops work' });
  await store.saveMetric({ filterId: '424242', name: 'Deleted filter' });
  const r1 = await snapshotAll({ app: jira, store, now: t });
  assert.deepEqual({ total: r1.total, written: r1.written, unchanged: r1.unchanged, skipped: r1.skipped, failed: r1.failed }, { total: 2, written: 1, unchanged: 0, skipped: 1, failed: 0 });
  assert.equal(r1.errors.length, 1);
  t = '2026-12-01T10:00:00.000Z';
  const r2 = await snapshotAll({ app: jira, store, now: t });
  assert.equal(r2.unchanged, 1);
});

test('filter rewritten while the old JQL no longer runs: unmeasured, still adds up', async () => {
  let t = '2026-12-01T09:00:00.000Z';
  const jira = fakeJira({ clock: () => t });
  const store = makeMemoryStore();
  const f = await setupFilter(jira);
  jira.seed('OPS', 'a', { labels: ['internal'] });
  jira.seed('OPS', 'b');
  await explainMetric({ app: jira, store, filterId: f.id, now: t });
  t = '2026-12-02T09:00:00.000Z';
  jira.filters.get(f.id).jql = 'project = OPS AND statusCategory != Done AND (labels is EMPTY OR labels not in (internal))';
  const real = jira.searchAll;
  const app = { ...jira, searchAll: async (jql, o) => (jql === 'project = OPS AND statusCategory != Done' && store._snaps.length > 1 ? Promise.reject(new JiraError('search', 400, 'field gone')) : real(jql, o)) };
  const r = await explainMetric({ app, store, filterId: f.id, now: t });
  assert.equal(r.explanation.definition.rewritten, true);
  assert.equal(r.explanation.definition.unmeasured, true);
  assert.match(r.explanation.definition.oldJqlError, /field gone/);
  assert.ok(r.explanation.check.ok);
});

test('memory store: a new run only when JQL or set differs', async () => {
  const s = makeMemoryStore();
  const items = [{ id: '1', key: 'A-1' }];
  const r1 = await s.recordSnapshot('5', { jql: 'x', items, at: '2026-12-01T00:00:00Z', source: 'hourly' });
  const r2 = await s.recordSnapshot('5', { jql: 'x', items, at: '2026-12-01T01:00:00Z', source: 'hourly' });
  const r3 = await s.recordSnapshot('5', { jql: 'y', items, at: '2026-12-01T02:00:00Z', source: 'hourly' });
  assert.deepEqual([r1.written, r2.written, r3.written], [true, false, true]);
  assert.equal((await s.snapshotAt('5', '2026-12-01T01:30:00Z')).lastSeenAt, iso('2026-12-01T01:00:00Z'));
  assert.equal((await s.listSnapshots('5')).length, 2);
});

test('store helpers: items and times round-trip', () => {
  const items = [{ id: '10001', key: 'VOL-1' }, { id: '10002', key: 'EVT-3' }];
  assert.deepEqual(decodeItems(encodeItems(items)), items);
  assert.equal(fingerprint('a', items), fingerprint('a', [...items].reverse()));
  assert.notEqual(fingerprint('a', items), fingerprint('b', items));
  assert.equal(toSqlTime('2026-12-12T09:00:00.000Z'), '2026-12-12 09:00:00.000');
  assert.equal(fromSqlTime('2026-12-12 09:00:00.000'), '2026-12-12T09:00:00.000Z');
  assert.equal(fromSqlTime('2026-12-12T09:00:00.000Z'), '2026-12-12T09:00:00.000Z');
  assert.ok(MIGRATIONS.every(([name, ddl]) => /^v\d{3}_/.test(name) && /IF NOT EXISTS/.test(ddl)));
});

test('sql store: parameterised queries and the run logic over a fake driver', async () => {
  const tables = { wdim_metric: [], wdim_snapshot: [] };
  const seen = [];
  const sql = {
    prepare(q) {
      let params = [];
      return {
        bindParams(...p) {
          params = p;
          return this;
        },
        async execute() {
          seen.push([q.replace(/\s+/g, ' ').trim(), params]);
          const qq = q.replace(/\s+/g, ' ').trim();
          if (qq.startsWith('SELECT * FROM wdim_metric WHERE filter_id = ?')) return { rows: tables.wdim_metric.filter((r) => r.filter_id === params[0]) };
          if (qq.startsWith('INSERT INTO wdim_metric')) {
            const [filter_id, name, jql, filter_name, filter_owner, definition, oid, oname, link, sample, created_at, updated_at] = params;
            tables.wdim_metric.push({ filter_id, name, jql, filter_name, filter_owner, definition, definition_owner_id: oid, definition_owner_name: oname, definition_link: link, sample, created_at, updated_at });
            return { rows: { affectedRows: 1 } };
          }
          if (qq.startsWith('SELECT * FROM wdim_snapshot WHERE filter_id = ? ORDER BY taken_at DESC')) {
            const r = tables.wdim_snapshot.filter((x) => x.filter_id === params[0]).sort((a, b) => (a.taken_at < b.taken_at ? 1 : -1));
            return { rows: r.slice(0, 1) };
          }
          if (qq.startsWith('INSERT INTO wdim_snapshot')) {
            const [id, filter_id, taken_at, last_seen_at, jql, item_count, items, fp, source] = params;
            tables.wdim_snapshot.push({ id, filter_id, taken_at, last_seen_at, jql, item_count, items, fingerprint: fp, source });
            return { rows: { affectedRows: 1 } };
          }
          if (qq.startsWith('UPDATE wdim_snapshot SET last_seen_at')) {
            tables.wdim_snapshot.find((x) => x.id === params[1]).last_seen_at = params[0];
            return { rows: { affectedRows: 1 } };
          }
          throw new Error(`unexpected query ${qq}`);
        }
      };
    }
  };
  const s = makeSqlStore(sql);
  const m = await s.saveMetric({ filterId: '77', name: 'Open bugs', jql: 'type = Bug', sample: false }, '2026-12-12T09:00:00.000Z');
  assert.equal(m.name, 'Open bugs');
  assert.equal(m.createdAt, '2026-12-12T09:00:00.000Z');
  const items = [{ id: '1', key: 'A-1' }];
  assert.equal((await s.recordSnapshot('77', { jql: 'type = Bug', items, at: '2026-12-12T09:00:00Z', source: 'view' })).written, true);
  assert.equal((await s.recordSnapshot('77', { jql: 'type = Bug', items, at: '2026-12-12T10:00:00Z', source: 'hourly' })).written, false);
  assert.equal(tables.wdim_snapshot.length, 1);
  assert.equal(tables.wdim_snapshot[0].last_seen_at, '2026-12-12 10:00:00.000');
  assert.ok(seen.every(([q, p]) => (q.match(/\?/g) || []).length === p.length), 'every ? has a bound value');
});

test('viewer who has not granted access yet: the auth error reaches Forge (consent prompt), not a silent fallback', async () => {
  let t = '2026-12-01T09:00:00.000Z';
  const app = fakeJira({ clock: () => t });
  const store = makeMemoryStore();
  const f = await setupFilter(app);
  const a = app.seed('OPS', 'a');
  await explainMetric({ app, store, filterId: f.id, now: t });
  t = '2026-12-02T09:00:00.000Z';
  app.close(a.id);
  const authErr = Object.assign(new Error('Authentication Required'), { name: 'NEEDS_AUTHENTICATION_ERR' });
  const user = { ...app, issuesByIds: async () => { throw authErr; } };
  await assert.rejects(() => explainMetric({ app, user, store, filterId: f.id, now: t }), /Authentication Required/);
  const user2 = { ...app, getFilter: async () => { throw authErr; } };
  const app2 = { ...app, getFilter: async () => { throw authErr; } };
  await assert.rejects(() => explainMetric({ app: app2, user: user2, store, filterId: f.id, now: t }), /Authentication Required/);
});

test('jira.browsableIds: one permissions/check per 1000 ids, BROWSE_PROJECTS only', async () => {
  const { makeJira } = await import('../src/lib/jira.js');
  const sent = [];
  const request = async (path, opt) => {
    sent.push(JSON.parse(opt.body));
    return { ok: true, text: async () => JSON.stringify({ projectPermissions: [{ permission: 'BROWSE_PROJECTS', issues: [10001, 10003] }, { permission: 'EDIT_ISSUES', issues: [10002] }] }) };
  };
  const route = (strings, ...vals) => strings.reduce((a, s, i) => a + s + (i < vals.length ? vals[i] : ''), '');
  const jira = makeJira(request, route);
  const ids = ['10001', '10002', '10003', 'not-a-number'];
  const ok = await jira.browsableIds('acc-1', ids);
  assert.deepEqual([...ok].sort(), ['10001', '10003']);
  assert.equal(sent.length, 1);
  assert.deepEqual(sent[0], { accountId: 'acc-1', projectPermissions: [{ issues: [10001, 10002, 10003], permissions: ['BROWSE_PROJECTS'] }] });
});
