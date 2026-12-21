// Forge entry points: the dashboard widget and the classic gadget (one resolver), the admin page
// with the sample story, the hourly snapshot, schema migrations, and the Rovo agent's actions.
import Resolver from '@forge/resolver';
import api, { route } from '@forge/api';
import sql, { migrationRunner } from '@forge/sql';
import { makeJira } from './lib/jira.js';
import { makeSqlStore, MIGRATIONS } from './lib/store.js';
import { makeTwg } from './lib/twg.js';
import { viewerNames, explainMetric, snapshotAll, takeSnapshot, refreshDefinition, forAgent, isAuthError, BASELINES } from './lib/service.js';
import { stepProjects, stepIssues, stepFilter, sampleBaseline, stepClose, stepMove, stepAddAndRewrite, sampleAfter, removeSample, sampleStatus, SampleError } from './lib/sample.js';

const store = makeSqlStore(sql);

function userJira() {
  const u = api.asUser();
  return makeJira(u.requestJira.bind(u), route);
}

function appJira() {
  const a = api.asApp();
  return makeJira(a.requestJira.bind(a), route);
}

function userTwg() {
  const u = api.asUser();
  return makeTwg(u.requestTeamworkGraph.bind(u));
}

function errorText(e) {
  return String((e && e.message) || e).slice(0, 400);
}

// ---------- schema ----------
let schemaReady = null;
async function runMigrations() {
  let runner = migrationRunner;
  for (const [name, ddl] of MIGRATIONS) runner = runner.enqueue(name, ddl);
  const done = await runner.run();
  await store.clearLegacyOwnerNames();
  console.log('why-did-it-move: migrations', JSON.stringify(done));
  return done;
}
function ensureSchema() {
  if (!schemaReady) {
    schemaReady = runMigrations().catch((e) => {
      schemaReady = null;
      throw e;
    });
  }
  return schemaReady;
}

export async function onLifecycle(event) {
  try {
    await ensureSchema();
  } catch (e) {
    console.log('why-did-it-move: migration on lifecycle failed', errorText(e), event && event.eventType);
  }
}

// ---------- hourly snapshot ----------
export async function snapshotTrigger() {
  try {
    await ensureSchema();
    const r = await snapshotAll({ app: appJira(), store });
    console.log('why-did-it-move: hourly snapshots', JSON.stringify(r));
  } catch (e) {
    console.log('why-did-it-move: hourly snapshots failed', errorText(e));
  }
}

// ---------- widget, gadget, admin page ----------
const resolver = new Resolver();

function filterIdOf(payload) {
  const id = String((payload && payload.filterId) || '').trim();
  return /^\d{1,18}$/.test(id) ? id : null;
}

resolver.define('getWidget', async ({ payload, context }) => {
  const filterId = filterIdOf(payload);
  if (!filterId) return { ok: false, state: 'unconfigured', error: 'Pick a saved filter in the widget settings.' };
  try {
    await ensureSchema();
    const baseline = BASELINES[payload.baseline] ? payload.baseline : '7d';
    let twg = null;
    try {
      twg = userTwg();
    } catch (e) {
    if (isAuthError(e)) throw e;
      twg = null;
    }
    const r = await explainMetric({ app: appJira(), user: userJira(), twg, cloudId: context.cloudId, store, filterId, baseline });
    console.log('why-did-it-move getWidget', JSON.stringify({ filterId, state: r.state, count: r.count, delta: r.explanation && r.explanation.delta, check: r.explanation && r.explanation.check, boards: r.boards && r.boards.state, teams: r.teams && r.teams.state }));
    return r;
  } catch (e) {
    if (isAuthError(e)) throw e;
    console.log('why-did-it-move getWidget failed', filterId, errorText(e));
    if (e && e.step === 'filter' && (e.status === 404 || e.status === 400)) {
      return { ok: false, state: 'filter-missing', error: 'The saved filter behind this number was deleted or is not shared with you. Pick another filter in the widget settings.' };
    }
    return { ok: false, error: errorText(e) };
  }
});

resolver.define('searchFilters', async ({ payload }) => {
  try {
    const query = String((payload && payload.query) || '').slice(0, 100);
    const list = await userJira().searchFilters(query, 50);
    // Numbers the app already tracks (the sample one included) come first.
    let tracked = [];
    try {
      await ensureSchema();
      tracked = (await store.listMetrics()).map((m) => m.filterId);
    } catch (e) {
      tracked = [];
    }
    const rank = (f) => (tracked.includes(f.id) ? 0 : 1);
    list.sort((a, b) => rank(a) - rank(b));
    return { ok: true, filters: list.map((f) => ({ ...f, tracked: tracked.includes(f.id) })) };
  } catch (e) {
    if (isAuthError(e)) throw e;
    return { ok: false, error: errorText(e) };
  }
});

