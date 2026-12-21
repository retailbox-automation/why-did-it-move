// Metric definitions and filter snapshots in Forge SQL (MySQL-compatible, hosted by Atlassian).
// A snapshot row is a run: the same JQL and the same set of issues observed from taken_at to
// last_seen_at. A new row is written only when the JQL or the set differs, so hourly snapshots of
// a quiet filter cost one UPDATE, not one row per hour.
import { createHash } from 'node:crypto';

export const MIGRATIONS = [
  [
    'v001_create_metric',
    `CREATE TABLE IF NOT EXISTS wdim_metric (
      filter_id VARCHAR(32) NOT NULL PRIMARY KEY,
      name VARCHAR(255) NOT NULL,
      jql TEXT,
      filter_name VARCHAR(255),
      filter_owner VARCHAR(255),
      definition TEXT,
      definition_owner_id VARCHAR(128),
      definition_owner_name VARCHAR(255),
      definition_link VARCHAR(1024),
      sample TINYINT NOT NULL DEFAULT 0,
      created_at DATETIME(3) NOT NULL,
      updated_at DATETIME(3) NOT NULL
    )`
  ],
  [
    'v002_create_snapshot',
    `CREATE TABLE IF NOT EXISTS wdim_snapshot (
      id VARCHAR(96) NOT NULL PRIMARY KEY,
      filter_id VARCHAR(32) NOT NULL,
      taken_at DATETIME(3) NOT NULL,
      last_seen_at DATETIME(3) NOT NULL,
      jql TEXT NOT NULL,
      item_count INT NOT NULL,
      items MEDIUMTEXT NOT NULL,
      fingerprint VARCHAR(64) NOT NULL,
      source VARCHAR(16) NOT NULL,
      INDEX wdim_snapshot_filter_time (filter_id, taken_at)
    )`
  ],
  ['v003_filter_owner_id', 'ALTER TABLE wdim_metric ADD COLUMN IF NOT EXISTS filter_owner_id VARCHAR(128)']
];

export function fingerprint(jql, items) {
  const ids = items.map((i) => String(i.id)).sort();
  return createHash('sha256').update(String(jql)).update('\n').update(ids.join(',')).digest('hex');
}

export function encodeItems(items) {
  return items.map((i) => `${i.id}:${i.key}`).join(',');
}

export function decodeItems(text) {
  if (!text) return [];
  return String(text).split(',').filter(Boolean).map((pair) => {
    const at = pair.indexOf(':');
    return { id: pair.slice(0, at), key: pair.slice(at + 1) };
  });
}

// MySQL DATETIME(3) wants "YYYY-MM-DD HH:MM:SS.mmm" (UTC here); rows come back as strings.
export function toSqlTime(iso) {
  return new Date(iso).toISOString().replace('T', ' ').replace('Z', '');
}

export function fromSqlTime(v) {
  if (!v) return null;
  if (v instanceof Date) return v.toISOString();
  const s = String(v);
  if (/Z$|[+-]\d\d:\d\d$/.test(s)) return new Date(s).toISOString();
  return new Date(s.replace(' ', 'T') + 'Z').toISOString();
}

function metricRow(r) {
  if (!r) return null;
  return {
    filterId: String(r.filter_id),
    name: r.name,
    jql: r.jql,
    filterName: r.filter_name,
    filterOwnerId: r.filter_owner_id || null,
    definition: r.definition || '',
    definitionOwnerId: r.definition_owner_id || null,
    definitionLink: r.definition_link || null,
    sample: Boolean(Number(r.sample)),
    createdAt: fromSqlTime(r.created_at),
    updatedAt: fromSqlTime(r.updated_at)
  };
}

function snapshotRow(r, withItems = true) {
  if (!r) return null;
  return {
    id: r.id,
    filterId: String(r.filter_id),
    takenAt: fromSqlTime(r.taken_at),
    lastSeenAt: fromSqlTime(r.last_seen_at),
    jql: r.jql,
    count: Number(r.item_count),
    fingerprint: r.fingerprint,
    source: r.source,
    ...(withItems ? { items: decodeItems(r.items) } : {})
  };
}

