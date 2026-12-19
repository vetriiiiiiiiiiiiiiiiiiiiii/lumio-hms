import type { CapacitorConfig } from '@capacitor/cli';

const config: CapacitorConfig = {
  appId: 'store.lumiodigital.hms',
  appName: 'Lumio HMS',
  webDir: 'dist',
  // The WebView origin becomes https://hms-app.lumiodigital.store (served locally, never fetched).
  // The API allows this origin via CORS_ORIGINS.
  server: { androidScheme: 'https', hostname: 'hms-app.lumiodigital.store' },
  android: { allowMixedContent: false },
};

export default config;
