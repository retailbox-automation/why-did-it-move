// In-memory Jira with the same surface as makeJira(), for tests of service.js and sample.js.
// Understands only the JQL the app and its tests use: top-level AND of project = X,
// statusCategory (!)= Done, labels = x, (labels is EMPTY OR labels not in (x)), id in (...).
import { topLevelClauses } from '../src/lib/jql.js';
import { JiraError } from '../src/lib/jira.js';

function clauseTest(clause) {
  let m;
  if ((m = /^project\s*=\s*"?([A-Z0-9_]+)"?$/i.exec(clause))) return (i) => i.projectKey === m[1].toUpperCase();
  if ((m = /^statusCategory\s*(!=|=)\s*Done$/i.exec(clause))) return m[1] === '=' ? (i) => i.statusCategory === 'done' : (i) => i.statusCategory !== 'done';
  if ((m = /^labels\s*=\s*"?([\w-]+)"?$/i.exec(clause))) return (i) => i.labels.includes(m[1]);
  if ((m = /^labels is EMPTY OR labels not in \(([\w-]+)\)$/i.exec(clause))) return (i) => !i.labels.includes(m[1]);
  if ((m = /^id in \(([\d,\s]+)\)$/i.exec(clause))) {
    const ids = new Set(m[1].split(',').map((s) => s.trim()));
    return (i) => ids.has(i.id);
  }
  throw new JiraError('search', 400, `fake jira does not understand JQL clause: ${clause}`);
}

