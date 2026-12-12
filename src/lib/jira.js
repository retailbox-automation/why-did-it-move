// Thin Jira Cloud REST client. Transport (asUser().requestJira / asApp().requestJira) and the
// `route` tag are injected, so tests run without Forge.

export class JiraError extends Error {
  constructor(step, status, body) {
    super(`${step}: HTTP ${status} ${String(body || '').slice(0, 300)}`);
    this.step = step;
    this.status = status;
  }
}

export const ISSUE_FIELDS = ['summary', 'status', 'project', 'created', 'labels'];

export function normalizeIssue(raw) {
  const f = raw.fields || {};
  return {
    id: String(raw.id),
    key: raw.key,
    summary: f.summary || '',
    status: f.status ? f.status.name : null,
    statusCategory: f.status && f.status.statusCategory ? f.status.statusCategory.key : null,
    projectKey: f.project ? f.project.key : null,
    projectName: f.project ? f.project.name : null,
    created: f.created || null,
    labels: f.labels || []
  };
}

function chunks(list, n) {
  const out = [];
  for (let i = 0; i < list.length; i += n) out.push(list.slice(i, i + n));
  return out;
}

export function makeJira(request, route) {
  async function call(step, path, options = {}) {
    const res = await request(path, {
      ...options,
      headers: { Accept: 'application/json', ...(options.body ? { 'Content-Type': 'application/json' } : {}), ...(options.headers || {}) }
    });
    const text = await res.text();
    if (!res.ok) throw new JiraError(step, res.status, text);
    return text ? JSON.parse(text) : null;
  }

  const api = {
    call,

    async myself() {
      return call('myself', route`/rest/api/3/myself`);
    },

    async userName(accountId) {
      const u = await call('user', route`/rest/api/3/user?accountId=${accountId}`);
      return u.displayName || null;
    },

    async findUsers(query) {
      const list = await call('user-search', route`/rest/api/3/user/search?query=${query}&maxResults=5`);
      return (list || []).filter((u) => u.accountType === 'atlassian' && u.active !== false).map((u) => ({ accountId: u.accountId, displayName: u.displayName }));
    },

    // A saved filter: its JQL, name and owner.
    async getFilter(filterId) {
      const f = await call('filter', route`/rest/api/3/filter/${filterId}?expand=jql,owner`);
      return {
        id: String(f.id),
        name: f.name,
        jql: f.jql || '',
        description: f.description || '',
        ownerId: f.owner ? f.owner.accountId : null,
        ownerName: f.owner ? f.owner.displayName : null,
        viewUrl: f.viewUrl || null
      };
    },

    // Filters the caller can see, by name (for the widget settings).
    async searchFilters(name = '', max = 20) {
      const r = await call('filter-search', route`/rest/api/3/filter/search?filterName=${name}&expand=jql,owner&maxResults=${max}&orderBy=name`);
      return (r.values || []).map((f) => ({ id: String(f.id), name: f.name, jql: f.jql || '', ownerName: f.owner ? f.owner.displayName : null }));
    },

    // Every issue of a JQL query as {id, key}; stops at `max` and says so.
    async searchAll(jql, { max = 5000 } = {}) {
      const items = [];
      let nextPageToken;
      do {
        const body = { jql, maxResults: 100, fields: ['project'] };
        if (nextPageToken) body.nextPageToken = nextPageToken;
        const page = await call('search', route`/rest/api/3/search/jql`, { method: 'POST', body: JSON.stringify(body) });
        for (const raw of page.issues || []) items.push({ id: String(raw.id), key: raw.key });
        nextPageToken = page.nextPageToken;
      } while (nextPageToken && items.length < max);
      return { items: items.slice(0, max), truncated: Boolean(nextPageToken) || items.length > max };
    },

    async searchJql(jql, { fields = ISSUE_FIELDS, max = 100 } = {}) {
      const page = await call('search', route`/rest/api/3/search/jql`, {
        method: 'POST',
        body: JSON.stringify({ jql, maxResults: Math.min(max, 100), fields })
      });
      return (page.issues || []).map(normalizeIssue);
    },

    // Current state of issues by id (ids are stable when an issue moves to another project).
    async issuesByIds(ids) {
      const info = new Map();
      for (const part of chunks([...new Set(ids.map(String))].filter((x) => /^\d+$/.test(x)), 100)) {
        const page = await call('search-ids', route`/rest/api/3/search/jql`, {
          method: 'POST',
          body: JSON.stringify({ jql: `id in (${part.join(',')})`, maxResults: 100, fields: ISSUE_FIELDS })
        });
        for (const raw of page.issues || []) info.set(String(raw.id), normalizeIssue(raw));
      }
      return info;
    },

    // Changelogs of up to 1000 issues per request, oldest first; only histories after `since`.
    async changelogs(ids, since) {
      const out = new Map();
      const t = since ? Date.parse(since) : 0;
      for (const part of chunks([...new Set(ids.map(String))], 1000)) {
        let nextPageToken;
        let pages = 0;
        do {
          const body = { issueIdsOrKeys: part, maxResults: 1000 };
          if (nextPageToken) body.nextPageToken = nextPageToken;
          const r = await call('changelog', route`/rest/api/3/changelog/bulkfetch`, { method: 'POST', body: JSON.stringify(body) });
          for (const log of r.issueChangeLogs || []) {
            const id = String(log.issueId);
            if (!out.has(id)) out.set(id, []);
            for (const h of log.changeHistories || []) {
              const created = typeof h.created === 'number' ? new Date(h.created).toISOString() : h.created;
              if (Date.parse(created) > t) out.get(id).push({ created, items: h.items || [] });
            }
          }
          nextPageToken = r.nextPageToken;
          pages++;
        } while (nextPageToken && pages < 50);
      }
      return out;
    },

    // Which of these issues can this user browse? Called as the app, for callers where asUser() is not
    // available (Rovo MCP tools): issues the user may not see are counted but never named.
    async browsableIds(accountId, ids) {
      const ok = new Set();
      const numeric = [...new Set(ids.map(String))].filter((x) => /^\d+$/.test(x));
      for (const part of chunks(numeric, 1000)) {
        const r = await call('permissions', route`/rest/api/3/permissions/check`, {
          method: 'POST',
          body: JSON.stringify({ accountId, projectPermissions: [{ issues: part.map(Number), permissions: ['BROWSE_PROJECTS'] }] })
        });
        for (const p of (r && r.projectPermissions) || []) {
          if (p.permission && p.permission !== 'BROWSE_PROJECTS') continue;
          for (const id of p.issues || []) ok.add(String(id));
        }
      }
      return ok;
    },

    async boardsForFilter(filterId) {
      const r = await call('boards', route`/rest/agile/1.0/board?filterId=${filterId}&maxResults=20`);
      return (r.values || []).map((b) => ({
        id: b.id,
        name: b.name,
        type: b.type,
        projectKey: b.location ? b.location.projectKey : null,
        projectId: b.location ? String(b.location.projectId || '') : null,
        projectName: b.location ? b.location.projectName || b.location.displayName : null
      }));
    },

    // ---- writes used only by the sample story (guarded by sample.js) ----
    async getProject(key) {
      return call('project', route`/rest/api/3/project/${key}`);
    },
    async createProject(body) {
      return call('project-create', route`/rest/api/3/project`, { method: 'POST', body: JSON.stringify(body) });
    },
    async deleteProject(key) {
      return call('project-delete', route`/rest/api/3/project/${key}?enableUndo=false`, { method: 'DELETE' });
    },
    async getProjectProperty(key, prop) {
      try {
        const r = await call('project-property', route`/rest/api/3/project/${key}/properties/${prop}`);
        return r ? r.value : null;
      } catch (e) {
        if (e.status === 404) return null;
        throw e;
      }
    },
    async setProjectProperty(key, prop, value) {
      return call('project-property-set', route`/rest/api/3/project/${key}/properties/${prop}`, { method: 'PUT', body: JSON.stringify(value) });
    },
    async issueTypes(projectKey) {
      const r = await call('createmeta', route`/rest/api/3/issue/createmeta/${projectKey}/issuetypes`);
      return r.issueTypes || r.values || [];
    },
    async createIssues(issueUpdates) {
      return call('bulk-create', route`/rest/api/3/issue/bulk`, { method: 'POST', body: JSON.stringify({ issueUpdates }) });
    },
    async createIssue(fields) {
      return call('create', route`/rest/api/3/issue`, { method: 'POST', body: JSON.stringify({ fields }) });
    },
    async getTransitions(key) {
      const r = await call('transitions', route`/rest/api/3/issue/${key}/transitions`);
      return r.transitions || [];
    },
    async transition(key, transitionId) {
      return call('transition', route`/rest/api/3/issue/${key}/transitions`, { method: 'POST', body: JSON.stringify({ transition: { id: String(transitionId) } }) });
    },
    async bulkMove(targetProjectId, issueTypeId, issueKeys) {
      const mapping = {};
      mapping[`${targetProjectId},${issueTypeId}`] = { issueIdsOrKeys: issueKeys, inferFieldDefaults: true, inferStatusDefaults: true, inferSubtaskTypeDefault: true, inferClassificationDefaults: true };
      return call('bulk-move', route`/rest/api/3/bulk/issues/move`, { method: 'POST', body: JSON.stringify({ sendBulkNotification: false, targetToSourcesMapping: mapping }) });
    },
    async bulkTask(taskId) {
      return call('bulk-task', route`/rest/api/3/bulk/queue/${taskId}`);
    },
    async createFilter(body) {
      return call('filter-create', route`/rest/api/3/filter`, { method: 'POST', body: JSON.stringify(body) });
    },
    async updateFilter(filterId, body) {
      return call('filter-update', route`/rest/api/3/filter/${filterId}`, { method: 'PUT', body: JSON.stringify(body) });
    },
    async deleteFilter(filterId) {
      return call('filter-delete', route`/rest/api/3/filter/${filterId}`, { method: 'DELETE' });
    },
    async createBoard(body) {
      return call('board-create', route`/rest/agile/1.0/board`, { method: 'POST', body: JSON.stringify(body) });
    },
    async deleteBoard(boardId) {
      return call('board-delete', route`/rest/agile/1.0/board/${boardId}`, { method: 'DELETE' });
    }
  };
  return api;
}
