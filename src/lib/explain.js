// The core of Why Did It Move: explain the shift of a filter-based number between a baseline
// snapshot and now, issue by issue, so that the reasons add up to the shift exactly.
//
// Δ = |now| − |baseline| splits into two parts with no overlap and no remainder:
//   definition part = |new JQL today| − |old JQL today|     (the saved filter was rewritten)
//   data part       = |old JQL today| − |old JQL at baseline| (issues moved under the same rules)
// Every issue in a set difference gets exactly one reason, so Σ reasons = Δ by construction;
// `check` re-adds the groups and is asserted by tests and logged in production.
import { changelogFieldInJql, dependsOnTime, diffJql, jqlFields } from './jql.js';

const DONE_STATUS_WORDS = /\b(done|closed|resolved|complete|completed|cancel+ed|won't do|rejected)\b/i;

function idsOf(items) {
  return new Set((items || []).map((i) => String(i.id)));
}

function byId(items) {
  const m = new Map();
  for (const i of items || []) m.set(String(i.id), i);
  return m;
}

function projectOfKey(key) {
  const m = /^([A-Z][A-Z0-9_]*)-\d+$/.exec(String(key || ''));
  return m ? m[1] : null;
}

function changesAfter(histories, id, since) {
  const list = (histories && histories.get(String(id))) || [];
  const t = Date.parse(since);
  const out = [];
  for (const h of list) {
    if (!(Date.parse(h.created) > t)) continue;
    for (const it of h.items || []) out.push({ ...it, at: h.created });
  }
  out.sort((a, b) => Date.parse(a.at) - Date.parse(b.at));
  return out;
}

function fieldName(it) {
  return String(it.field || it.fieldId || '').toLowerCase();
}

function lastChange(changes, names) {
  let found = null;
  for (const c of changes) if (names.includes(fieldName(c)) || names.includes(String(c.fieldId || '').toLowerCase())) found = c;
  return found;
}

function firstChange(changes, names) {
  for (const c of changes) if (names.includes(fieldName(c)) || names.includes(String(c.fieldId || '').toLowerCase())) return c;
  return null;
}

// One reason for an issue that left the set under the baseline rules.
function whyLeft({ id, baselineItem, info, changes, fields, timeBound }) {
  if (!info) return { reason: 'gone' };
  const keyMove = lastChange(changes, ['key']);
  const projectMove = lastChange(changes, ['project']);
  const fromProject = projectOfKey(baselineItem && baselineItem.key);
  if (projectMove || keyMove || (fromProject && info.projectKey && fromProject !== info.projectKey)) {
    return { reason: 'moved-out', project: info.projectKey, projectName: info.projectName || null, detail: `${baselineItem ? baselineItem.key : '?'} → ${info.key}` };
  }
  const status = lastChange(changes, ['status', 'resolution']);
  if (status && info.statusCategory === 'done') {
    return { reason: 'closed', detail: `${status.fromString || '—'} → ${info.status || status.toString || 'Done'}`, at: status.at };
  }
  const inJql = changes.filter((c) => changelogFieldInJql(c.field, c.fieldId, fields));
  if (inJql.length) {
    const c = inJql[inJql.length - 1];
    return { reason: 'field', field: c.field || c.fieldId, detail: `${c.fromString || '—'} → ${c.toString || '—'}`, at: c.at };
  }
  if (timeBound) return { reason: 'window' };
  if (changes.length) {
    const c = changes[changes.length - 1];
    return { reason: 'field', field: c.field || c.fieldId, detail: `${c.fromString || '—'} → ${c.toString || '—'}`, at: c.at, inferred: true };
  }
  return { reason: 'other' };
}

// One reason for an issue that joined the set under the baseline rules.
function whyJoined({ info, changes, fields, timeBound, since }) {
  if (!info) return { reason: 'other' };
  if (info.created && Date.parse(info.created) > Date.parse(since)) return { reason: 'created', at: info.created };
  const keyMove = firstChange(changes, ['key']);
  const projectMove = firstChange(changes, ['project']);
  if (keyMove || projectMove) {
    const fromKey = keyMove ? keyMove.fromString : null;
    return {
      reason: 'moved-in',
      project: projectOfKey(fromKey) || (projectMove && projectMove.fromString) || null,
      detail: fromKey ? `${fromKey} → ${info.key}` : null
    };
  }
  const status = lastChange(changes, ['status', 'resolution']);
  if (status && info.statusCategory !== 'done' && (DONE_STATUS_WORDS.test(status.fromString || '') || (fieldName(status) === 'resolution' && !status.toString))) {
    return { reason: 'reopened', detail: `${status.fromString || '—'} → ${info.status || status.toString || '—'}`, at: status.at };
  }
  const inJql = changes.filter((c) => changelogFieldInJql(c.field, c.fieldId, fields));
  if (inJql.length) {
    const c = inJql[inJql.length - 1];
    return { reason: 'field', field: c.field || c.fieldId, detail: `${c.fromString || '—'} → ${c.toString || '—'}`, at: c.at };
  }
  if (timeBound) return { reason: 'window' };
  if (changes.length) {
    const c = changes[changes.length - 1];
    return { reason: 'field', field: c.field || c.fieldId, detail: `${c.fromString || '—'} → ${c.toString || '—'}`, at: c.at, inferred: true };
  }
  return { reason: 'other' };
}

const ORDER = ['closed', 'moved-out', 'field', 'window', 'gone', 'other', 'hidden', 'created', 'moved-in', 'reopened'];

function groupKey(sign, r) {
  return [sign, r.reason, r.project || '', String(r.field || '').toLowerCase()].join('|');
}

// When was the filter rewritten? Between the last snapshot that still had the baseline JQL and
// the first one with a different JQL (or now). Jira does not record who edited a filter.
export function rewriteWindow(snapshots, baselineJql, nowAt) {
  const rows = [...(snapshots || [])].sort((a, b) => Date.parse(a.takenAt) - Date.parse(b.takenAt));
  let lastOld = null;
  let firstNew = null;
  for (const r of rows) {
    if (r.jql === baselineJql) {
      lastOld = r;
      firstNew = null;
    } else if (lastOld && !firstNew) firstNew = r;
  }
  if (!lastOld) return null;
  return { after: lastOld.lastSeenAt || lastOld.takenAt, before: firstNew ? firstNew.takenAt : nowAt };
}

/**
 * @param {object} p
 * @param {{takenAt:string, jql:string, items:{id:string,key:string}[]}} p.baseline
 * @param {{at:string, jql:string, items:{id:string,key:string}[]}} p.now      current filter JQL, run now
 * @param {{items:{id:string,key:string}[]}|null} p.oldNow                     baseline JQL run now (null if JQL is the same)
 * @param {Map<string,object>} p.info       current state of changed issues, read by the app: key, summary, status, statusCategory, projectKey, created
 * @param {Set<string>|null} p.visible      ids the viewer may see (null = everything is visible)
 * @param {Map<string,object[]>} p.histories changelog per issue id: [{created, items:[{field, fieldId, fromString, toString}]}]
 * @param {object[]} [p.snapshots]          snapshot history of this filter (takenAt, lastSeenAt, jql)
 */
export function explainShift({ baseline, now, oldNow = null, info = new Map(), visible = null, histories = new Map(), snapshots = [] }) {
  const rewritten = !diffJql(baseline.jql, now.jql).same && baseline.jql !== now.jql;
  const A = idsOf(baseline.items);
  const B = idsOf(now.items);
  const Aprime = rewritten && oldNow ? idsOf(oldNow.items) : B;
  const baseById = byId(baseline.items);
  const nowById = byId(now.items);
  const oldNowById = rewritten && oldNow ? byId(oldNow.items) : nowById;
  const fields = jqlFields(baseline.jql);
  const timeBound = dependsOnTime(baseline.jql);

  const groups = new Map();
  function put(sign, r, item) {
    const k = groupKey(sign, r);
    if (!groups.has(k)) groups.set(k, { reason: r.reason, sign, project: r.project || null, projectName: r.projectName || null, field: r.field || null, inferred: Boolean(r.inferred), items: [] });
    const g = groups.get(k);
    if (!r.inferred) g.inferred = false;
    g.items.push(item);
  }

  function view(id, fallback, r) {
    const i = info.get(id);
    const hidden = visible ? !visible.has(id) : false;
    return {
      id,
      key: i ? i.key : fallback && fallback.key,
      baselineKey: baseById.has(id) ? baseById.get(id).key : null,
      summary: i ? i.summary : null,
      detail: r && r.detail ? r.detail : null,
      at: r && r.at ? r.at : null,
      hidden
    };
  }

  // Data part: same (baseline) rules, baseline data vs today's data.
  for (const id of A) {
    if (Aprime.has(id)) continue;
    const hidden = visible ? !visible.has(id) : false;
    const r = hidden ? { reason: 'hidden' } : whyLeft({ id, baselineItem: baseById.get(id), info: info.get(id), changes: changesAfter(histories, id, baseline.takenAt), fields, timeBound });
    put(-1, r, hidden ? { id, hidden: true } : view(id, baseById.get(id), r));
  }
  for (const id of Aprime) {
    if (A.has(id)) continue;
    const hidden = visible ? !visible.has(id) : false;
    const r = hidden ? { reason: 'hidden' } : whyJoined({ info: info.get(id), changes: changesAfter(histories, id, baseline.takenAt), fields, timeBound, since: baseline.takenAt });
    put(+1, r, hidden ? { id, hidden: true } : view(id, oldNowById.get(id), r));
  }

  // Definition part: today's data, old rules vs new rules.
  const definition = { rewritten, unmeasured: Boolean(rewritten && !oldNow), removed: [], added: [], net: 0, clausesRemoved: [], clausesAdded: [], window: null };
  if (rewritten) {
    const d = diffJql(baseline.jql, now.jql);
    definition.clausesRemoved = d.removed;
    definition.clausesAdded = d.added;
    definition.oldJql = baseline.jql;
    definition.newJql = now.jql;
    definition.window = rewriteWindow(snapshots, baseline.jql, now.at);
    for (const id of Aprime) if (!B.has(id)) definition.removed.push(view(id, oldNowById.get(id), null));
    for (const id of B) if (!Aprime.has(id)) definition.added.push(view(id, nowById.get(id), null));
    for (const it of [...definition.removed, ...definition.added]) {
      if (it.hidden) {
        it.key = null;
        it.summary = null;
      }
    }
    definition.net = definition.added.length - definition.removed.length;
  }

  const list = [...groups.values()].sort((a, b) => ORDER.indexOf(a.reason) - ORDER.indexOf(b.reason) || b.items.length - a.items.length);
  for (const g of list) g.count = g.items.length;
  const delta = B.size - A.size;
  const sum = list.reduce((s, g) => s + g.sign * g.count, 0) + definition.net;
  return {
    from: A.size,
    to: B.size,
    delta,
    baselineAt: baseline.takenAt,
    nowAt: now.at,
    groups: list,
    definition,
    timeBound,
    check: { sum, delta, ok: sum === delta }
  };
}

function plural(n, one, many) {
  return `${n} ${n === 1 ? one : many}`;
}

// One line per reason, in plain words. Used by the widget and returned to the Rovo agent.
export function reasonText(g) {
  const n = g.count;
  const sign = g.sign < 0 ? '−' : '+';
  switch (g.reason) {
    case 'closed':
      return `${sign}${n} closed`;
    case 'moved-out':
      return `${sign}${n} moved to ${g.projectName || g.project || 'another project'}`;
    case 'moved-in':
      return `${sign}${n} moved in${g.project ? ` from ${g.project}` : ''}`;
    case 'created':
      return `${sign}${n} created`;
    case 'reopened':
      return `${sign}${n} reopened`;
    case 'field':
      return `${sign}${n} ${g.field ? `${g.field} changed` : 'edited'}${g.inferred ? ' (field not in the filter)' : ''}`;
    case 'window':
      return `${sign}${n} ${g.sign < 0 ? 'aged out of' : 'came into'} the filter's date window`;
    case 'gone':
      return `${sign}${n} deleted or no longer readable`;
    case 'hidden':
      return `${sign}${n} ${n === 1 ? 'issue' : 'issues'} you cannot see`;
    default:
      return `${sign}${n} left with no recorded reason`;
  }
}

export function definitionText(d) {
  if (!d || !d.rewritten) return null;
  const parts = [];
  if (d.removed.length) parts.push(`−${d.removed.length} no longer count`);
  if (d.added.length) parts.push(`+${d.added.length} now count`);
  if (!parts.length) parts.push('0 today');
  const what = [...d.clausesAdded.map((c) => `added "${c}"`), ...d.clausesRemoved.map((c) => `dropped "${c}"`)].join(', ');
  return `Filter rewritten${what ? ` (${what})` : ''}: ${parts.join(', ')}`;
}

export function summarySentence(x, { name = 'The number' } = {}) {
  const pieces = x.groups.map(reasonText);
  const def = definitionText(x.definition);
  if (def) pieces.push(def);
  const shift = x.delta === 0 ? 'did not move' : `went from ${x.from} to ${x.to}`;
  const why = pieces.length ? `: ${pieces.join('; ')}` : '';
  return `${name} ${shift} since ${x.baselineAt}${why}.`;
}

export const _test = { whyLeft, whyJoined, changesAfter, plural };