export function fakeJira({ failOn = {}, foreignProjects = [], hidden = [], lagSearches = 0, clock = () => new Date().toISOString() } = {}) {
  const issues = new Map(); // id -> issue
  const projects = new Map(); // key -> {id, key, name, props}
  const filters = new Map(); // id -> filter
  const boards = new Map();
  const histories = new Map(); // id -> [{created, items}]
  const calls = [];
  let seq = 10000;
  let pseq = 100;
  let lag = lagSearches;
  const hiddenSet = new Set(hidden.map(String));

  for (const key of foreignProjects) projects.set(key, { id: String(pseq++), key, name: `${key} (someone else's)`, props: {} });

  function fail(step) {
    if (failOn[step]) throw new JiraError(step, failOn[step] === true ? 500 : failOn[step], 'forced');
  }
  function log(step, arg) {
    calls.push([step, arg]);
  }
  function addHistory(id, items) {
    if (!histories.has(id)) histories.set(id, []);
    histories.get(id).push({ created: clock(), items });
  }
  function match(jql) {
    const tests = topLevelClauses(jql).map(clauseTest);
    return [...issues.values()].filter((i) => tests.every((t) => t(i))).sort((a, b) => Number(b.id) - Number(a.id));
  }
  function view(i) {
    return { id: i.id, key: i.key, summary: i.summary, status: i.status, statusCategory: i.statusCategory, projectKey: i.projectKey, projectName: projects.get(i.projectKey)?.name || i.projectKey, created: i.created, labels: [...i.labels] };
  }
  function nextKey(projectKey) {
    const n = [...issues.values()].filter((i) => i.projectKey === projectKey).length + [...issues.values()].filter((i) => i.formerKeys.some((k) => k.startsWith(projectKey + '-'))).length + 1;
    return `${projectKey}-${n}`;
  }

  const api = {
    calls,
    issues,
    projects,
    filters,
    boards,
    histories,
    hide(id) {
      hiddenSet.add(String(id));
    },
    // Test helper: create an issue directly.
    seed(projectKey, summary, { labels = [], status = 'To Do', statusCategory = 'new', created = clock() } = {}) {
      const id = String(seq++);
      const i = { id, key: nextKey(projectKey), summary, labels: [...labels], status, statusCategory, projectKey, created, formerKeys: [] };
      issues.set(id, i);
      return i;
    },
    close(id) {
      const i = issues.get(String(id));
      addHistory(i.id, [{ field: 'status', fieldId: 'status', fromString: i.status, toString: 'Done' }]);
      i.status = 'Done';
      i.statusCategory = 'done';
    },

    async myself() {
      return { accountId: 'acc-me', displayName: 'Dana Reviewer' };
    },
    async userName() {
      return 'Dana Reviewer';
    },
    async getFilter(filterId) {
      log('getFilter', filterId);
      fail('getFilter');
      const f = filters.get(String(filterId));
      if (!f) throw new JiraError('filter', 404, 'no filter');
      return { ...f };
    },
    async searchFilters() {
      return [...filters.values()].map((f) => ({ id: f.id, name: f.name, jql: f.jql, ownerName: f.ownerName }));
    },
    async searchAll(jql, { max = 5000 } = {}) {
      log('searchAll', jql);
      fail('search');
      let list = match(jql);
      if (lag > 0) {
        lag--;
        list = list.slice(1);
      }
      return { items: list.slice(0, max).map((i) => ({ id: i.id, key: i.key })), truncated: list.length > max };
    },
    async searchJql(jql, { max = 100 } = {}) {
      log('searchJql', jql);
      return match(jql).sort((a, b) => Number(a.id) - Number(b.id)).slice(0, max).map(view);
    },
    async issuesByIds(ids) {
      const m = new Map();
      for (const id of ids) {
        const i = issues.get(String(id));
        if (i && !hiddenSet.has(i.id)) m.set(i.id, view(i));
      }
      return m;
    },
    async changelogs(ids, since) {
      const m = new Map();
      const t = since ? Date.parse(since) : 0;
      for (const id of ids) m.set(String(id), (histories.get(String(id)) || []).filter((h) => Date.parse(h.created) > t));
      return m;
    },
    async boardsForFilter(filterId) {
      fail('boards');
      return [...boards.values()].filter((b) => String(b.filterId) === String(filterId)).map((b) => ({ id: b.id, name: b.name, type: 'kanban', projectKey: b.projectKey, projectId: projects.get(b.projectKey)?.id || null }));
    },
    async getProject(key) {
      const p = projects.get(key);
      if (!p) throw new JiraError('project', 404, 'no project');
      return { id: p.id, key: p.key, name: p.name };
    },
    async createProject(body) {
      log('createProject', body.key);
      if (projects.has(body.key)) throw new JiraError('project-create', 400, 'key in use');
      const p = { id: String(pseq++), key: body.key, name: body.name, props: {} };
      projects.set(body.key, p);
      return { id: p.id, key: p.key };
    },
    async deleteProject(key) {
      log('deleteProject', key);
      if (!projects.has(key)) throw new JiraError('project-delete', 404, 'no project');
      projects.delete(key);
      for (const [id, i] of issues) if (i.projectKey === key) issues.delete(id);
    },
    async getProjectProperty(key, prop) {
      const p = projects.get(key);
      return p && p.props[prop] ? p.props[prop] : null;
    },
    async setProjectProperty(key, prop, value) {
      log('setProjectProperty', key);
      projects.get(key).props[prop] = value;
    },
    async issueTypes() {
      return [{ id: '10001', name: 'Task', subtask: false }, { id: '10002', name: 'Sub-task', subtask: true }];
    },
    async createIssues(updates) {
      log('createIssues', updates.length);
      const out = [];
      for (const u of updates) {
        const f = u.fields;
        if (!projects.has(f.project.key)) throw new JiraError('bulk-create', 400, 'no project');
        out.push(api.seed(f.project.key, f.summary, { labels: f.labels || [] }));
      }
      return { issues: out.map((i) => ({ id: i.id, key: i.key })) };
    },
    async createIssue(fields) {
      log('createIssue', fields.project.key);
      const i = api.seed(fields.project.key, fields.summary, { labels: fields.labels || [] });
      return { id: i.id, key: i.key };
    },
    async getTransitions() {
      return [{ id: '11', to: { name: 'In Progress', statusCategory: { key: 'indeterminate' } } }, { id: '31', to: { name: 'Done', statusCategory: { key: 'done' } } }];
    },
    async transition(key, id) {
      log('transition', key);
      const i = [...issues.values()].find((x) => x.key === key);
      if (!SAFE_WRITE(i)) throw new Error('write outside a sample project');
      if (String(id) === '31') api.close(i.id);
    },
    async bulkMove(projectId, typeId, keys) {
      log('bulkMove', keys.join(','));
      const target = [...projects.values()].find((p) => p.id === String(projectId));
      for (const key of keys) {
        const i = [...issues.values()].find((x) => x.key === key);
        if (!SAFE_WRITE(i)) throw new Error('write outside a sample project');
        const newKey = nextKey(target.key);
        addHistory(i.id, [{ field: 'project', fieldId: 'project', fromString: projects.get(i.projectKey).name, toString: target.name }, { field: 'Key', fieldId: 'key', fromString: i.key, toString: newKey }]);
        i.formerKeys.push(i.key);
        i.key = newKey;
        i.projectKey = target.key;
      }
      return { taskId: 'task-1' };
    },
    async bulkTask() {
      return { status: 'COMPLETE', progressPercent: 100 };
    },
    async createFilter(body) {
      log('createFilter', body.name);
      const id = String(pseq++);
      filters.set(id, { id, name: body.name, description: body.description || '', jql: body.jql, ownerId: 'acc-me', ownerName: 'Dana Reviewer', viewUrl: null });
      return { id };
    },
    async updateFilter(id, body) {
      log('updateFilter', id);
      const f = filters.get(String(id));
      Object.assign(f, body);
    },
    async deleteFilter(id) {
      log('deleteFilter', id);
      filters.delete(String(id));
    },
    async createBoard(body) {
      log('createBoard', body.name);
      fail('createBoard');
      const id = pseq++;
      boards.set(id, { id, name: body.name, filterId: String(body.filterId), projectKey: body.location.type === 'project' ? body.location.projectKeyOrId : null });
      return { id, name: body.name };
    },
    async deleteBoard(id) {
      log('deleteBoard', id);
      boards.delete(id);
    }
  };
  // Sample writes must only touch issues in projects that carry the sample marker.
  function SAFE_WRITE(i) {
    return Boolean(i && projects.get(i.projectKey) && projects.get(i.projectKey).props['wdim-sample']);
  }
  return api;
}