// asUser can be unavailable in an MCP invocation, even before the first request.
function currentViewerNames() {
  try {
    return viewerNames(userJira());
  } catch {
    return viewerNames(null);
  }
}

// Optional enrichment shares a single deadline. Slow calls retain their worker slot;
// once the budget expires we stop scheduling and return only completed results.
async function listOwnerNames(metrics) {
  const nameFor = currentViewerNames();
  const ids = [...new Set(metrics.map(m => m.definitionOwnerId).filter(Boolean))];
  const names = new Map();
  let timer, stopped = false;
  const budgetMs = 1200;
  const deadline = Date.now() + budgetMs;
  async function worker() {
    while (!stopped && ids.length && Date.now() < deadline) {
      const id = ids.pop();
      const name = await nameFor(id);
      if (!stopped) names.set(id, name);
    }
  }
  try {
    await Promise.race([
      Promise.all(Array.from({ length: Math.min(4, ids.length) }, worker)),
      new Promise(resolve => { timer = setTimeout(resolve, budgetMs); })
    ]);
  } finally {
    stopped = true;
    clearTimeout(timer);
  }
  return id => names.get(id) || null;
}

async function displayMetric(metric) {
  if (!metric) return null;
  const { name, definition, definitionLink, definitionOwnerId } = metric;
  return { name, definition, definitionLink, hasOwner: Boolean(definitionOwnerId),
    definitionOwnerName: await currentViewerNames()(definitionOwnerId) };
}

resolver.define('getDefinition', async ({ payload }) => {
  const filterId = filterIdOf(payload);
  if (!filterId) return { ok: false, error: 'No filter.' };
  try {
    await ensureSchema();
    const m = await store.getMetric(filterId);
    return { ok: true, metric: await displayMetric(m) };
  } catch (e) {
    if (isAuthError(e)) throw e;
    return { ok: false, error: errorText(e) };
  }
});

// The written definition of the number; whoever saves it becomes its owner.
resolver.define('saveDefinition', async ({ payload, context }) => {
  const filterId = filterIdOf(payload);
  if (!filterId) return { ok: false, error: 'Pick a saved filter first.' };
  try {
    await ensureSchema();
    const user = userJira();
    await refreshDefinition({ app: appJira(), user, store, filterId });
    const m = await store.saveMetric({
      filterId,
      name: String(payload.name || '').trim().slice(0, 255) || undefined,
      definition: String(payload.definition || '').slice(0, 4000),
      definitionLink: String(payload.link || '').trim().slice(0, 1000) || null,
      definitionOwnerId: context.accountId
    });
    return { ok: true, metric: await displayMetric(m) };
  } catch (e) {
    if (isAuthError(e)) throw e;
    return { ok: false, error: errorText(e) };
  }
});

resolver.define('snapshotNow', async ({ payload }) => {
  const filterId = filterIdOf(payload);
  if (!filterId) return { ok: false, error: 'No filter.' };
  try {
    await ensureSchema();
    const app = appJira();
    const { metric } = await refreshDefinition({ app, user: userJira(), store, filterId });
    const { row, truncated } = await takeSnapshot({ app, store, filterId, jql: metric.jql, now: new Date().toISOString(), source: 'manual' });
    return { ok: true, count: row.count, written: row.written, at: row.lastSeenAt, truncated };
  } catch (e) {
    if (isAuthError(e)) throw e;
    return { ok: false, error: errorText(e) };
  }
});

function fromAdminPage(context) {
  const key = String((context && (context.moduleKey || (context.extension && context.extension.moduleKey))) || '');
  return key === 'wdim-admin';
}

resolver.define('adminStatus', async ({ context }) => {
  if (!fromAdminPage(context)) return { ok: false, error: 'The sample is managed on the app admin page.' };
  try {
    await ensureSchema();
    const status = await sampleStatus({ jira: userJira(), store });
    const metrics = await store.listMetrics();
    const nameFor = await listOwnerNames(metrics);
    return { ok: true, status, metrics: metrics.map((m) => ({ filterId: m.filterId, name: m.name, sample: m.sample, owner: nameFor(m.definitionOwnerId) })) };
  } catch (e) {
    if (isAuthError(e)) throw e;
    return { ok: false, error: errorText(e) };
  }
});

