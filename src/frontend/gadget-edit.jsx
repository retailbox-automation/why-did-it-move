// Classic dashboards: settings are kept here and submitted with Save.
import React, { useEffect, useState } from 'react';
import ForgeReconciler, { useProductContext, Button, Inline, Stack, Text } from '@forge/react';
import { view } from '@forge/bridge';
import { SettingsForm } from './explain-view.jsx';

const Edit = () => {
  const context = useProductContext();
  const [config, setConfig] = useState(null);
  useEffect(() => {
    if (context && !config) setConfig((context.extension && context.extension.gadgetConfiguration) || {});
  }, [context]);
  if (!config) return <Text>Loading…</Text>;
  return (
    <Stack space="space.200">
      <SettingsForm config={config} onConfig={(next) => setConfig({ ...config, ...next })} />
      <Inline space="space.100">
        <Button appearance="primary" isDisabled={!config.filterId} onClick={() => view.submit({ filterId: config.filterId, baseline: config.baseline || '7d' })}>Save</Button>
      </Inline>
    </Stack>
  );
};

ForgeReconciler.render(
  <React.StrictMode>
    <Edit />
  </React.StrictMode>
);
