// Classic dashboards (jira:dashboardGadget): same view, config from the gadget context.
import React from 'react';
import ForgeReconciler, { useProductContext, Text } from '@forge/react';
import { Explanation } from './explain-view.jsx';

const View = () => {
  const context = useProductContext();
  if (!context) return <Text>Loading…</Text>;
  const config = (context.extension && context.extension.gadgetConfiguration) || {};
  return <Explanation filterId={config.filterId} baseline={config.baseline || '7d'} />;
};

ForgeReconciler.render(
  <React.StrictMode>
    <View />
  </React.StrictMode>
);
