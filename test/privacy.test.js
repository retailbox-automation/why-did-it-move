import test from 'node:test';
import { registerHooks } from 'node:module';
import assert from 'node:assert/strict';
import { DatabaseSync } from 'node:sqlite';
import { makeMemoryStore, makeSqlStore, MIGRATIONS } from '../src/lib/store.js';
import { refreshDefinition, explainMetric, forAgent, snapshotAll } from '../src/lib/service.js';
import { removeSample, sampleSetup } from '../src/lib/sample.js';
import { fakeJira } from './fake-jira.js';

function legacySite() {
  const db = new DatabaseSync(':memory:');
  db.exec(MIGRATIONS[0][1]);
  db.exec(`INSERT INTO wdim_metric VALUES ('7','Open','project = OPS','F','Old filter owner','Meaning','def-id','Old writer','link',1,'2026-01-01 00:00:00','2026-01-01 00:00:00')`);
  // Skip the snapshot table; SQLite lacks TiDB's ADD COLUMN IF NOT EXISTS syntax.
  for (const [, ddl] of MIGRATIONS.slice(2)) db.exec(ddl.replace('ADD COLUMN IF NOT EXISTS', 'ADD COLUMN'));
  const sql = { prepare(query) {
    const stmt = db.prepare(query);
    let args = [];
    return { bindParams(...p) { args = p; return this; }, execute() { return { rows: stmt.all(...args) }; } };
  } };
  return { db, sql, store: makeSqlStore(sql) };
}

test('SQL cleanup is repeatable and preserves non-name fields on legacy sites', async () => {
  const { db, store } = legacySite();
  const read = () => db.prepare('SELECT * FROM wdim_metric').get();
  const before = read();
  assert.doesNotMatch(JSON.stringify(await store.listMetrics()), /Old/);
  await store.clearLegacyOwnerNames();
  await store.clearLegacyOwnerNames();
  assert.deepEqual({ ...read() }, { ...before, filter_owner: null, definition_owner_name: null });
});

test('SQL inserts and edits retain only owner IDs even for old payloads', async () => {
  const { db, store } = legacySite();
  for (const filterId of ['8', '7']) {
    const m = await store.saveMetric({ filterId, filterOwnerId: 'f-id', definitionOwnerId: 'd-id', filterOwner: 'Private', definitionOwnerName: 'Private' });
    assert.equal(m.filterOwnerId, 'f-id');
    assert.equal(m.definitionOwnerId, 'd-id');
    assert.doesNotMatch(JSON.stringify(db.prepare('SELECT * FROM wdim_metric WHERE filter_id = ?').get(filterId)), /Private/);
  }
});

test('sample and hourly refresh store account IDs, including a changed filter owner', async () => {
  const app = fakeJira();
  const store = makeMemoryStore();
  const { filterId } = await sampleSetup({ jira: app, store, accountId: 'acc-me', ownerName: 'Private' });
  const m = await store.getMetric(filterId);
  assert.doesNotMatch(JSON.stringify(m), /Private/);
  assert.equal(m.filterOwnerId, 'acc-me');
  assert.equal(m.definitionOwnerId, 'acc-me');
  app.filters.get(filterId).ownerId = 'next';
  await snapshotAll({ app, store });
  assert.equal((await store.getMetric(filterId)).filterOwnerId, 'next');
  assert.doesNotMatch(JSON.stringify(await store.listMetrics()), /Dana/);
});

test('viewer names are fresh; denied and MCP contexts never inherit app names or IDs', async () => {
  const app = fakeJira();
  const store = makeMemoryStore();
  const { filterId } = await sampleSetup({ jira: app, store, accountId: 'acc-me', ownerName: 'Private' });
  await store.saveMetric({ filterId, definitionOwnerId: 'writer' });
  const show = async (user) => forAgent(await explainMetric({ app, user, store, filterId }));
  const visible = await show({ ...app, userName: async (id) => id === 'writer' ? 'New writer' : 'New owner' });
  assert.equal(visible.definitionOwner, 'New writer');
  assert.equal(visible.filterOwner, 'New owner');
  for (const user of [null, {}, { userName: async () => { throw new Error('denied'); } }]) {
    const hidden = await show(user);
    assert.equal(hidden.definitionOwner, null);
    assert.equal(hidden.filterOwner, null);
    assert.doesNotMatch(JSON.stringify(hidden), /acc-me|writer|Dana|Private/);
  }
});

