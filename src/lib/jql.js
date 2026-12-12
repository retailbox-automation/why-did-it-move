// Small JQL helpers. Not a JQL parser: enough to show which top-level clauses of a saved filter
// differ between two snapshots, which fields a filter reads, and whether it depends on time.

function stripOrderBy(jql) {
  const s = String(jql || '');
  const m = /\border\s+by\b/i.exec(maskQuoted(s));
  return (m ? s.slice(0, m.index) : s).trim();
}

// Replaces the inside of quoted strings with underscores so keyword searches skip them.
function maskQuoted(s) {
  let out = '';
  let quote = null;
  for (let i = 0; i < s.length; i++) {
    const c = s[i];
    if (quote) {
      if (c === '\\' && i + 1 < s.length) {
        out += '__';
        i++;
        continue;
      }
      if (c === quote) {
        quote = null;
        out += c;
      } else out += '_';
    } else {
      if (c === '"' || c === "'") quote = c;
      out += c;
    }
  }
  return out;
}

// Splits a JQL query on top-level AND (outside quotes and parentheses).
export function topLevelClauses(jql) {
  const s = stripOrderBy(jql);
  if (!s) return [];
  const masked = maskQuoted(s);
  const parts = [];
  let depth = 0;
  let start = 0;
  for (let i = 0; i < masked.length; i++) {
    const c = masked[i];
    if (c === '(') depth++;
    else if (c === ')') depth = Math.max(0, depth - 1);
    else if (depth === 0 && /\s/.test(c)) {
      const m = /^\s+and\s+/i.exec(masked.slice(i));
      if (m) {
        parts.push(s.slice(start, i));
        i += m[0].length - 1;
        start = i + 1;
      }
    }
  }
  parts.push(s.slice(start));
  return parts.map(normalizeClause).filter(Boolean);
}

export function normalizeClause(clause) {
  let c = String(clause || '').trim().replace(/\s+/g, ' ');
  // Drop one pair of wrapping parentheses: "(a OR b)" and "a OR b" are the same clause.
  while (c.startsWith('(') && c.endsWith(')') && balanced(c.slice(1, -1))) c = c.slice(1, -1).trim();
  return c;
}

function balanced(s) {
  const m = maskQuoted(s);
  let d = 0;
  for (const ch of m) {
    if (ch === '(') d++;
    if (ch === ')') d--;
    if (d < 0) return false;
  }
  return d === 0;
}

function clauseKey(c) {
  // Keywords and field names are case-insensitive in JQL; quoted values are compared as typed.
  const masked = maskQuoted(c);
  let out = '';
  for (let i = 0; i < c.length; i++) out += masked[i] === '_' && c[i] !== '_' ? c[i] : c[i].toLowerCase();
  return out.replace(/\s*(!=|>=|<=|!~|=|~|>|<)\s*/g, ' $1 ').replace(/\s+/g, ' ').trim();
}

// Which top-level clauses were taken out of / put into the filter. Same JQL → both empty.
export function diffJql(oldJql, newJql) {
  const a = topLevelClauses(oldJql);
  const b = topLevelClauses(newJql);
  const ak = new Set(a.map(clauseKey));
  const bk = new Set(b.map(clauseKey));
  return {
    same: clauseKey(stripOrderBy(oldJql)) === clauseKey(stripOrderBy(newJql)),
    removed: a.filter((c) => !bk.has(clauseKey(c))),
    added: b.filter((c) => !ak.has(clauseKey(c)))
  };
}

// Lower-case field names a filter reads, e.g. ["project", "statuscategory", "labels"].
export function jqlFields(jql) {
  const original = stripOrderBy(jql);
  const masked = maskQuoted(original);
  const out = new Set();
  // Matched on the masked text (quoted values are underscores there), read from the original.
  const re = /(^|[\s(])("_+"|cf\[\d+\]|[a-z][\w.]*)\s*(!=|>=|<=|!~|=|~|>|<|not\s+in\b|in\b|is\s+not\b|is\b|was\b|changed\b)/gi;
  let m;
  while ((m = re.exec(masked))) {
    const at = m.index + m[1].length;
    let name = original.slice(at, at + m[2].length).toLowerCase();
    if (name.startsWith('"')) name = name.slice(1, -1);
    if (!['and', 'or', 'not', 'order'].includes(name)) out.add(name);
  }
  return [...out];
}

// True when the same filter can return a different set with no edit to any issue:
// relative dates (-7d, startOfWeek()), now(), currentUser() and similar functions.
export function dependsOnTime(jql) {
  const masked = maskQuoted(stripOrderBy(jql));
  return /(["']?)-\s*\d+\s*[wdhm]\1(?![\w])/i.test(masked) ||
    /\b(now|startof(day|week|month|year)|endof(day|week|month|year)|opensprints|closedsprints|futuresprints|currentuser|membersof|lastlogin|currentlogin)\s*\(/i.test(masked);
}

// Field names as Jira writes them in changelogs, mapped to the names used in JQL.
const CHANGELOG_TO_JQL = {
  status: ['status', 'statuscategory', 'resolution'],
  resolution: ['resolution', 'resolved', 'statuscategory'],
  project: ['project'],
  labels: ['labels'],
  component: ['component', 'components'],
  'fix version': ['fixversion', 'fixversions'],
  version: ['affectedversion', 'affectedversions'],
  assignee: ['assignee'],
  reporter: ['reporter'],
  priority: ['priority'],
  issuetype: ['issuetype', 'type'],
  sprint: ['sprint'],
  'epic link': ['parent', '"epic link"', 'epic link'],
  parent: ['parent'],
  team: ['team'],
  duedate: ['duedate', 'due'],
  key: ['key', 'issuekey', 'project']
};

export function changelogFieldInJql(field, fieldId, fields) {
  const f = String(field || '').toLowerCase();
  const id = String(fieldId || '').toLowerCase();
  const names = new Set([f, id, ...(CHANGELOG_TO_JQL[f] || []), ...(CHANGELOG_TO_JQL[id] || [])]);
  const m = /^customfield_(\d+)$/.exec(id);
  if (m) names.add(`cf[${m[1]}]`);
  return fields.some((x) => names.has(x));
}
