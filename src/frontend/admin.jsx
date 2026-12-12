// Admin page: the example story for an empty site (load with a warning first, remove in one
// click) and the list of tracked numbers.
import React, { useEffect, useState } from 'react';
import ForgeReconciler, { Button, Heading, Inline, List, ListItem, Lozenge, SectionMessage, Stack, Text, Strong } from '@forge/react';
import { invoke } from '@forge/bridge';

const STEPS = [
  { step: 'projects', label: 'Create the two sample projects' },
  { step: 'issues', label: 'Add 42 volunteer requests' },
  { step: 'filter', label: 'Save the filter, its written definition and a board' },
  { step: 'baseline', label: 'Take the first snapshot (42 open requests)' },
  { step: 'close', label: 'Close 3 requests' },
  { step: 'move', label: 'Move 2 requests to Events (sample)' },
  { step: 'add-rewrite', label: 'Add 2 new requests and rewrite the filter to leave out issues labelled internal' },
  { step: 'after', label: 'Take the second snapshot' }
];
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

const Admin = () => {
  const [status, setStatus] = useState(null);
  const [confirm, setConfirm] = useState(null); // 'load' | 'remove'
  const [log, setLog] = useState([]);
  const [busy, setBusy] = useState(false);

  async function refresh() {
    setStatus(await invoke('adminStatus'));
  }
  useEffect(() => {
    refresh();
  }, []);

  async function run(steps) {
    setBusy(true);
    setConfirm(null);
    const lines = [];
    try {
      for (const s of steps) {
        let r;
        for (let attempt = 0; attempt < 6; attempt++) {
          lines.push(`${s.label}…`);
          setLog([...lines]);
          try {
            r = await invoke('sampleStep', { step: s.step });
          } catch (e) {
            // A step that ran out of time is safe to repeat: finished work is skipped.
            r = { ok: false, retry: true, error: String((e && e.message) || e) };
          }
          if (r.ok || !r.retry) break;
          lines.push(`Not finished yet (${r.error}); trying again.`);
          await sleep(3000);
        }
        lines.push(r.ok ? `Done: ${s.step}` : `Stopped: ${r.error}`);
        setLog([...lines]);
        if (!r.ok) break;
      }
    } finally {
      setBusy(false);
      refresh();
    }
  }

  const st = status && status.ok ? status.status : null;
  const loaded = st && st.loaded;
  return (
    <Stack space="space.200">
      <Heading size="medium">Why Did It Move</Heading>
      <Text>Add the “Why Did It Move” widget to a dashboard and pick a saved filter. The app snapshots the filter every hour and explains every shift of the number, work item by work item.</Text>

      <Heading size="small">Example story for an empty site</Heading>
      <Text>
        Status: {st ? (loaded ? <Lozenge appearance="success">loaded</Lozenge> : <Lozenge>not loaded</Lozenge>) : '…'}
        {st && st.filterId ? ` · filter ${st.filterId} · ${st.snapshots} snapshot runs` : ''}
      </Text>

      {confirm === 'load' ? (
        <SectionMessage appearance="warning" title="This writes real data to this site">
          <Stack space="space.100">
            <Text>The app will create, as you:</Text>
            <List type="unordered">
              <ListItem><Text>two projects: Volunteer requests (sample) — key WDMVOL, and Events (sample) — key WDMEVT;</Text></ListItem>
              <ListItem><Text>44 work items in them, one saved filter “Open volunteer requests (sample)” and one board;</Text></ListItem>
              <ListItem><Text>then close 3 work items, move 2 to Events (sample) and rewrite that filter.</Text></ListItem>
            </List>
            <Text>Nothing outside these two projects is touched. If a project with either key already exists and was not created by this app, nothing is written. “Remove the example” deletes all of it.</Text>
            <Inline space="space.100">
              <Button appearance="warning" isDisabled={busy} onClick={() => run(STEPS)}>Yes, create the example</Button>
              <Button appearance="subtle" onClick={() => setConfirm(null)}>Cancel</Button>
            </Inline>
          </Stack>
        </SectionMessage>
      ) : null}

      {confirm === 'remove' ? (
        <SectionMessage appearance="error" title="Remove the example?">
          <Stack space="space.100">
            <Text>Deletes the two sample projects with their work items, the sample filter and board, and the app’s snapshots of that filter. Projects without the app’s sample mark are never deleted.</Text>
            <Inline space="space.100">
              <Button appearance="danger" isDisabled={busy} onClick={() => run([{ step: 'remove', label: 'Remove the example' }])}>Yes, remove it</Button>
              <Button appearance="subtle" onClick={() => setConfirm(null)}>Cancel</Button>
            </Inline>
          </Stack>
        </SectionMessage>
      ) : null}

      {!confirm ? (
        <Inline space="space.100">
          <Button appearance="primary" isDisabled={busy || loaded} onClick={() => setConfirm('load')}>{st && st.partial && !loaded ? 'Continue loading the example' : 'Load the example story'}</Button>
          <Button isDisabled={busy || !st || (!loaded && !st.partial)} onClick={() => setConfirm('remove')}>Remove the example</Button>
        </Inline>
      ) : null}

      {log.length ? (
        <Stack space="space.050">
          {log.map((l, i) => <Text key={i} size="small">{l}</Text>)}
        </Stack>
      ) : null}
      {loaded ? <Text>Next: add the widget to a dashboard and pick the filter “Open volunteer requests (sample)”, or ask the Why Did It Move agent in Rovo: “Why did open volunteer requests drop?”</Text> : null}

      <Heading size="small">Tracked numbers</Heading>
      {status && status.ok && status.metrics.length ? (
        <List type="unordered">
          {status.metrics.map((m) => (
            <ListItem key={m.filterId}><Text><Strong>{m.name}</Strong> · filter {m.filterId}{m.owner ? ` · owner ${m.owner}` : ''}{m.sample ? ' · sample' : ''}</Text></ListItem>
          ))}
        </List>
      ) : (
        <Text>{status && !status.ok ? status.error : 'None yet.'}</Text>
      )}
    </Stack>
  );
};

ForgeReconciler.render(
  <React.StrictMode>
    <Admin />
  </React.StrictMode>
);