// The sample runs in four short steps so each fits the resolver time limit; the page calls them in turn.
resolver.define('sampleStep', async ({ payload, context }) => {
  if (!fromAdminPage(context)) return { ok: false, error: 'The sample is managed on the app admin page.' };
  try {
    await ensureSchema();
    const jira = userJira();
    const step = String(payload && payload.step);
    let r;
    const me = ['projects', 'filter'].includes(step) ? await jira.myself() : null;
    if (step === 'projects') r = await stepProjects({ jira, accountId: me.accountId });
    else if (step === 'issues') r = await stepIssues({ jira });
    else if (step === 'filter') r = await stepFilter({ jira, store, accountId: me.accountId });
    else if (step === 'baseline') r = await sampleBaseline({ jira, store });
    else if (step === 'close') r = await stepClose({ jira, store });
    else if (step === 'move') r = await stepMove({ jira });
    else if (step === 'add-rewrite') r = await stepAddAndRewrite({ jira, store });
    else if (step === 'after') r = await sampleAfter({ jira, store });
    else if (step === 'remove') r = await removeSample({ jira, store });
    else return { ok: false, error: `Unknown step ${step}` };
    console.log('why-did-it-move sample', step, JSON.stringify(r).slice(0, 800));
    return r;
  } catch (e) {
    if (isAuthError(e)) throw e;
    console.log('why-did-it-move sample failed', errorText(e));
    return { ok: false, error: e instanceof SampleError ? e.message : errorText(e) };
  }
});

export const handler = resolver.getDefinitions();

// ---------- Rovo agent actions and MCP tools ----------
// Sets and changelogs are read as the app. Which issues may be named is decided as the caller:
// asUser() in Rovo chat; inside a Rovo MCP tool call asUser() is refused (NEEDS_AUTHENTICATION_ERR,
// spike S4), so the app checks the caller's browse permission per issue instead. No caller id → counts only.
function actionUser(payload, context) {
  return (
    (context && context.accountId) ||
    (context && context.principal && context.principal.accountId) ||
    (payload && payload.context && payload.context.accountId) ||
    null
  );
}

async function agentContext(payload, context) {
  const cloudId = (payload && payload.context && payload.context.cloudId) || (context && context.cloudId) || null;
  try {
    const user = userJira();
    await user.myself();
    return { cloudId, user, twg: userTwg(), mode: 'user' };
  } catch (e) {
    const accountId = actionUser(payload, context);
    const app = appJira();
    const user = {
      issuesByIds: async (ids) => {
        if (!accountId) return new Map();
        const ok = await app.browsableIds(accountId, ids);
        return new Map([...ok].map((id) => [id, true]));
      },
      getFilter: async () => {
        throw e;
      }
    };
    console.log('why-did-it-move action: asUser unavailable', isAuthError(e) ? '(auth)' : errorText(e), accountId ? 'checking browse permission per issue' : 'no caller id, counts only');
    return { cloudId, user, twg: null, mode: accountId ? 'app+permissions' : 'app-counts-only' };
  }
}

async function findMetric(text) {
  const metrics = await store.listMetrics();
  const q = String(text || '').trim().toLowerCase();
  if (!q) return { metrics, match: metrics.length === 1 ? metrics[0] : null };
  const exact = metrics.find((m) => m.filterId === q || m.name.toLowerCase() === q || (m.filterName || '').toLowerCase() === q);
  if (exact) return { metrics, match: exact };
  const partial = metrics.filter((m) => m.name.toLowerCase().includes(q) || (m.filterName || '').toLowerCase().includes(q));
  return { metrics, match: partial.length === 1 ? partial[0] : null, candidates: partial };
}

export async function actionListMetrics() {
  try {
    await ensureSchema();
    const metrics = await store.listMetrics();
    const nameFor = await listOwnerNames(metrics);
    return { ok: true, metrics: metrics.map((m) => ({ metric: m.name, filterId: m.filterId, filter: m.filterName, definitionOwner: nameFor(m.definitionOwnerId), hasDefinition: Boolean(m.definition) })) };
  } catch (e) {
    if (isAuthError(e)) throw e;
    return { ok: false, error: errorText(e) };
  }
}

export async function actionExplain(payload, context) {
  try {
    await ensureSchema();
    const { metrics, match, candidates } = await findMetric(payload && payload.metric);
    if (!match) {
      return { ok: false, error: candidates && candidates.length ? `Several numbers match: ${candidates.map((m) => m.name).join(', ')}. Which one?` : `No tracked number matches. Tracked: ${metrics.map((m) => m.name).join(', ') || 'none yet'}.` };
    }
    const baseline = BASELINES[payload && payload.period] ? payload.period : '7d';
    const { cloudId, user, twg } = await agentContext(payload, context);
    const r = await explainMetric({ app: appJira(), user, twg, cloudId, store, filterId: match.filterId, baseline });
    return forAgent(r);
  } catch (e) {
    if (isAuthError(e)) throw e;
    return { ok: false, error: errorText(e) };
  }
}

export async function actionDefinition(payload) {
  try {
    await ensureSchema();
    const { metrics, match } = await findMetric(payload && payload.metric);
    if (!match) return { ok: false, error: `No tracked number matches. Tracked: ${metrics.map((m) => m.name).join(', ') || 'none yet'}.` };
    return { ok: true, metric: match.name, definition: match.definition || null, owner: await currentViewerNames()(match.definitionOwnerId), link: match.definitionLink || null, filter: match.filterName, jql: match.jql };
  } catch (e) {
    if (isAuthError(e)) throw e;
    return { ok: false, error: errorText(e) };
  }
}
