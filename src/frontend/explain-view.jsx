// Shared view of one explained number, used by the new-dashboard widget and the classic gadget.
// Technical layout until the design is picked (images first, rule of the team); data is final.
import React, { useEffect, useState } from 'react';
import { Box, Button, Code, Heading, Icon, Inline, Label, Link, Lozenge, SectionMessage, Select, Spinner, Stack, Tag, TagGroup, Text, TextArea, Textfield, xcss } from '@forge/react';
import { invoke } from '@forge/bridge';

function when(iso) {
  if (!iso) return '';
  const d = new Date(iso);
  return d.toLocaleString(undefined, { weekday: 'short', day: 'numeric', month: 'short', hour: '2-digit', minute: '2-digit' });
}

function signed(n) {
  return n > 0 ? `+${n}` : n < 0 ? `−${Math.abs(n)}` : '0';
}

// One icon per kind of reason (layout A: icon · count · words).
const GLYPH = {
  closed: ['check-circle', 'color.icon.success'],
  'moved-out': ['arrow-right-circle', 'color.icon.information'],
  'moved-in': ['arrow-right-circle', 'color.icon.information'],
  created: ['add-circle', 'color.icon.information'],
  reopened: ['refresh', 'color.icon.warning'],
  field: ['edit', 'color.icon.subtle'],
  window: ['recent', 'color.icon.subtle'],
  gone: ['trash', 'color.icon.subtle'],
  hidden: ['lock', 'color.icon.subtle'],
  other: ['question-circle', 'color.icon.subtle'],
  filter: ['filter', 'color.icon.warning']
};

const rule = xcss({ borderTopWidth: 'border.width', borderTopStyle: 'solid', borderTopColor: 'color.border', paddingTop: 'space.100' });
const rewriteBox = xcss({ backgroundColor: 'color.background.warning', borderRadius: 'border.radius', padding: 'space.100' });

function ReasonRow({ glyph, text, children }) {
  const [g, c] = GLYPH[glyph] || GLYPH.other;
  return (
    <Stack space="space.050">
      <Inline space="space.100" alignBlock="center">
        <Icon glyph={g} color={c} label="" size="small" />
        <Text>{text}</Text>
      </Inline>
      {children}
    </Stack>
  );
}

function IssueLinks({ items }) {
  const shown = items.filter((i) => !i.hidden && i.key).slice(0, 6);
  const more = items.length - shown.length;
  if (!shown.length) return null;
  return (
    <Inline space="space.075" shouldWrap>
      {shown.map((i) => (
        <Link key={i.id} href={`/browse/${i.key}`}>{i.baselineKey && i.baselineKey !== i.key ? `${i.baselineKey} → ${i.key}` : i.key}</Link>
      ))}
      {more > 0 ? <Text size="small">and {more} more</Text> : null}
    </Inline>
  );
}