// `sql` is the @forge/sql default export (prepare/bindParams/execute); injected for tests.
export function makeSqlStore(sql) {
  async function run(query, ...params) {
    const st = sql.prepare(query);
    const r = params.length ? await st.bindParams(...params).execute() : await st.execute();
    return r.rows;
  }

  return {
    // DML belongs outside Forge's DDL runner. Safe to retry after an interrupted upgrade.
    async clearLegacyOwnerNames() {
      await run(`UPDATE wdim_metric SET filter_owner = NULL, definition_owner_name = NULL
                 WHERE filter_owner IS NOT NULL OR definition_owner_name IS NOT NULL`);
    },

    async getMetric(filterId) {
      const rows = await run('SELECT * FROM wdim_metric WHERE filter_id = ?', String(filterId));
      return metricRow(rows[0]);
    },

    async listMetrics() {
      const rows = await run('SELECT * FROM wdim_metric ORDER BY name');
      return rows.map(metricRow);
    },

    async saveMetric(m, now = new Date().toISOString()) {
      const existing = await this.getMetric(m.filterId);
      if (existing) {
        // Only write supplied fields. A refresh can race a definition edit and vice versa.
        const columns = { name: 'name', jql: 'jql', filterName: 'filter_name', filterOwnerId: 'filter_owner_id',
          definition: 'definition', definitionOwnerId: 'definition_owner_id', definitionLink: 'definition_link', sample: 'sample' };
        const fields = Object.keys(columns).filter(key => m[key] !== undefined);
        const assignments = fields.map(key => `${columns[key]} = ?`).concat('updated_at = ?');
        const values = fields.map(key => key === 'sample' ? Number(Boolean(m[key])) : m[key]);
        await run(`UPDATE wdim_metric SET ${assignments.join(', ')} WHERE filter_id = ?`,
          ...values, toSqlTime(now), String(m.filterId));
      } else {
        await run(
          `INSERT INTO wdim_metric (filter_id, name, jql, filter_name, filter_owner_id, definition, definition_owner_id,
           definition_link, sample, created_at, updated_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
          String(m.filterId), m.name || m.filterName || `Filter ${m.filterId}`, m.jql || null, m.filterName || null, m.filterOwnerId || null,
          m.definition || '', m.definitionOwnerId || null, m.definitionLink || null, m.sample ? 1 : 0, toSqlTime(now), toSqlTime(now)
        );
      }
      return this.getMetric(m.filterId);
    },

    async deleteMetric(filterId) {
      await run('DELETE FROM wdim_snapshot WHERE filter_id = ?', String(filterId));
      await run('DELETE FROM wdim_metric WHERE filter_id = ?', String(filterId));
    },

    async latestSnapshot(filterId) {
      const rows = await run('SELECT * FROM wdim_snapshot WHERE filter_id = ? ORDER BY taken_at DESC LIMIT 1', String(filterId));
      return snapshotRow(rows[0]);
    },

    async earliestSnapshot(filterId) {
      const rows = await run('SELECT * FROM wdim_snapshot WHERE filter_id = ? ORDER BY taken_at ASC LIMIT 1', String(filterId));
      return snapshotRow(rows[0]);
    },

    // The run that was current at `at` (taken at or before it).
    async snapshotAt(filterId, at) {
      const rows = await run('SELECT * FROM wdim_snapshot WHERE filter_id = ? AND taken_at <= ? ORDER BY taken_at DESC LIMIT 1', String(filterId), toSqlTime(at));
      return snapshotRow(rows[0]);
    },

    async listSnapshots(filterId, { since = null, limit = 500 } = {}) {
      const rows = since
        ? await run(`SELECT id, filter_id, taken_at, last_seen_at, jql, item_count, fingerprint, source FROM wdim_snapshot WHERE filter_id = ? AND last_seen_at >= ? ORDER BY taken_at ASC LIMIT ${Number(limit)}`, String(filterId), toSqlTime(since))
        : await run(`SELECT id, filter_id, taken_at, last_seen_at, jql, item_count, fingerprint, source FROM wdim_snapshot WHERE filter_id = ? ORDER BY taken_at ASC LIMIT ${Number(limit)}`, String(filterId));
      return rows.map((r) => snapshotRow(r, false));
    },

    async recordSnapshot(filterId, { jql, items, at, source }) {
      const fp = fingerprint(jql, items);
      const last = await this.latestSnapshot(filterId);
      if (last && last.fingerprint === fp) {
        await run('UPDATE wdim_snapshot SET last_seen_at = ? WHERE id = ?', toSqlTime(at), last.id);
        return { ...last, lastSeenAt: new Date(at).toISOString(), items, written: false };
      }
      const id = `${filterId}:${new Date(at).toISOString()}`;
      await run(
        'INSERT INTO wdim_snapshot (id, filter_id, taken_at, last_seen_at, jql, item_count, items, fingerprint, source) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)',
        id, String(filterId), toSqlTime(at), toSqlTime(at), jql, items.length, encodeItems(items), fp, source
      );
      return { id, filterId: String(filterId), takenAt: new Date(at).toISOString(), lastSeenAt: new Date(at).toISOString(), jql, count: items.length, items, fingerprint: fp, source, written: true };
    }
  };
}

// In-memory store with the same surface, for tests and dry runs.
export function makeMemoryStore() {
  const metrics = new Map();
  const snaps = [];
  const byTime = (a, b) => Date.parse(a.takenAt) - Date.parse(b.takenAt);
  return {
    _snaps: snaps,
    async getMetric(filterId) {
      const m = metrics.get(String(filterId));
      return m ? { ...m } : null;
    },
    async listMetrics() {
      return [...metrics.values()].sort((a, b) => a.name.localeCompare(b.name)).map((m) => ({ ...m }));
    },
    async saveMetric(m, now = new Date().toISOString()) {
      const id = String(m.filterId);
      const prev = metrics.get(id);
      const next = prev
        ? { ...prev, ...Object.fromEntries(Object.entries(m).filter(([key, v]) => Object.hasOwn(prev, key) && v !== undefined)), filterId: id, updatedAt: now }
        : { filterId: id, name: m.name || m.filterName || `Filter ${id}`, jql: m.jql || null, filterName: m.filterName || null, filterOwnerId: m.filterOwnerId || null, definition: m.definition || '', definitionOwnerId: m.definitionOwnerId || null, definitionLink: m.definitionLink || null, sample: Boolean(m.sample), createdAt: now, updatedAt: now };
      metrics.set(id, next);
      return { ...next };
    },
    async deleteMetric(filterId) {
      metrics.delete(String(filterId));
      for (let i = snaps.length - 1; i >= 0; i--) if (snaps[i].filterId === String(filterId)) snaps.splice(i, 1);
    },
    async latestSnapshot(filterId) {
      const s = snaps.filter((x) => x.filterId === String(filterId)).sort(byTime);
      return s.length ? { ...s[s.length - 1] } : null;
    },
    async earliestSnapshot(filterId) {
      const s = snaps.filter((x) => x.filterId === String(filterId)).sort(byTime);
      return s.length ? { ...s[0] } : null;
    },
    async snapshotAt(filterId, at) {
      const s = snaps.filter((x) => x.filterId === String(filterId) && Date.parse(x.takenAt) <= Date.parse(at)).sort(byTime);
      return s.length ? { ...s[s.length - 1] } : null;
    },
    async listSnapshots(filterId, { since = null } = {}) {
      return snaps
        .filter((x) => x.filterId === String(filterId) && (!since || Date.parse(x.lastSeenAt) >= Date.parse(since)))
        .sort(byTime)
        .map(({ items, ...rest }) => ({ ...rest }));
    },
    async recordSnapshot(filterId, { jql, items, at, source }) {
      const fp = fingerprint(jql, items);
      const last = await this.latestSnapshot(filterId);
      const iso = new Date(at).toISOString();
      if (last && last.fingerprint === fp) {
        const row = snaps.find((x) => x.id === last.id);
        row.lastSeenAt = iso;
        return { ...row, written: false };
      }
      const row = { id: `${filterId}:${iso}`, filterId: String(filterId), takenAt: iso, lastSeenAt: iso, jql, count: items.length, items: items.map((i) => ({ id: String(i.id), key: i.key })), fingerprint: fp, source };
      snaps.push(row);
      return { ...row, written: true };
    }
  };
}
