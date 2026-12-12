// New dashboards: settings are saved live through the widget config.
import React from 'react';
import ForgeReconciler from '@forge/react';
import { useWidgetConfig } from '@forge/hooks/dashboards';
import { SettingsForm } from './explain-view.jsx';

const Edit = () => {
  const { config, updateConfig } = useWidgetConfig();
  return <SettingsForm config={config || {}} onConfig={(next) => updateConfig(next)} />;
};

ForgeReconciler.render(
  <React.StrictMode>
    <Edit />
  </React.StrictMode>
);
