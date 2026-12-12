// Shared view of one explained number, used by the new-dashboard widget and the classic gadget.
// Technical layout until the design is picked (images first, rule of the team); data is final.
import React, { useEffect, useState } from 'react';
import { Badge, Box, Button, Code, Heading, Inline, Label, Link, Lozenge, SectionMessage, Select, Spinner, Stack, Text, TextArea, Textfield, Strong } from '@forge/react';
import { invoke } from '@forge/bridge';

function when(iso) {
  if (!iso) return '';
  const d = new Date(iso);
  return d.toLocaleString(undefined, { weekday: 'short', day: 'numeric', month: 'short', hour: '2-digit', minute: '2-digit' });
}

function signed(n) {
  return n > 0 ? `+${n}` : n < 0 ? `−${Math.abs(n)}` : '0';
}

function IssueLinks({ items }) {
  const shown = items.filter((i) => !i.hidden && i.key).slice(0, 6);
  const more = items.length - shown.length;
  if (!shown.length) return null;
  return (
    <Inline space="space.075" shouldWrap>
      {shown.map((i) => (
        <Link key={i.id} href={`/browse/${i.key}`}>{i.detail && i.detail.includes('→') && i.baselineKey && i.baselineKey !== i.key ? `${i.baselineKey} → ${i.key}` : i.key}</Link>
      ))}
      {more > 0 ? <Text size="small">and {more} more</Text> : null}
    </Inline>
  );
}

export function Explanation({ filterId, baseline }) {
  const [data, setData] = useState(null);
  const [error, setError] = useState(null);
  const [busy, setBusy] = useState(false);
  const [nonce, setNonce] = useState(0);

  useEffect(() => {
    let live = true;
    setData(null);
    setError(null);
    invoke('getWidget', { filterId, baseline })
      .then((r) => live && setData(r))
      .catch((e) => live && setError(String((e && e.message) || e)));
    return () => {
      live = false;
    };
  }, [filterId, baseline, nonce]);

  async function snapshotNow() {
    setBusy(true);
    try {
      await invoke('snapshotNow', { filterId });
    } finally {
      setBusy(false);
      setNonce(nonce + 1);
    }
  }

  if (error) return <SectionMessage appearance="error"><Text>{error}</Text></SectionMessage>;
  if (!data) return <Inline space="space.100"><Spinner size="small" /><Text>Reading the filter and its history…</Text></Inline>;
  if (!data.ok) {
    return (
      <SectionMessage appearance={data.state === 'unconfigured' ? 'information' : 'error'} title={data.state === 'unconfigured' ? 'Pick a saved filter' : 'Could not explain this number'}>
        <Text>{data.error}</Text>
      </SectionMessage>
    );
  }

  const x = data.explanation;
  const d = x && x.definition;
  return (
    <Stack space="space.150">
      <Inline spread="space-between" alignBlock="center">
        <Heading size="small">{data.name}</Heading>
        {data.sample ? <Lozenge appearance="new">sample</Lozenge> : null}
      </Inline>

      {x ? (
        <Inline space="space.150" alignBlock="baseline">
          <Heading size="xlarge">{String(x.to)}</Heading>
          <Text>{x.from} → {x.to}</Text>
          <Badge appearance={x.delta < 0 ? 'removed' : x.delta > 0 ? 'added' : 'default'}>{signed(x.delta)}</Badge>
          <Text size="small">since {when(x.since)}</Text>
        </Inline>
      ) : (
        <Inline space="space.150" alignBlock="baseline">
          <Heading size="xlarge">{String(data.count)}</Heading>
          <Text size="small">
            {data.state === 'steady' ? `Did not move since ${when(data.steadySince)}` : `History starts ${when(data.historySince)} — the next snapshot will show what moves`}
          </Text>
        </Inline>
      )}

      {x ? (
        <Stack space="space.100">
          <Text><Strong>Why?</Strong></Text>
          {x.groups.map((g) => (
            <Stack key={`${g.reason}${g.project || ''}${g.field || ''}${g.sign}`} space="space.050">
              <Text>{g.text}</Text>
              <IssueLinks items={g.items} />
            </Stack>
          ))}
          {d && d.rewritten ? (
            <SectionMessage appearance="warning" title={d.text}>
              <Stack space="space.075">
                {d.window ? <Text size="small">Between {when(d.window.after)} and {when(d.window.before)}. Jira does not record who edits a filter; the filter owner is {data.filter.ownerName || 'unknown'}.</Text> : null}
                {d.clausesAdded.map((c) => <Text key={`a${c}`} size="small">added: <Code>{c}</Code></Text>)}
                {d.clausesRemoved.map((c) => <Text key={`r${c}`} size="small">dropped: <Code>{c}</Code></Text>)}
                {d.unmeasured ? <Text size="small">The old JQL no longer runs ({d.oldJqlError}); its effect could not be measured.</Text> : <IssueLinks items={[...d.removed, ...d.added]} />}
              </Stack>
            </SectionMessage>
          ) : null}
          <Text size="small">
            {x.check.ok ? 'Reasons add up: ' : 'Reasons do NOT add up: '}
            {[...x.groups.map((g) => signed(g.sign * g.count)), ...(d && d.rewritten ? [signed(d.net)] : [])].join(' ')} = {signed(x.check.sum)}
            {x.check.ok ? '' : ` (shift ${signed(x.delta)})`}
          </Text>
        </Stack>
      ) : null}

      <Box>
        <Stack space="space.050">
          <Text><Strong>Definition</Strong>{data.definition.ownerName ? ` · owner ${data.definition.ownerName}` : ''}</Text>
          <Text>{data.definition.text || 'No written definition yet — add one in the widget settings.'}</Text>
          {data.definition.link ? <Link href={data.definition.link} openNewTab>Where it is described</Link> : null}
          <Text size="small">Filter “{data.filter.name}” · owner {data.filter.ownerName || 'unknown'}</Text>
        </Stack>
      </Box>

      {data.boards && data.boards.list.length ? (
        <Text size="small">
          Used by {data.boards.list.map((b) => b.name).join(', ')}
          {data.teams && data.teams.list.length ? ` · teams: ${data.teams.list.map((t) => t.name).join(', ')}` : data.teams && data.teams.state === 'empty' ? ' · no team linked in Teamwork Graph' : ''}
        </Text>
      ) : null}

      <Inline space="space.100" alignBlock="center">
        <Button appearance="subtle" isDisabled={busy} onClick={snapshotNow}>{busy ? 'Taking a snapshot…' : 'Snapshot now'}</Button>
        <Text size="small">Snapshots every hour since {when(data.historySince)}{data.truncated ? ' · only the first 5,000 work items are tracked' : ''}</Text>
      </Inline>
    </Stack>
  );
}

