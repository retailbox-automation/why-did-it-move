// Use cases on top of the Jira client, the store and the explanation core. Jira clients are
// passed in: `app` reads sets and changelogs as the app (the same for every viewer, so the
// history does not depend on who opened the dashboard); `user` (optional) decides which issues
// the viewer may see by key and summary.
import { explainShift, reasonText, definitionText, summarySentence } from './explain.js';

export const MAX_ISSUES = 5000;
export const MAX_CHANGED = 1000;
const HOUR = 60 * 60 * 1000;
const DAY = 24 * HOUR;

export const BASELINES = {
  '1d': { label: 'since yesterday', ms: DAY },
  '7d': { label: 'in the last 7 days', ms: 7 * DAY },
  '30d': { label: 'in the last 30 days', ms: 30 * DAY },
  first: { label: 'since the first snapshot', ms: null }
};

function errorText(e) {
  return String((e && e.message) || e).slice(0, 300);
}

// The viewer has not granted the app access yet: let it reach Forge, which shows "Allow access".
export function isAuthError(e) {
  return Boolean(e && (e.name === 'NEEDS_AUTHENTICATION_ERR' || e.name === 'NeedsAuthenticationError' || /NEEDS_AUTHENTICATION_ERR/.test(String(e.message || ''))));
}

// One lookup per distinct owner per request. Never retry with app credentials.
export function viewerNames(user) {
  const names = new Map();
  async function lookup(id) {
    try {
      const name = await user.userName(id);
      return typeof name === 'string' && name !== id ? name.trim() || null : null;
    } catch {
      return null;
    }
  }
  return (id) => {
    if (!id || !user?.userName) return null;
    if (!names.has(id)) names.set(id, lookup(id));
    return names.get(id);
  };
}

// Read the filter (as the app first; private filters only as the viewer) and keep the metric's
// copy of the JQL current. Returns { filter, metric, readAs }.
export async function refreshDefinition({ app, user = null, store, filterId, now }) {
  let filter = null;
  let readAs = 'app';
  try {
    filter = await app.getFilter(filterId);
  } catch (e) {
    if (!user || isAuthError(e)) throw e;
    filter = await user.getFilter(filterId);
    readAs = 'user';
  }
  let metric = await store.getMetric(filterId);
  if (!metric) {
    metric = await store.saveMetric({ filterId, name: filter.name, jql: filter.jql, filterName: filter.name, filterOwnerId: filter.ownerId || null }, now);
  } else if (metric.jql !== filter.jql || metric.filterName !== filter.name || metric.filterOwnerId !== (filter.ownerId || null)) {
    metric = await store.saveMetric({ filterId, jql: filter.jql, filterName: filter.name, filterOwnerId: filter.ownerId || null }, now);
  }
  return { filter, metric, readAs };
}

export async function takeSnapshot({ app, store, filterId, jql, now, source }) {
  const { items, truncated } = await app.searchAll(jql, { max: MAX_ISSUES });
  const row = await store.recordSnapshot(filterId, { jql, items, at: now, source });
  return { row, truncated };
}

// Hourly: one snapshot per tracked metric, as the app. Private filters the app cannot read are
// skipped (their snapshots are taken when someone opens the widget).
export async function snapshotAll({ app, store, now = new Date().toISOString() }) {
  const metrics = await store.listMetrics();
  const out = { total: metrics.length, written: 0, unchanged: 0, skipped: 0, failed: 0, errors: [] };
  for (const m of metrics) {
    try {
      const { metric } = await refreshDefinition({ app, store, filterId: m.filterId, now });
      const { row } = await takeSnapshot({ app, store, filterId: m.filterId, jql: metric.jql, now, source: 'hourly' });
      if (row.written) out.written++;
      else out.unchanged++;
    } catch (e) {
      if (e && (e.status === 403 || e.status === 404)) out.skipped++;
      else out.failed++;
      out.errors.push({ filterId: m.filterId, error: errorText(e) });
    }
  }
  return out;
}

function baselineTime(baseline, nowIso) {
  const b = BASELINES[baseline] || BASELINES['7d'];
  return b.ms ? new Date(Date.parse(nowIso) - b.ms).toISOString() : null;
}

function idsSymDiff(a, b) {
  const A = new Set(a.map((i) => String(i.id)));
  const B = new Set(b.map((i) => String(i.id)));
  const out = new Set();
  for (const x of A) if (!B.has(x)) out.add(x);
  for (const x of B) if (!A.has(x)) out.add(x);
  return out;
}