export function Explanation({ filterId, baseline }) {
  const [data, setData] = useState(null);
  const [error, setError] = useState(null);
  const [busy, setBusy] = useState(false);
  const [open, setOpen] = useState(false);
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
      <SectionMessage appearance={data.state === 'unconfigured' ? 'information' : data.state === 'filter-missing' ? 'warning' : 'error'} title={data.state === 'unconfigured' ? 'Pick a saved filter' : data.state === 'filter-missing' ? 'Filter not available' : 'Could not explain this number'}>
        <Text>{data.error}</Text>
      </SectionMessage>
    );
  }

  const x = data.explanation;
  const d = x && x.definition;
  const parts = x ? [...x.groups.map((g) => g.sign * g.count), ...(d && d.rewritten ? [d.net] : [])] : [];
  return (
    <Stack space="space.150">
      <Inline spread="space-between" alignBlock="center">
        <Text weight="medium">{data.name}</Text>
        {data.sample ? <Lozenge appearance="new">sample data</Lozenge> : null}
      </Inline>

      {x ? (
        <Inline spread="space-between" alignBlock="center" shouldWrap>
          <Inline space="space.150" alignBlock="baseline" shouldWrap>
            <Heading size="xlarge">{`${x.from} → ${x.to}`}</Heading>
            <Text color="color.text.subtle">since {when(x.since)}</Text>
          </Inline>
          <Button appearance={open ? 'primary' : 'default'} onClick={() => setOpen(!open)}>Why?</Button>
        </Inline>
      ) : (
        <Stack space="space.050">
          <Heading size="xlarge">{String(data.count)}</Heading>
          <Text color="color.text.subtle">
            {data.state === 'steady' ? `Did not move since ${when(data.steadySince)}` : `History starts ${when(data.historySince)}; the next snapshot will show what moves`}
          </Text>
        </Stack>
      )}

      {x ? (
        <Stack space="space.100">
          {x.groups.map((g) => (
            <ReasonRow key={`${g.reason}${g.project || ''}${g.field || ''}${g.sign}`} glyph={g.reason} text={g.text}>
              {open ? <IssueLinks items={g.items} /> : null}
            </ReasonRow>
          ))}
          {d && d.rewritten ? (
            <Box xcss={rewriteBox}>
              <ReasonRow glyph="filter" text={d.text}>
                {open ? (
                  <Stack space="space.075">
                    {d.window ? <Text size="small">Between {when(d.window.after)} and {when(d.window.before)}. Jira does not record who edits a filter; the filter owner is {data.filter.ownerName || 'unknown'}.</Text> : null}
                    {d.clausesAdded.map((c) => <Text key={`a${c}`} size="small">JQL added: <Code>{c}</Code></Text>)}
                    {d.clausesRemoved.map((c) => <Text key={`r${c}`} size="small">JQL dropped: <Code>{c}</Code></Text>)}
                    {d.unmeasured ? <Text size="small">The old JQL no longer runs ({d.oldJqlError}); its effect could not be measured.</Text> : <IssueLinks items={[...d.removed, ...d.added]} />}
                  </Stack>
                ) : null}
              </ReasonRow>
            </Box>
          ) : null}
          <Box xcss={rule}>
            <Inline space="space.100" alignBlock="center" shouldWrap>
              <Heading size="small">{`${parts.map(signed).join(' ')} = ${signed(x.check.sum)}`}</Heading>
              {x.check.ok ? <Icon glyph="check-circle" color="color.icon.success" label="adds up" size="small" /> : <Icon glyph="warning" color="color.icon.danger" label="does not add up" size="small" />}
              <Text color="color.text.subtle">{x.check.ok ? `Reasons add up: ${x.from} → ${x.to}` : `Reasons do NOT add up (shift ${signed(x.delta)})`}</Text>
            </Inline>
          </Box>
        </Stack>
      ) : null}

      {open || !x ? (
        <Box xcss={rule}>
          <Stack space="space.100">
            <Inline space="space.100" alignBlock="center" shouldWrap>
              <Text weight="bold">Definition · owner</Text>
              <Text>{data.definition.ownerName || (data.definition.hasOwner ? 'Owner unavailable' : 'No owner yet')}</Text>
            </Inline>
            <Text>{data.definition.text || 'No written definition yet; add one in the widget settings.'}</Text>
            {data.definition.link ? <Link href={data.definition.link} openNewTab>Where it is described</Link> : null}
            <Text size="small" color="color.text.subtle">Filter “{data.filter.name}” · owner {data.filter.ownerName || 'unknown'}</Text>
            {data.boards && data.boards.list.length ? (
              <Inline space="space.100" alignBlock="center" shouldWrap>
                <Text size="small">On this filter: {data.boards.list.length} {data.boards.list.length === 1 ? 'board' : 'boards'}</Text>
                <TagGroup>
                  {data.boards.list.map((b) => {
                    const t = data.teams && data.teams.list.find((tm) => tm.board === b.name);
                    return <Tag key={b.id} text={t ? `${b.name} · ${t.name}` : b.name} />;
                  })}
                </TagGroup>
              </Inline>
            ) : null}
            <Inline space="space.100" alignBlock="center">
              <Button appearance="subtle" isDisabled={busy} onClick={snapshotNow}>{busy ? 'Taking a snapshot…' : 'Snapshot now'}</Button>
              <Text size="small" color="color.text.subtle">Hourly snapshots since {when(data.historySince)}{data.truncated ? ' · only the first 5,000 work items are tracked' : ''}</Text>
            </Inline>
          </Stack>
        </Box>
      ) : null}
    </Stack>
  );
}

// Settings shared by the widget and the gadget: filter, period, and the written definition.
// `config` = {filterId, baseline}; `onConfig(next)` stores it (widget: live; gadget: on Save).
export function SettingsForm({ config, onConfig }) {
  const [query, setQuery] = useState('');
  const [filters, setFilters] = useState([]);
  const filterId = config && config.filterId;
  const baseline = (config && config.baseline) || '7d';

  useEffect(() => {
    invoke('searchFilters', { query }).then((r) => setFilters(r.ok ? r.filters : []));
  }, [query]);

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
      {filterId ? <DefinitionEditor key={filterId} filterId={filterId} /> : null}
    </Stack>
  );
}

// Keyed by filter: late load/save responses can only update the discarded editor.
function DefinitionEditor({ filterId }) {
  const [definition, setDefinition] = useState('');
  const [name, setName] = useState('');
  const [link, setLink] = useState('');
  const [owner, setOwner] = useState(null);
  const [saved, setSaved] = useState(null);
  const [loaded, setLoaded] = useState(false);
  const [failed, setFailed] = useState(false);
  useEffect(() => {
    invoke('getDefinition', { filterId }).then((r) => {
      if (!r.ok) return setFailed(true);
      const m = r.metric;
      setDefinition((m && m.definition) || '');
      setName((m && m.name) || '');
      setLink((m && m.definitionLink) || '');
      setOwner(m?.definitionOwnerName || (m?.hasOwner ? 'unavailable' : null));
      setLoaded(true);
    }).catch(() => setFailed(true));
  }, [filterId]);

  async function saveDefinition() {
    setSaved('Saving…');
    const r = await invoke('saveDefinition', { filterId, name, definition, link });
    setSaved(r.ok ? 'Definition saved; you are its owner.' : r.error);
    if (r.ok) setOwner(r.metric.definitionOwnerName);
  }

  if (!loaded) return <Text>{failed ? 'Could not load this definition.' : 'Loading definition…'}</Text>;
  return (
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
  );
}

export const PERIODS = [
  { label: 'Since yesterday', value: '1d' },
  { label: 'Last 7 days', value: '7d' },
  { label: 'Last 30 days', value: '30d' },
  { label: 'Since the first snapshot', value: 'first' }
];