// Stand in only for the three Forge runtime modules; run the actual entry points and SQL.
test('upgrade scrubs names; settings return no IDs and MCP can still list and read definitions without asUser', async (t) => {
  const { db, sql, store } = legacySite();
  const modules = {
    '@forge/sql': `export default globalThis.fixtureSql; export const migrationRunner = { enqueue(){ return this; }, async run(){ return []; } };`,
    '@forge/resolver': `export default class { define(k,v){ this[k]=v; } getDefinitions(){ return this; } }`,
    '@forge/api': `export const route = String.raw; export default globalThis.fixtureApi;`
  };
  globalThis.fixtureSql = sql;
  globalThis.fixtureApi = {
    asUser: () => ({ requestJira: async () => Response.json({ displayName: 'Current' }) }),
    asApp: () => ({ requestJira: async () => Response.json({ id: '7', name: 'F', jql: 'project = OPS', owner: { accountId: 'filter-id', displayName: 'App only' } }) })
  };
  const hooks = registerHooks({ resolve(specifier, context, next) {
    if (!Object.hasOwn(modules, specifier)) return next(specifier, context);
    return { shortCircuit: true, url: 'data:text/javascript,' + encodeURIComponent(modules[specifier]) };
  } });
  t.after(() => { hooks.deregister(); delete globalThis.fixtureSql; delete globalThis.fixtureApi; db.close(); });
  const entry = await import('../src/index.js');
  await entry.onLifecycle({});
  const row = () => db.prepare('SELECT * FROM wdim_metric').get();
  assert.doesNotMatch(JSON.stringify(row()), /Old/);
  const payload = { filterId: '7', definition: 'Updated' };
  const saved = await entry.handler.saveDefinition({ payload, context: { accountId: 'writer-id' } });
  assert.equal(saved.metric.definitionOwnerName, 'Current');
  assert.equal(row().definition_owner_id, 'writer-id');
  assert.doesNotMatch(JSON.stringify(row()), /App only|Current/);
  globalThis.fixtureApi.asUser = () => { throw new Error('NEEDS_AUTHENTICATION_ERR'); };
  const list = await entry.actionListMetrics();
  assert.equal(list.metrics[0].definitionOwner, null);
  const result = await entry.actionDefinition({ metric: '7' });
  assert.equal(result.owner, null);
  assert.equal(result.definition, 'Updated');
  const read = await entry.handler.getDefinition({ payload });
  assert.equal(read.metric.definitionOwnerName, null);
  assert.equal(read.metric.hasOwner, true);
  assert.doesNotMatch(JSON.stringify([read, saved, list, result]), /writer-id|filter-id|App only/);

  await t.test('list returns all metrics within budget when owner lookups stall', async () => {
    for (let i = 10; i < 25; i++) await store.saveMetric({ filterId: String(i), definitionOwnerId: `owner-${i}` });
    let started = 0;
    globalThis.fixtureApi.asUser = () => ({ requestJira: () => { started++; return new Promise(() => {}); } });
    const pending = entry.actionListMetrics();
    await new Promise(resolve => setImmediate(resolve));
    assert.ok(started > 0 && started <= 4, `started ${started} concurrent requests`);
    const bounded = await Promise.race([pending, new Promise(resolve => setTimeout(resolve, 2000).unref())]);
    assert.equal(bounded?.metrics.length, 16);
    assert.ok(bounded.metrics.every(m => m.definitionOwner === null));
  });
});

test('refresh cannot revert a concurrent definition edit during owner backfill', async () => {
  const { db, store, sql } = legacySite();
  const prepare = sql.prepare;
  sql.prepare = query => {
    if (/UPDATE wdim_metric/.test(query)) {
      db.exec("UPDATE wdim_metric SET name='New', definition='Edited', definition_owner_id='new-id', definition_link='new-link'");
    }
    return prepare(query);
  };
  const app = { getFilter: async () => ({ name: 'F', jql: 'project = OPS', ownerId: 'filter-id' }) };
  const { metric } = await refreshDefinition({ app, store, filterId: '7' });
  assert.deepEqual([metric.name, metric.definition, metric.definitionOwnerId, metric.definitionLink, metric.filterOwnerId],
    ['New', 'Edited', 'new-id', 'new-link', 'filter-id']);
  db.close();
});

test('sample remains removable without reading the newly created filter', async () => {
  const jira = fakeJira(), store = makeMemoryStore();
  const get = jira.getFilter;
  jira.getFilter = async () => { throw new Error('503'); };
  const { filterId } = await sampleSetup({ jira, store, accountId: 'acc-me' });
  assert.equal((await store.getMetric(filterId)).sample, true);
  jira.getFilter = get;
  await removeSample({ jira, store });
  assert.equal(jira.filters.size, 0);
});