// Everything the widget and the Rovo agent show for one metric.
export async function explainMetric({ app, user = null, twg = null, cloudId = null, store, filterId, baseline = '7d', now = new Date().toISOString() }) {
  const { filter, metric, readAs } = await refreshDefinition({ app, user, store, filterId, now });
  const { row: current, truncated } = await takeSnapshot({ app, store, filterId, jql: filter.jql, now, source: 'view' });
  const wanted = baselineTime(baseline, now);
  let base = wanted ? await store.snapshotAt(filterId, wanted) : null;
  let shortHistory = false;
  if (!base) {
    base = await store.earliestSnapshot(filterId);
    shortHistory = Boolean(wanted);
  }
  const nameFor = viewerNames(user);
  const [definitionOwner, filterOwner] = await Promise.all([nameFor(metric.definitionOwnerId), nameFor(filter.ownerId)]);
  const head = {
    filterId: String(filterId),
    name: metric.name,
    definition: { text: metric.definition || '', ownerName: definitionOwner, hasOwner: Boolean(metric.definitionOwnerId), link: metric.definitionLink },
    filter: { name: filter.name, ownerName: filterOwner, jql: filter.jql, viewUrl: filter.viewUrl, readAs },
    count: current.count,
    truncated,
    baseline,
    baselineLabel: (BASELINES[baseline] || BASELINES['7d']).label,
    sample: metric.sample
  };
  if (!base || base.id === current.id) {
    // One run only: either the history starts now, or nothing moved since that run began.
    const first = await store.earliestSnapshot(filterId);
    const steady = Boolean(base) && Date.parse(base.takenAt) < Date.parse(now) - 60 * 1000;
    return { ok: true, state: steady ? 'steady' : 'collecting', ...head, historySince: first ? first.takenAt : current.takenAt, steadySince: steady ? base.takenAt : null, explanation: null };
  }

  // The baseline is the state observed up to its last sighting; changes after that point count.
  const baselineAt = wanted && Date.parse(wanted) < Date.parse(base.lastSeenAt) && Date.parse(wanted) >= Date.parse(base.takenAt) ? wanted : base.lastSeenAt;
  const rewritten = base.jql !== filter.jql;
  let oldNow = null;
  let oldJqlError = null;
  if (rewritten) {
    try {
      oldNow = await app.searchAll(base.jql, { max: MAX_ISSUES });
    } catch (e) {
      oldJqlError = errorText(e);
    }
  }
  const changed = new Set([...idsSymDiff(base.items, current.items), ...(oldNow ? idsSymDiff(base.items, oldNow.items) : [])]);
  const changedIds = [...changed].slice(0, MAX_CHANGED);
  const [info, histories] = changedIds.length
    ? await Promise.all([app.issuesByIds(changedIds), app.changelogs(changedIds, baselineAt)])
    : [new Map(), new Map()];
  let visible = null;
  if (user && changedIds.length) {
    try {
      visible = new Set((await user.issuesByIds(changedIds)).keys());
    } catch (e) {
      if (isAuthError(e)) throw e;
      visible = new Set();
    }
  }
  const snapshots = await store.listSnapshots(filterId, { since: base.takenAt });
  const x = explainShift({
    baseline: { takenAt: baselineAt, jql: base.jql, items: base.items },
    now: { at: now, jql: filter.jql, items: current.items },
    oldNow,
    info,
    visible,
    histories,
    snapshots
  });
  if (!x.check.ok) console.log('why-did-it-move: reasons do not add up', JSON.stringify(x.check), filterId);

  let boards = { state: 'skipped', list: [] };
  try {
    const list = await app.boardsForFilter(filterId);
    boards = { state: list.length ? 'ok' : 'empty', list };
  } catch (e) {
    boards = { state: 'error', list: [], error: errorText(e) };
  }
  let teams = { state: 'skipped', list: [] };
  if (twg && cloudId && boards.list.length) {
    const seen = new Map();
    let errors = 0;
    for (const b of boards.list.filter((bb) => bb.projectId).slice(0, 5)) {
      const r = await twg.teamsForProject(cloudId, b.projectId);
      if (r.state === 'error') errors++;
      for (const t of r.teams) if (!seen.has(t.id)) seen.set(t.id, { ...t, board: b.name });
    }
    teams = { state: seen.size ? 'ok' : errors ? 'error' : 'empty', list: [...seen.values()] };
  }

  return {
    ok: true,
    state: 'explained',
    ...head,
    shortHistory,
    historySince: (await store.earliestSnapshot(filterId)).takenAt,
    explanation: {
      from: x.from,
      to: x.to,
      delta: x.delta,
      since: baselineAt,
      groups: x.groups.map((g) => ({ ...g, text: reasonText(g) })),
      definition: { ...x.definition, text: definitionText(x.definition), oldJqlError },
      check: x.check,
      timeBound: x.timeBound,
      changedTruncated: changed.size > changedIds.length,
      sentence: summarySentence(x, { name: metric.name })
    },
    boards,
    teams
  };
}

// Compact view for the Rovo agent: plain fields, no issue summaries of hidden issues.
export function forAgent(r) {
  if (!r.ok) return r;
  const out = {
    ok: true,
    metric: r.name,
    filter: r.filter.name,
    filterOwner: r.filter.ownerName,
    definition: r.definition.text || null,
    definitionOwner: r.definition.ownerName || null,
    countNow: r.count
  };
  if (r.state === 'steady') return { ...out, state: 'steady', note: `Did not move since ${r.steadySince}.` };
  if (r.state === 'collecting') return { ...out, state: 'collecting', note: `History starts ${r.historySince}; ask again after the next hourly snapshot.` };
  const x = r.explanation;
  return {
    ...out,
    from: x.from,
    to: x.to,
    since: x.since,
    reasons: x.groups.map((g) => ({ reason: g.text, issues: g.items.filter((i) => !i.hidden).slice(0, 10).map((i) => `${i.key}${i.detail ? ` (${i.detail})` : ''}`) })),
    filterRewrite: x.definition.rewritten ? { text: x.definition.text, between: x.definition.window, oldJql: x.definition.oldJql, newJql: x.definition.newJql } : null,
    reasonsAddUp: x.check.ok,
    boardsOnFilter: r.boards.list.map((b) => b.name),
    teams: r.teams.list.map((t) => t.name),
    sentence: x.sentence
  };
}
