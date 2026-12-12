// New dashboards (dashboards:widget): the number, why it moved, its definition.
import React from 'react';
import ForgeReconciler from '@forge/react';
import { useWidgetConfig } from '@forge/hooks/dashboards';
import { Explanation } from './explain-view.jsx';

const View = () => {
  const { config } = useWidgetConfig();
  return <Explanation filterId={config && config.filterId} baseline={(config && config.baseline) || '7d'} />;
};

ForgeReconciler.render(
  <React.StrictMode>
    <View />
  </React.StrictMode>
);