// Settings shared by the widget and the gadget: filter, period, and the written definition.
// `config` = {filterId, baseline}; `onConfig(next)` stores it (widget: live; gadget: on Save).
export function SettingsForm({ config, onConfig }) {
  const [query, setQuery] = useState('');
  const [filters, setFilters] = useState([]);
  const [definition, setDefinition] = useState('');
  const [name, setName] = useState('');
  const [link, setLink] = useState('');
  const [owner, setOwner] = useState(null);
  const [saved, setSaved] = useState(null);
  const filterId = config && config.filterId;
  const baseline = (config && config.baseline) || '7d';

  useEffect(() => {
    invoke('searchFilters', { query }).then((r) => setFilters(r.ok ? r.filters : []));
  }, [query]);

  useEffect(() => {
    if (!filterId) return;
    invoke('getDefinition', { filterId }).then((r) => {
      const m = r.ok ? r.metric : null;
      setDefinition((m && m.definition) || '');
      setName((m && m.name) || '');
      setLink((m && m.definitionLink) || '');
      setOwner((m && m.definitionOwnerName) || null);
    });
  }, [filterId]);

  async function saveDefinition() {
    setSaved('Saving…');
    const r = await invoke('saveDefinition', { filterId, name, definition, link });
    setSaved(r.ok ? 'Definition saved; you are its owner.' : r.error);
    if (r.ok) setOwner(r.metric.definitionOwnerName);
  }

  const options = filters.map((f) => ({ label: `${f.name}${f.ownerName ? ` · ${f.ownerName}` : ''}${f.tracked ? ' · tracked' : ''}`, value: f.id }));
  const current = options.find((o) => o.value === filterId) || (filterId ? { label: `Filter ${filterId}`, value: filterId } : null);
  return (
    <Stack space="space.150">
      <Stack space="space.050">
        <Label labelFor="wdim-filter-search">Saved filter behind the number</Label>
        <Textfield id="wdim-filter-search" placeholder="Search filters by name" value={query} onChange={(e) => setQuery(e.target.value)} />
        <Select inputId="wdim-filter" options={options} value={current} onChange={(o) => onConfig({ filterId: o ? o.value : null, baseline })} placeholder="Pick a filter" />
      </Stack>
      <Stack space="space.050">
        <Label labelFor="wdim-period">Explain the shift over</Label>
        <Select inputId="wdim-period" options={PERIODS} value={PERIODS.find((p) => p.value === baseline)} onChange={(o) => onConfig({ filterId, baseline: o.value })} />
      </Stack>
      {filterId ? (
        <Stack space="space.050">
          <Label labelFor="wdim-name">Name of the number</Label>
          <Textfield id="wdim-name" value={name} onChange={(e) => setName(e.target.value)} />
          <Label labelFor="wdim-definition">What it counts, in plain words</Label>
          <TextArea id="wdim-definition" value={definition} onChange={(e) => setDefinition(e.target.value)} />
          <Label labelFor="wdim-link">Link to the page that describes it (optional)</Label>
          <Textfield id="wdim-link" value={link} onChange={(e) => setLink(e.target.value)} />
          <Inline space="space.100" alignBlock="center">
            <Button onClick={saveDefinition}>Save definition</Button>
            <Text size="small">{saved || (owner ? `Owner: ${owner}` : 'No owner yet')}</Text>
          </Inline>
        </Stack>
      ) : null}
    </Stack>
  );
}

export const PERIODS = [
  { label: 'Since yesterday', value: '1d' },
  { label: 'Last 7 days', value: '7d' },
  { label: 'Last 30 days', value: '30d' },
  { label: 'Since the first snapshot', value: 'first' }
];
