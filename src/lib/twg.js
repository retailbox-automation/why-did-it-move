// Teamwork Graph reads (Preview API, curated queries only — raw Cypher is closed to new apps).
// Curated queries cap `first` at 25; more returns an error (curated-queries doc, Pagination and limits).
// Must run as the user: asApp() does not return graph data. A missing scope gives an empty
// result with no error, so callers get an explicit `state` and must show it, not hide it.

const TEAMS_BY_SPACE = `query whyDidItMove_teamsBySpace($spaceAri: ID!) {
  atlassianTeamsBySpace(spaceAri: $spaceAri, first: 5) {
    edges { node { __typename ... on AtlassianTeam { id displayName } } }
  }
}`;

export function spaceAri(cloudId, projectId) {
  return `ari:cloud:jira:${cloudId}:project/${projectId}`;
}

export function makeTwg(requestTeamworkGraph) {
  async function run(query, variables) {
    const res = await requestTeamworkGraph(query, variables);
    const json = await res.json();
    if (json && json.errors && json.errors.length) {
      throw new Error(`teamwork graph: ${json.errors.map((e) => e.message).join('; ').slice(0, 300)}`);
    }
    return (json && json.data) || {};
  }

  return {
    async teamsForProject(cloudId, projectId) {
      try {
        const data = await run(TEAMS_BY_SPACE, { spaceAri: spaceAri(cloudId, projectId) });
        const edges = (data.atlassianTeamsBySpace && data.atlassianTeamsBySpace.edges) || [];
        const teams = edges.map((e) => e.node).filter((n) => n && n.displayName).map((n) => ({ id: n.id, name: n.displayName }));
        return { state: teams.length ? 'ok' : 'empty', teams };
      } catch (e) {
        return { state: 'error', teams: [], error: String(e.message || e) };
      }
    }
  };
}
